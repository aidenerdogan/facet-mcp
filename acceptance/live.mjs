import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,rmSync,renameSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/client';
import {observeTransport} from './observe.mjs';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';

const protocolVersion='2026-07-28';
const identity={'io.modelcontextprotocol/serverInfo':{name:'facetsieve',version:'1.5.0'}};
const evidenceURL=new URL('./evidence-v1-compat.json',import.meta.url);
const temporaryURL=new URL(`./.evidence-${process.pid}.tmp`,import.meta.url);
async function bounded(promise) {
 let timer;
 try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Acceptance timeout')),15000);})]);}
 finally{clearTimeout(timer);}
}
async function run(provider,input) {
 const manifestURL=new URL(`./manifests/${provider}.json`,import.meta.url);
 const manifest=JSON.parse(readFileSync(manifestURL,'utf8'));
 const descriptor={name:manifest.name,description:manifest.description,inputSchema:manifest.inputSchema};
 const transport=new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('../dist/main.js',import.meta.url)),fileURLToPath(manifestURL)],env:{},stderr:'pipe'});
 const client=new Client({name:'facetsieve-live-acceptance',version:'1.5.0'},{versionNegotiation:{mode:{pin:protocolVersion}}});
 const stderr=[],errors=[],requestMetadata=[];
 const observed=observeTransport(transport,requestMetadata);
 transport.stderr.on('data',chunk=>stderr.push(chunk));client.onerror=error=>errors.push(error);
 let result,contentBytes;
 try {
  await bounded(client.connect(observed));assert.equal(client.getProtocolEra(),'modern');
  assert.deepEqual((await bounded(client.listTools())).tools,[descriptor]);
  result=await bounded(client.callTool({name:manifest.name,arguments:input}));
  if(result.isError) {
   // Report only a known fixed core result, never arbitrary remote error details.
   const code=JSON.parse(result.content?.[0]?.text ?? '{}').error;
   if(['INVALID_INPUT','INVALID_RESPONSE','VIEW_MISMATCH','OUTPUT_TOO_LARGE','UPSTREAM_ERROR'].includes(code))
    process.stderr.write(`${provider}: ${JSON.stringify({error:code})}\n`);
  }
  assert.equal(result.isError,false);
  assert.equal(result.content.length,1);
  const text=result.content[0].text;
  assert.deepEqual(result,{isError:false,content:[{type:'text',text}],_meta:identity});
  const projected=JSON.parse(text);assert.equal(JSON.stringify(projected),text);
  assert.deepEqual(Object.keys(projected).sort(),Object.keys(manifest.view.fields).sort());
  if(provider==='github') {
   for(const value of Object.values(projected))assert.equal(typeof value,'string');
   assert.equal(projected.url,`https://github.com/github/docs/issues/${input.issue_number}`);
  } else {
   assert.equal(projected.name,'GitLab');assert.equal(projected.visibility,'public');assert.equal(projected.namespace,'gitlab-org');
   assert.ok(projected.description===null || typeof projected.description==='string');
  }
  contentBytes=Buffer.byteLength(text,'utf8');assert.ok(contentBytes<=manifest.view.maxBytes);
 } finally {
  const pid=transport.pid;
  await bounded((async()=>{await client.close();await transport.close();})());
  if(pid)await bounded((async()=>{for(;;){try{process.kill(pid,0);}catch(error){if(error.code==='ESRCH')break;throw error;}await delay(10);}})());
  assert.equal(Buffer.concat(stderr).toString(),'');assert.deepEqual(errors,[]);
 }
 assert.deepEqual(requestMetadata.map(item=>item.method),['server/discover','tools/list','tools/call']);
 for(const item of requestMetadata) {
  assert.deepEqual(Object.keys(item),['method','protocolVersion','clientCapabilitiesPresent','clientInfoPresent']);
  assert.equal(item.protocolVersion,protocolVersion);assert.equal(item.clientCapabilitiesPresent,true);
 }
 return {provider,endpointTemplate:manifest.request.url,descriptor,requestMetadata,protocolVersion,era:'modern',result,contentBytes,maxBytes:manifest.view.maxBytes,stderrEmpty:true,cleanShutdown:true};
}
if(process.env.FACETSIEVE_LIVE_ACCEPT!=='1') {
 process.stderr.write('Live acceptance requires FACETSIEVE_LIVE_ACCEPT=1\n');process.exitCode=1;
} else {
 // Preserve the prior evidence until a complete replacement passes.
 try {
  const results=[];
  for(const [provider,input] of [['github',{issue_number:45334}],['gitlab',{id:'278964'}]]) {
   try{results.push(await run(provider,input));}catch{process.stderr.write(`${provider}: LIVE_ACCEPTANCE_FAILED\n`);throw new Error();}
  }
  const version=name=>JSON.parse(readFileSync(new URL(`../node_modules/@modelcontextprotocol/${name}/package.json`,import.meta.url),'utf8')).version;
  const evidence={executedAt:new Date().toISOString(),nodeVersion:process.version,serverVersion:version('server'),clientVersion:version('client'),protocolVersion,results};
  writeFileSync(temporaryURL,JSON.stringify(evidence,null,2)+'\n',{flag:'wx'});
  renameSync(temporaryURL,evidenceURL);
  for(const item of results)process.stdout.write(`${item.provider}: ${item.contentBytes} bytes ${item.result.content[0].text}\n`);
 }catch{rmSync(temporaryURL,{force:true});process.exitCode=1;}
}

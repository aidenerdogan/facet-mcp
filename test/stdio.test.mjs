import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {loadManifest} from '../dist/index.js';

const fixture=JSON.parse(readFileSync(new URL('../fixtures/github.json',import.meta.url)));
const identity={'io.modelcontextprotocol/serverInfo':{name:'facetsieve',version:'1.4.2'}};
async function bounded(action) {
 let timer;
 try {return await Promise.race([action,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Stdio lifecycle timeout')),5000);})]);}
 finally {clearTimeout(timer);}
}
async function connect(t,mode) {
 const transport=new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('./fixtures/stdio-server.mjs',import.meta.url)),mode],env:{},stderr:'pipe'});
 const client=new Client({name:'facetsieve-stdio-test',version:'1.4.2'},{versionNegotiation:{mode:{pin:'2026-07-28'}}});
 const errors=[],stderr=[];
 client.onerror=error=>errors.push(error);
 transport.stderr.on('data',chunk=>stderr.push(chunk));
 let pid;
 t.after(async()=>{
  await bounded((async()=>{await client.close();await transport.close();})());
  // Use only the public pid, never the SDK's private child-process fields.
  if(pid) await bounded((async()=>{
   for(;;) {
    try {process.kill(pid,0);} catch(error) {if(error.code==='ESRCH')break;throw error;}
    await delay(10);
   }
  })());
  assert.equal(Buffer.concat(stderr).toString('utf8'),'');
  assert.deepEqual(errors,[]); // SDK decoding reports non-protocol stdout as errors.
 });
 await bounded(client.connect(transport));
 pid=transport.pid;
 assert.ok(Number.isInteger(pid));
 assert.equal(client.getProtocolEra(),'modern');
 return client;
}
test('spawned modern stdio discovers, lists, projects and shuts down cleanly',{timeout:15000},async t=>{
 const client=await connect(t,'success');
 const core=loadManifest(JSON.stringify(fixture.manifest),{GITHUB_TOKEN:'STDIO_CREDENTIAL_SENTINEL'});
 const listed=await client.listTools();
 assert.deepEqual(listed.tools,[core.describeTool()]);
 const result=await client.callTool({name:fixture.manifest.name,arguments:fixture.input});
 assert.deepEqual(result,{isError:false,content:[{type:'text',text:'{"author":"dev","state":"open","title":"Bug","url":"https://github.com/github/docs/issues/1"}'}],_meta:identity});
 assert.ok(!JSON.stringify([listed,result]).includes('SENTINEL'));
});
test('spawned stdio rejects own __proto__ before the throwing upstream transport',{timeout:15000},async t=>{
 const client=await connect(t,'throw');
 const result=await client.callTool({name:fixture.manifest.name,arguments:JSON.parse('{"issue_number":1,"__proto__":"STDIO_INPUT_SENTINEL"}')});
 assert.deepEqual(result,{isError:true,content:[{type:'text',text:'{"error":"INVALID_INPUT"}'}],_meta:identity});
 assert.ok(!JSON.stringify(result).includes('SENTINEL'));
});

// Send structured messages through the official transport so the SDK owns stdio
// framing, while the Client cannot repair deliberately malformed request metadata.
async function rawStdio(t,mode='throw') {
 const transport=new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('./fixtures/stdio-server.mjs',import.meta.url)),mode],env:{},stderr:'pipe'});
 const stderr=[],errors=[];let nextId=0,pending;
 transport.stderr.on('data',chunk=>stderr.push(chunk));
 transport.onerror=error=>errors.push(error);
 transport.onmessage=message=>{assert.ok(pending,'unexpected message');const resolve=pending;pending=undefined;resolve(message);};
 t.after(async()=>{
  const pid=transport.pid;await bounded(transport.close());
  if(pid)await bounded((async()=>{for(;;){try{process.kill(pid,0);}catch(error){if(error.code==='ESRCH')break;throw error;}await delay(10);}})());
  assert.equal(Buffer.concat(stderr).toString(),'');assert.deepEqual(errors,[]);
 });
 await bounded(transport.start());
 return async(meta,method='tools/call',args={issue_number:1,secret:'ARGUMENT_SENTINEL'},name=fixture.manifest.name)=>{
  const id=++nextId;
  const reply=new Promise(resolve=>{pending=resolve;});
  const params=method==='tools/list'?{}:{name,arguments:args};
  if(meta!==undefined)params._meta=meta;
  await bounded(transport.send({jsonrpc:'2.0',id,method,params}));
  const result=await bounded(reply);assert.equal(result.id,id);
  assert.ok(!JSON.stringify(result).includes('SENTINEL'));
  return result;
 };
}
const versionKey='io.modelcontextprotocol/protocolVersion';
const capabilitiesKey='io.modelcontextprotocol/clientCapabilities';
function protocolFailure(message,code) {
 assert.equal(message.error?.code,code,JSON.stringify(message));assert.equal(message.result,undefined);
}
test('first stdio request without a version envelope is unsupported, not invalid modern metadata',{timeout:15000},async t=>{
 for(const meta of [undefined,{}, {[capabilitiesKey]:{}}]) {
  const call=await rawStdio(t);protocolFailure(await call(meta),-32022);
 }
});
test('first stdio modern claim with missing or malformed capabilities is invalid params',{timeout:15000},async t=>{
 for(const capabilities of [undefined,null,[],true,'CAPABILITIES_SENTINEL']) {
  const call=await rawStdio(t),meta={[versionKey]:'2026-07-28'};
  if(capabilities!==undefined)meta[capabilitiesKey]=capabilities;
  protocolFailure(await call(meta),-32602);
 }
});
test('established modern stdio rejects missing and malformed required metadata as invalid params',{timeout:15000},async t=>{
 const call=await rawStdio(t);
 const opened=await call({[versionKey]:'2026-07-28',[capabilitiesKey]:{}},'tools/list');
 assert.deepEqual(opened.result.tools,[loadManifest(JSON.stringify(fixture.manifest),{GITHUB_TOKEN:'test'}).describeTool()]);
 for(const meta of [undefined,{},
  {[capabilitiesKey]:{}},
  {[versionKey]:null,[capabilitiesKey]:{}},
  {[versionKey]:7,[capabilitiesKey]:{}},
  {[versionKey]:'2026-07-28'},
  ...[null,[],true,'CAPABILITIES_SENTINEL'].map(value=>({[versionKey]:'2026-07-28',[capabilitiesKey]:value}))]) {
  protocolFailure(await call(meta),-32602);
 }
});
test('explicit unsupported stdio versions remain unsupported before and after modern establishment',{timeout:15000},async t=>{
 const supported={[versionKey]:'2026-07-28',[capabilitiesKey]:{}};
 const unsupported={[versionKey]:'2099-01-01',[capabilitiesKey]:{}};
 const reject=message=>{
  protocolFailure(message,-32022);
  assert.deepEqual(message.error.data,{supported:['2026-07-28'],requested:'2099-01-01'});
  assert.ok(!JSON.stringify(message).includes('SENTINEL'));
 };
 const first=await rawStdio(t);reject(await first(unsupported));
 const established=await rawStdio(t);
 assert.ok((await established(supported,'tools/list')).result);
 // Valid input would reach the throwing transport if the guard failed.
 reject(await established(unsupported,'tools/call',fixture.input));
 // Version rejection precedes unknown tool names and semantic input errors.
 reject(await established(unsupported,'tools/call',{issue_number:'ARGUMENT_SENTINEL'},'NAME_SENTINEL'));
 reject(await established(unsupported,'tools/list'));
 assert.deepEqual((await established(supported,'tools/list')).result.tools,
  [loadManifest(JSON.stringify(fixture.manifest),{GITHUB_TOKEN:'test'}).describeTool()]);
});
test('supported stdio listing and calling still succeed after rejected versions',{timeout:15000},async t=>{
 const call=await rawStdio(t,'success');
 const supported={[versionKey]:'2026-07-28',[capabilitiesKey]:{}};
 const unsupported={[versionKey]:'2099-01-01',[capabilitiesKey]:{}};
 const listing=await call(supported,'tools/list');
 protocolFailure(await call(unsupported,'tools/list'),-32022);
 protocolFailure(await call(unsupported,'tools/call',fixture.input),-32022);
 assert.deepEqual((await call(supported,'tools/list')).result,listing.result);
 const core=loadManifest(JSON.stringify(fixture.manifest),{GITHUB_TOKEN:'test'});
 assert.deepEqual((await call(supported,'tools/call',fixture.input)).result,
  {...core.execute(JSON.stringify(fixture.input),JSON.stringify(fixture.response)),_meta:identity});
});

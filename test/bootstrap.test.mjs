import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {loadManifest,executeHTTP} from '../dist/index.js';
import {nativeFetchTransport} from '../dist/runtime.js';

const main=fileURLToPath(new URL('../dist/main.js',import.meta.url));
const guard=new URL('./fixtures/forbid-fetch.mjs',import.meta.url).href;
const fixture=JSON.parse(readFileSync(new URL('../fixtures/github.json',import.meta.url)));
function files(t) {
 const dir=mkdtempSync(join(tmpdir(),'facetsieve-PATH_SENTINEL-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 return (name,text)=>{const path=join(dir,name);writeFileSync(path,text);return path;};
}
test('native fetch boundary forwards exact request and exposes only executor response fields',async t=>{
 const options={method:'GET',headers:{Accept:'application/json',Authorization:'Bearer TOKEN_SENTINEL'},redirect:'error'};
 const url='https://example.invalid/a%2Fb?x=&x=2';
 const response=new Response('body',{status:201,headers:{secret:'HEADER_SENTINEL'}});
 const fetch=t.mock.method(globalThis,'fetch',async(actualURL,{signal,...init})=>{
  assert.equal(actualURL,url);assert.deepEqual(init,options);assert.ok(signal instanceof AbortSignal);
  return response;
 });
 const actual=await nativeFetchTransport(url,options);
 assert.deepEqual(Object.keys(actual).sort(),['bodyBytes','cancel','redirected','status','text']);
 assert.equal(actual.status,201);assert.equal(actual.redirected,false);assert.equal(response.bodyUsed,false);
 assert.equal(actual.bodyBytes,0);assert.equal(await actual.text(),'body');assert.equal(actual.bodyBytes,4);assert.equal(response.bodyUsed,true);assert.equal(fetch.mock.callCount(),1);
});
test('production startup failures have only fixed diagnostics and no stdout or network',t=>{
 const file=files(t),valid=file('valid.json',JSON.stringify(fixture.manifest));
 const malformed=file('malformed.json','{"MANIFEST_SENTINEL":');
 const invalid=file('invalid.json','{"secret":"MANIFEST_SENTINEL"}');
 const cases=[
  [[],{}],[[valid,'ARGUMENT_SENTINEL'],{}],[['--unknown'],{}],[['-'],{}],
  [[join(valid,'MISSING_PATH_SENTINEL')],{}],[[malformed],{}],[[invalid],{}],
  [[valid],{UNRELATED_SECRET:'ENV_SENTINEL'}],[[valid],{GITHUB_TOKEN:'INVALID TOKEN_SENTINEL'}]
 ];
 for(const [args,env] of cases) {
  const child=spawnSync(process.execPath,['--import',guard,main,...args],{env,encoding:'utf8',timeout:5000});
  assert.equal(child.error,undefined);assert.equal(child.signal,null);assert.equal(child.status,1);
  assert.equal(child.stdout,'');assert.equal(child.stderr,'STARTUP_ERROR\n');
 }
});
async function bounded(action) {
 let timer;
 try{return await Promise.race([action,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Bootstrap timeout')),5000);})]);}
 finally{clearTimeout(timer);}
}
test('real production entrypoint discovers and rejects invalid input without native fetch', {timeout:15000},async t=>{
 const file=files(t),path=file('manifest.json',JSON.stringify(fixture.manifest));
 const env={GITHUB_TOKEN:'BOOTSTRAP_CREDENTIAL_SENTINEL',UNRELATED_SECRET:'ENV_SENTINEL'};
 const transport=new StdioClientTransport({command:process.execPath,args:['--import',guard,main,path],env,stderr:'pipe'});
 const client=new Client({name:'bootstrap-test',version:'1.4.2'},{versionNegotiation:{mode:{pin:'2026-07-28'}}});
 const stderr=[],errors=[];transport.stderr.on('data',chunk=>stderr.push(chunk));client.onerror=error=>errors.push(error);
 t.after(async()=>{
  const pid=transport.pid;
  await bounded((async()=>{await client.close();await transport.close();})());
  if(pid)await bounded((async()=>{for(;;){try{process.kill(pid,0);}catch(error){if(error.code==='ESRCH')break;throw error;}await delay(10);}})());
  assert.equal(Buffer.concat(stderr).toString(),'');assert.deepEqual(errors,[]);
 });
 await bounded(client.connect(transport));assert.equal(client.getProtocolEra(),'modern');assert.ok(transport.pid);
 const listed=await client.listTools();assert.deepEqual(listed.tools,[loadManifest(JSON.stringify(fixture.manifest),env).describeTool()]);
 const result=await client.callTool({name:fixture.manifest.name,arguments:JSON.parse('{"issue_number":1,"__proto__":"INPUT_SENTINEL"}')});
 assert.deepEqual(result,{isError:true,content:[{type:'text',text:'{"error":"INVALID_INPUT"}'}],_meta:{'io.modelcontextprotocol/serverInfo':{name:'facetsieve',version:'1.4.2'}}});
 assert.ok(!JSON.stringify([listed,result]).includes('SENTINEL'));
});

async function projectBytes(t,bytes) {
 const manifest=structuredClone(fixture.manifest);delete manifest.request.bearerTokenEnv;
 manifest.view={fields:{v:'/v'},maxBytes:256};
 const fetch=t.mock.method(globalThis,'fetch',async()=>new Response(new Uint8Array(bytes),{status:200,headers:{'Content-Type':'application/json; charset=iso-8859-1'}}));
 const result=await executeHTTP(loadManifest(JSON.stringify(manifest)),JSON.stringify(fixture.input),nativeFetchTransport);
 assert.equal(fetch.mock.callCount(),1);
 return result;
}
test('native response decoding strips a leading UTF-8 BOM and ignores charset',async t=>{
 const result=await projectBytes(t,[0xef,0xbb,0xbf,...Buffer.from('{"v":"é"}')]);
 assert.deepEqual(result,{resultType:'complete',isError:false,content:[{type:'text',text:'{"v":"é"}'}]});
});
test('native response decoding replaces malformed UTF-8 inside a selected string before the byte budget',async t=>{
 // C3 followed by ASCII '(' is malformed UTF-8: decode to U+FFFD plus '('.
 // The replacement occupies three UTF-8 bytes in the serialized selected text.
 for(const size of [255,256,257]) await t.test(`projected size ${size}`,async t=>{
  const padding='a'.repeat(size-12);
  const result=await projectBytes(t,[...Buffer.from(`{"v":"${padding}`),0xc3,0x28,...Buffer.from('"}')]);
  const text=JSON.stringify({v:padding+'\ufffd('});assert.equal(Buffer.byteLength(text),size);
  assert.deepEqual(result,size>256
   ?{resultType:'complete',isError:true,content:[{type:'text',text:'{"error":"OUTPUT_TOO_LARGE"}'}]}
   :{resultType:'complete',isError:false,content:[{type:'text',text}]});
 });
});
test('native decoded text that is not JSON remains INVALID_RESPONSE',async t=>{
 const result=await projectBytes(t,[0xef,0xbb,0xbf,...Buffer.from('{"v":'),0xff,...Buffer.from('}')]);
 assert.deepEqual(result,{resultType:'complete',isError:true,content:[{type:'text',text:'{"error":"INVALID_RESPONSE"}'}]});
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadManifest,executeHTTP} from '../dist/index.js';
const token='CREDENTIAL_SENTINEL';
const fixture = name => JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`,import.meta.url)));
const core = f => loadManifest(JSON.stringify(f.manifest),{GITHUB_TOKEN:token});
const failure = code => ({resultType:'complete',isError:true,content:[{type:'text',text:JSON.stringify({error:code})}]});
function success(f) {
 const text=JSON.stringify(Object.fromEntries(Object.entries(f.expected).sort(([a],[b])=>a<b?-1:a>b?1:0)));
 return {resultType:'complete',isError:false,content:[{type:'text',text}]};
}
function stub({status=200,body='',redirected=false,throwTransport=false,throwText=false}={}) {
 const calls=[];let reads=0;
 return {calls,get reads(){return reads;},transport:async (...args)=>{
  calls.push(args);
  if(throwTransport) throw new Error(`EXCEPTION_SENTINEL ${token} ${args[0]}`);
  return {status,redirected,headers:{secret:'HEADER_SENTINEL'},async text(){reads++;if(throwText)throw new Error(`BODY_READ_SENTINEL ${token}`);return body;}};
 }};
}
test('HTTP invalid inputs return exact errors without transport calls',async()=>{
 const f=fixture('gitlab'),c=core(f),s=stub();
 for(const input of ['{}','null','{','{"id":".."}','{"id":"\\ud800"}','{"id":"x","extra":1}']) assert.deepEqual(await executeHTTP(c,input,s.transport),failure('INVALID_INPUT'));
 assert.equal(s.calls.length,0);assert.equal(s.reads,0);
});
for(const name of ['github','gitlab']) test(`HTTP ${name}: exact private request and projected envelope`,async()=>{
 const f=fixture(name),c=core(f),input=JSON.stringify(f.input),request=c.buildRequest(input);
 const s=stub({body:JSON.stringify(f.response)}),r=await executeHTTP(c,input,s.transport);
 assert.equal(s.calls.length,1);
 const [url,{signal,...options}]=s.calls[0];
 assert.ok(signal instanceof AbortSignal);
 assert.deepEqual([url,options],[request.url,{method:'GET',headers:request.headers,redirect:'error'}]);
 assert.equal(s.reads,1);assert.deepEqual(r,success(f));
 for(const secret of [token,'SENTINEL','HEADER_SENTINEL']) assert.ok(!JSON.stringify(r).includes(secret));
});
test('HTTP every 2xx status is a success candidate',async()=>{
 const f=fixture('gitlab'),c=core(f);
 for(let status=200;status<300;status++) {
  const s=stub({status,body:JSON.stringify(f.response)});
  assert.deepEqual(await executeHTTP(c,JSON.stringify(f.input),s.transport),success(f));
  assert.equal(s.calls.length,1);assert.equal(s.reads,1);
 }
});
test('HTTP success candidates preserve JSON, selection and size failure distinctions',async()=>{
 const f=fixture('gitlab'),c=core(f),input=JSON.stringify(f.input);
 const cases=[...['','{','[]','null','true','42','"scalar"','{"x":1,"x":2}'].map(body=>[body,'INVALID_RESPONSE']),
 ['{}','VIEW_MISMATCH'],
 ...[{},[]].map(name=>[JSON.stringify({...f.response,name}),'VIEW_MISMATCH']),
 [JSON.stringify({...f.response,name:'x'.repeat(300)}),'OUTPUT_TOO_LARGE']];
 for(const [body,code] of cases){
  const s=stub({body});const r=await executeHTTP(c,input,s.transport);
  assert.deepEqual(r,failure(code));assert.ok(Buffer.byteLength(r.content[0].text)<=f.manifest.view.maxBytes);
  assert.equal(s.calls.length,1);assert.equal(s.reads,1);
 }
 // A real 204 commonly has no body; it still reaches the JSON parser.
 const s=stub({status:204,body:''});assert.deepEqual(await executeHTTP(c,input,s.transport),failure('INVALID_RESPONSE'));
});
test('HTTP non-2xx and redirected responses return only UPSTREAM_ERROR without reading bodies',async()=>{
 const f=fixture('github'),c=core(f),input=JSON.stringify(f.input);
 for(const status of [100,199,...Array.from({length:300},(_,i)=>300+i)]) {
  const s=stub({status,body:`BODY_SENTINEL ${token}`});
  assert.deepEqual(await executeHTTP(c,input,s.transport),failure('UPSTREAM_ERROR'));
  assert.equal(s.calls.length,1);assert.equal(s.reads,0);
 }
 const s=stub({status:200,redirected:true,body:JSON.stringify(f.response)});
 assert.deepEqual(await executeHTTP(c,input,s.transport),failure('UPSTREAM_ERROR'));
 assert.equal(s.calls.length,1);assert.equal(s.reads,0);
});
test('HTTP transport and text rejections are sanitized and never retried',async()=>{
 const f=fixture('github'),c=core(f),input=JSON.stringify(f.input);
 for(const config of [{throwTransport:true},{throwText:true}]) {
  const s=stub(config),r=await executeHTTP(c,input,s.transport);
  assert.deepEqual(r,failure('UPSTREAM_ERROR'));
  assert.equal(s.calls.length,1);assert.equal(s.reads,config.throwTransport?0:1);
  for(const secret of [token,'EXCEPTION_SENTINEL','BODY_READ_SENTINEL','github.com','stack'])assert.ok(!JSON.stringify(r).includes(secret));
 }
 let calls=0;
 const r=await executeHTTP(c,input,()=>{calls++;throw new Error(token);});
 assert.deepEqual(r,failure('UPSTREAM_ERROR'));assert.equal(calls,1);
});

// Deliberately malformed JS transports test the runtime boundary beyond its TS type.
async function invokeResponse(response, expected = failure('UPSTREAM_ERROR')) {
 const f=fixture('github');let calls=0;
 const actual=await executeHTTP(core(f),JSON.stringify(f.input),async()=>{calls++;return response;});
 assert.deepEqual(actual,expected);
 assert.equal(calls,1);
 assert.ok(!JSON.stringify(actual).includes(token));
 assert.ok(!JSON.stringify(actual).includes('BOUNDARY_SENTINEL'));
 assert.ok(Buffer.byteLength(actual.content[0].text)<=f.manifest.view.maxBytes);
}
const boundaryError = () => new Error(`BOUNDARY_SENTINEL ${token}`);
test('HTTP snapshots changing rejected status getters before accessing anything else',async()=>{
 for(const first of [503,302]) {
  const values=[first,200,200];let statusReads=0,redirectReads=0,textReads=0,bodyCalls=0;
  await invokeResponse({
   get status(){return values[statusReads++];},
   get redirected(){redirectReads++;return false;},
   get text(){textReads++;return async()=>{bodyCalls++;return '{}';};}
  });
  assert.equal(statusReads,1);assert.equal(redirectReads,0);assert.equal(textReads,0);assert.equal(bodyCalls,0);
 }
});
test('HTTP rejects malformed or throwing status before redirected or text access',async()=>{
 for(const status of [undefined,null,'200',200.5,NaN,Infinity,199,300,{},new Number(200)]) {
  let reads=0,laterReads=0;
  await invokeResponse({get status(){reads++;return status;},get redirected(){laterReads++;throw boundaryError();},get text(){laterReads++;throw boundaryError();}});
  assert.equal(reads,1);assert.equal(laterReads,0);
 }
 let reads=0,laterReads=0;
 await invokeResponse({get status(){reads++;throw boundaryError();},get redirected(){laterReads++;},get text(){laterReads++;}});
 assert.equal(reads,1);assert.equal(laterReads,0);
});
test('HTTP accepts only undefined or false redirect flags and snapshots them once',async()=>{
 for(const flag of [undefined,false]) {
  const f=fixture('github');let statusReads=0,redirectReads=0,textReads=0,bodyCalls=0;
  await invokeResponse({
   get status(){return ++statusReads===1?200:503;},
   get redirected(){return ++redirectReads===1?flag:true;},
   get text(){textReads++;return async()=>{bodyCalls++;return JSON.stringify(f.response);};}
  },success(f));
  assert.equal(statusReads,1);assert.equal(redirectReads,1);assert.equal(textReads,1);assert.equal(bodyCalls,1);
 }
});
test('HTTP rejects malformed or throwing redirected getters without accessing text',async()=>{
 for(const flag of [true,'true','false',1,0,null,{},[],new Boolean(false),new Boolean(true)]) {
  let reads=0,textReads=0;
  await invokeResponse({status:200,get redirected(){reads++;return flag;},get text(){textReads++;throw boundaryError();}});
  assert.equal(reads,1);assert.equal(textReads,0);
 }
 let reads=0,textReads=0;
 await invokeResponse({status:200,get redirected(){reads++;throw boundaryError();},get text(){textReads++;throw boundaryError();}});
 assert.equal(reads,1);assert.equal(textReads,0);
});
test('HTTP rejects every non-primitive-string body without coercing it',async()=>{
 let coercions=0;
 const hostile={
  [Symbol.toPrimitive](){coercions++;return '{"x":1,"x":2}';},
  toString(){coercions++;return '{"x":1,"x":2}';},
  valueOf(){coercions++;throw boundaryError();}
 };
 for(const body of [undefined,null,42,false,true,{},[],new String('{}'),Buffer.from('{}'),hostile]) {
  let bodyCalls=0;
  await invokeResponse({status:200,async text(){bodyCalls++;return body;}});
  assert.equal(bodyCalls,1);
 }
 assert.equal(coercions,0);
});
test('HTTP primitive duplicate-key text reaches the parser unchanged',async()=>{
 let reads=0;
 await invokeResponse({status:200,async text(){reads++;return '{"x":1,"x":2}';}},failure('INVALID_RESPONSE'));
 assert.equal(reads,1);
});
test('HTTP sanitizes text getter, method and thenable failures without retry',async()=>{
 let getterReads=0;
 await invokeResponse({status:200,get text(){getterReads++;throw boundaryError();}});
 assert.equal(getterReads,1);
 for(const produce of [
  ()=>{throw boundaryError();},
  ()=>Promise.reject(boundaryError()),
  ()=>({get then(){throw boundaryError();}}),
  ()=>({then(){throw boundaryError();}}),
  ()=>({then(_resolve,reject){reject(boundaryError());}})
 ]) {
  let bodyCalls=0;
  await invokeResponse({status:200,text(){bodyCalls++;return produce();}});
  assert.equal(bodyCalls,1);
 }
});
test('HTTP sanitizes throwing and rejecting transport thenables',async()=>{
 const f=fixture('github');
 for(const make of [()=>({get then(){throw boundaryError();}}),()=>({then(){throw boundaryError();}}),()=>({then(_resolve,reject){reject(boundaryError());}})]) {
  let calls=0;
  const r=await executeHTTP(core(f),JSON.stringify(f.input),()=>{calls++;return make();});
  assert.deepEqual(r,failure('UPSTREAM_ERROR'));assert.equal(calls,1);
 }
});

test('HTTP numeric domain failures are fixed and precede the output budget',async()=>{
 const f=fixture('gitlab');f.manifest.view.fields={a:'/a',z:'/z'};const c=core(f);
 for(const body of ['{"a":"ok","z":1.5}','{"a":"ok","z":9007199254740992}',JSON.stringify({a:'x'.repeat(300),z:0.5})]) {
  const s=stub({body});assert.deepEqual(await executeHTTP(c,'{"id":"x"}',s.transport),failure('VIEW_MISMATCH'));assert.equal(s.calls.length,1);assert.equal(s.reads,1);
 }
});

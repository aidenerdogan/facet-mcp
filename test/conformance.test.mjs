import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadManifest,executeHTTP} from '../dist/index.js';
import {nativeFetchTransport} from '../dist/runtime.js';

const corpus=JSON.parse(readFileSync(new URL('../conformance/core-v0.1.json',import.meta.url),'utf8'));
const keys=(value,names)=>assert.deepEqual(Object.keys(value).sort(),[...names].sort());
keys(corpus,['corpusVersion','facetVersion','cases']);
assert.equal(corpus.corpusVersion,'1');assert.equal(corpus.facetVersion,'0.1');
assert.equal(new Set(corpus.cases.map(c=>c.id)).size,corpus.cases.length,'case IDs must be unique');
for(const c of corpus.cases) test(`conformance: ${c.id}`,async t=>{
 keys(c,['id','specSections','phase','purpose','inputs','expected']);
 assert.match(c.id,/^[a-z][a-z0-9.-]*$/);assert.ok(c.purpose.length);
 assert.ok(c.specSections.length);for(const section of c.specSections)assert.match(section,/^[0-9]+(?:\.[0-9]+)?$/);
 assert.ok(['manifest','request','execution'].includes(c.phase));
 keys(c.inputs,['manifestJSON','environment',...(c.phase==='manifest'?[]:['inputJSON']),...(c.phase==='execution'?['response']:[])]);
 const requests=[];let bodyReads=0;
 // Every native call is intercepted. No corpus phase can access the network.
 const fetch=t.mock.method(globalThis,'fetch',async(url,options)=>{
  assert.equal(c.phase,'execution','unexpected transport call');
  const {response}=c.inputs;
  keys(response,['status','redirected','contentType','body']);
  assert.equal(options.redirect,'error');keys(options,['method','headers','redirect','signal']);assert.ok(options.signal instanceof AbortSignal);
  requests.push({method:options.method,url,headers:options.headers});
  let bytes;
  if(response.body.encoding==='json-text') {
   keys(response.body,['encoding','text']);bytes=Buffer.from(response.body.text,'utf8');
  } else {
   assert.equal(response.body.encoding,'base64');keys(response.body,['encoding','base64']);
   bytes=Buffer.from(response.body.base64,'base64');
   assert.equal(bytes.toString('base64'),response.body.base64,'canonical base64 required');
  }
  const native=new Response(bytes,{status:response.status,headers:{'Content-Type':response.contentType}});
  Object.defineProperty(native,'redirected',{value:response.redirected});
  const read=native.body.getReader.bind(native.body);
  native.body.getReader=(...args)=>{bodyReads++;return read(...args);};
  return native;
 });
 if(c.phase==='manifest' && Object.hasOwn(c.expected,'error')) {
  keys(c.expected,['error','requestCount']);assert.equal(c.expected.error,'INVALID_MANIFEST');
  assert.throws(()=>loadManifest(c.inputs.manifestJSON,c.inputs.environment),error=>error instanceof Error && error.message===c.expected.error);
 } else {
  const core=loadManifest(c.inputs.manifestJSON,c.inputs.environment);
  if(c.phase==='manifest') {
   keys(c.expected,['descriptor','requestCount']);assert.deepEqual(core.describeTool(),c.expected.descriptor);
  } else if(c.phase==='request') {
   keys(c.expected,['request','requestCount']);assert.deepEqual(core.buildRequest(c.inputs.inputJSON),c.expected.request);
  } else {
   keys(c.expected,['result','contentBytes','requestCount','bodyReadCount','requests']);
   const actual=await executeHTTP(core,c.inputs.inputJSON,nativeFetchTransport);
   assert.deepEqual(actual,c.expected.result); // Includes exact compact JSON and the complete envelope.
   assert.equal(Buffer.byteLength(actual.content[0].text,'utf8'),c.expected.contentBytes);
   assert.ok(c.expected.contentBytes<=JSON.parse(c.inputs.manifestJSON).view.maxBytes);
   assert.deepEqual(requests,c.expected.requests);
   assert.equal(bodyReads,c.expected.bodyReadCount);
  }
 }
 assert.equal(fetch.mock.callCount(),c.expected.requestCount);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {observeTransport} from '../acceptance/observe.mjs';

test('acceptance observer transparently delegates and retains only sanitized metadata',()=>{
 const records=[],calls=[],value=Promise.resolve('return'),failure=new Error('ERROR_SENTINEL');
 let fail=false;
 const delegate={sessionId:'SESSION_SENTINEL',hasPerRequestStream:true,
  start(){assert.equal(this,delegate);return value;},close(){assert.equal(this,delegate);return value;},
  send(message,options){assert.equal(this,delegate);calls.push([message,options]);if(fail)throw failure;return value;},
  setProtocolVersion(v){assert.equal(this,delegate);return v;},setSupportedProtocolVersions(v){assert.equal(this,delegate);return v;}};
 const observer=observeTransport(delegate,records);
 const message={jsonrpc:'2.0',id:'ID_SENTINEL',method:'tools/call',params:{arguments:{secret:'ARGUMENT_SENTINEL'},_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{secret:'CAPABILITY_SENTINEL'},'io.modelcontextprotocol/clientInfo':{name:'CLIENT_SENTINEL'}}}};
 const before=structuredClone(message),options={relatedRequestId:'OPTIONS_SENTINEL'};
 assert.equal(observer.start(),value);assert.equal(observer.send(message,options),value);assert.equal(observer.close(),value);
 assert.equal(calls[0][0],message);assert.equal(calls[0][1],options);assert.deepEqual(message,before);
 for(const name of ['onmessage','onerror','onclose']) {
  const callback=(...args)=>args;observer[name]=callback;assert.equal(delegate[name],callback);assert.equal(observer[name],callback);
  assert.deepEqual(delegate[name](message,options),[message,options]);
 }
 assert.equal(observer.sessionId,delegate.sessionId);observer.sessionId='new-session';assert.equal(delegate.sessionId,'new-session');assert.equal(observer.hasPerRequestStream,true);
 assert.equal(observer.setProtocolVersion('version'),'version');const versions=['version'];assert.equal(observer.setSupportedProtocolVersions(versions),versions);
 assert.deepEqual(records,[{method:'tools/call',protocolVersion:'2026-07-28',clientCapabilitiesPresent:true,clientInfoPresent:true}]);
 assert.ok(!JSON.stringify(records).includes('SENTINEL'));
 fail=true;assert.throws(()=>observer.send(message,options),e=>e===failure);
 for(const name of ['start','close','setProtocolVersion','setSupportedProtocolVersions']) {delegate[name]=()=>{throw failure;};assert.throws(()=>observer[name](),e=>e===failure);}
 assert.equal(observeTransport({start(){},send(){},close(){}},[]).setProtocolVersion,undefined);
});

test('acceptance observer rejects invalid metadata and ignores notifications and responses',()=>{
 let calls=0;const records=[],delegate={send(){calls++;return 7;}};
 const observed=observeTransport(delegate,records);
 for(const capabilities of [undefined,null,[],true,'CAPABILITY_SENTINEL']) {
  assert.throws(()=>observed.send({id:1,method:'tools/list',params:{_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':capabilities}}}));
 }
 assert.equal(calls,0);assert.deepEqual(records,[]);
 assert.equal(observed.send({method:'notifications/test',params:{secret:'SENTINEL'}}),7);
 assert.equal(observed.send({id:1,result:{secret:'SENTINEL'}}),7);assert.deepEqual(records,[]);
});

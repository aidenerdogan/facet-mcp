import assert from 'node:assert/strict';

/** Acceptance-only decorator of the SDK's public Transport contract. */
export function observeTransport(delegate, records) {
 const observer={
  start(){return delegate.start();},
  close(){return delegate.close();},
  send(message,options){
   if(Object.hasOwn(message,'id') && typeof message.method==='string') {
    const meta=message.params?._meta;
    const capabilities=meta?.['io.modelcontextprotocol/clientCapabilities'];
    assert.equal(meta?.['io.modelcontextprotocol/protocolVersion'],'2026-07-28');
    assert.ok(meta && Object.hasOwn(meta,'io.modelcontextprotocol/clientCapabilities'));
    assert.ok(capabilities!==null && typeof capabilities==='object' && !Array.isArray(capabilities));
    records.push({method:message.method,protocolVersion:meta['io.modelcontextprotocol/protocolVersion'],clientCapabilitiesPresent:true,clientInfoPresent:Object.hasOwn(meta,'io.modelcontextprotocol/clientInfo')});
   }
   return delegate.send(message,options);
  },
  get onmessage(){return delegate.onmessage;},set onmessage(value){delegate.onmessage=value;},
  get onerror(){return delegate.onerror;},set onerror(value){delegate.onerror=value;},
  get onclose(){return delegate.onclose;},set onclose(value){delegate.onclose=value;},
  get hasPerRequestStream(){return delegate.hasPerRequestStream;},
  get sessionId(){return delegate.sessionId;},set sessionId(value){delegate.sessionId=value;}
 };
 for(const name of ['setProtocolVersion','setSupportedProtocolVersions']) {
  if(typeof delegate[name]==='function')observer[name]=(...args)=>delegate[name](...args);
 }
 return observer;
}

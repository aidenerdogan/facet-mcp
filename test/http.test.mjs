import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Client, StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {loadManifest,executeHTTP} from '../dist/index.js';
import {createFacetHttpHandler} from '../dist/server.js';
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

// Local Fetch requests only. The host adapter supplies the actual Host header.
const endpoint = 'https://mcp.example.test:8443/mcp';
const origin = new URL(endpoint).origin;
const authority = new URL(endpoint).host;
const authorize = headers => headers.get('authorization') === 'Bearer HOST_SENTINEL';
const incoming = {host:authority, origin, authorization:'Bearer HOST_SENTINEL'};
const fixtureTools = [fixture('github'), fixture('gitlab')];
const httpTools = fixtureTools.map(core);
const identity = {'io.modelcontextprotocol/serverInfo':{name:'facetsieve',version:'1.4.2'}};

function handlerFor(t, transport, options = {}) {
  const handler = createFacetHttpHandler(httpTools, transport, {endpoint, authorize, ...options});
  t.after(() => handler.close());
  return handler;
}

async function httpClient(t, handler, browser = false) {
  const client = new Client({name:'http-test', version:'1'}, {versionNegotiation:{mode:{pin:'2026-07-28'}}});
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    async fetch(url, init) {
      const request = new Request(url, init);
      request.headers.set('host', authority);
      request.headers.set('authorization', incoming.authorization);
      if (browser) request.headers.set('origin', origin);
      const response = await handler.fetch(request);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.ok(!(await response.clone().text()).includes('SENTINEL'));
      return response;
    }
  });
  t.after(() => client.close());
  await client.connect(transport);
  assert.equal(client.getProtocolEra(), 'modern');
  return {
    list:() => client.listTools(),
    call:(index = 0) => client.callTool({
      name:fixtureTools[index].manifest.name, arguments:fixtureTools[index].input
    })
  };
}

function post(url = endpoint, headers = incoming, body = '{}') {
  return new Request(url, {method:'POST', body, headers:{
    ...headers, 'Content-Type':'application/json', Accept:'application/json, text/event-stream'
  }});
}

test('HTTP handler requires an explicit authorizer and canonical HTTPS endpoint', () => {
  for (const options of [
    undefined, {}, {endpoint}, {endpoint, authorize:true}, {endpoint, authorize, legacy:true},
    Object.create({endpoint, authorize}),
    ...['http://mcp.test/mcp', 'https://user:PASS_SENTINEL@mcp.test/mcp',
      'https://*.test/mcp', '/mcp', endpoint+'?', endpoint+'#', endpoint+'?debug=1',
      origin+'/../mcp'].map(endpoint => ({endpoint, authorize}))
  ]) {
    assert.throws(() => createFacetHttpHandler(httpTools, async () => assert.fail(), options),
      /^Error: INVALID_HTTP_OPTIONS$/);
  }
});

test('endpoint, Host, Origin and method are checked before authorization or reading a body', async t => {
  let authorizations = 0, calls = 0;
  const handler = handlerFor(t, async () => { calls++; }, {authorize:() => { authorizations++; return true; }});
  const {host, ...withoutHost} = incoming;
  for (const request of [
    post('https://other.test/mcp'), post(endpoint+'?debug=1'), post(endpoint+'/'),
    post(endpoint.replace('https:', 'http:')), post(endpoint, withoutHost),
    post(endpoint, {...incoming, host:'mcp.example.test', 'x-forwarded-host':authority}),
    post(endpoint, {...incoming, host:'other.test:8443'}),
    ...['null', '', '*', 'https://other.test', 'https://mcp.example.test',
      origin+'/', origin+', https://other.test'].map(origin => post(endpoint, {...incoming, origin}))
  ]) {
    const response = await handler.fetch(request);
    assert.equal(response.status, 403);
    assert.equal(await response.text(), '');
    assert.equal(request.bodyUsed, false);
  }
  const get = await handler.fetch(new Request(endpoint, {headers:incoming}));
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');
  assert.equal(authorizations, 0);
  assert.equal(calls, 0);
});

test('authorization denies exceptions and nonboolean results without details or body reads', async t => {
  let calls = 0;
  for (const check of [
    () => false, () => undefined, () => 1, async () => 'true',
    () => { throw new Error('AUTH_SENTINEL'); }, async () => { throw new Error('SECRET_SENTINEL'); }
  ]) {
    const handler = handlerFor(t, async () => { calls++; }, {authorize:check});
    const request = post();
    const response = await handler.fetch(request);
    assert.equal(request.bodyUsed, false);
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(await response.text(), '');
  }
  assert.equal(calls, 0);
});

test('modern HTTP rejects legacy handshakes and bounds actual POST bodies', async t => {
  let calls = 0;
  const handler = handlerFor(t, async () => { calls++; });
  const legacy = await handler.fetch(post(endpoint, incoming, JSON.stringify({
    jsonrpc:'2.0', id:1, method:'initialize', params:{
      protocolVersion:'2025-11-25', clientInfo:{name:'legacy',version:'1'}, capabilities:{}
    }
  })));
  assert.equal(legacy.status, 400);
  assert.equal((await legacy.json()).error.code, -32022);
  const large = post(endpoint, {...incoming, 'content-length':'2'}, ' '.repeat(2*1024*1024) + '{}');
  assert.equal((await handler.fetch(large)).status, 413);
  assert.equal(calls, 0);
});

test('SDK HTTP requests reauthorize each exchange and keep host and upstream credentials separate', async t => {
  const requests = [];
  let checks = 0;
  const handler = handlerFor(t, async (url, {headers}) => {
    requests.push({url,headers});
    return {status:200, text:async () => JSON.stringify(fixtureTools[0].response)};
  }, {authorize:async headers => {
    checks++;
    const allowed = authorize(headers);
    headers.set('host','CHANGED_SENTINEL');
    return allowed;
  }});
  const client = await httpClient(t, handler, true);
  assert.deepEqual((await client.list()).tools, httpTools.map(c => c.describeTool()));
  const {resultType, ...expected} = success(fixtureTools[0]);
  assert.deepEqual(await client.call(), {...expected, _meta:identity});
  assert.equal(checks, 3); // Discovery, list and call.
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].headers, {Accept:'application/json', Authorization:'Bearer '+token});
  assert.ok(!JSON.stringify(requests).includes('HOST_SENTINEL'));
  await handler.close();
  assert.equal((await handler.fetch(post())).status, 503);
});

test('HTTP clients and distinct tools share concurrency and rolling request limits', {timeout:5000}, async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let calls = 0;
  const handler = handlerFor(t, async url => {
    calls++;
    const f = fixtureTools[url.startsWith('https://gitlab.com/') ? 1 : 0];
    entered.resolve();
    await release.promise;
    return {status:200, text:async () => JSON.stringify(f.response)};
  }, {limitsJSON:'{"maxConcurrent":1,"callsPerMinute":2}'});
  const a = await httpClient(t, handler), b = await httpClient(t, handler, true);
  const first = a.call(0);
  await entered.promise;
  assert.equal((await b.call(1)).content[0].text, '{"error":"BUSY"}');
  assert.equal(calls, 1);
  release.resolve();
  assert.equal((await first).isError, false);
  assert.equal((await b.call(1)).isError, false);
  assert.equal((await a.call(0)).content[0].text, '{"error":"BUSY"}');
  assert.equal(calls, 2);
});

test('HTTP byte budgets are debited atomically across requests and isolated per handler', {timeout:5000}, async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const f = fixture('github');
  f.response.title = f.expected.title = '雪';
  const budget = Buffer.byteLength(success(f).content[0].text);
  let calls = 0;
  const metrics = [];
  const send = async () => {
    if (++calls === 1) { entered.resolve(); await release.promise; }
    return {status:200, text:async () => JSON.stringify(f.response)};
  };
  const limitsJSON = JSON.stringify({maxSessionBytes:budget});
  const handler = handlerFor(t, send, {limitsJSON, onMetric:m => metrics.push(m.outcome)});
  const a = await httpClient(t, handler), b = await httpClient(t, handler);
  const first = a.call();
  await entered.promise;
  assert.equal((await b.call()).isError, false);
  release.resolve();
  assert.equal((await first).content[0].text, '{"error":"OUTPUT_TOO_LARGE"}');
  assert.equal((await b.call()).content[0].text, '{"error":"BUSY"}');
  assert.deepEqual(metrics, ['success','budget','budget']);
  assert.equal(calls, 2);
  const separate = await httpClient(t, handlerFor(t, send, {limitsJSON}));
  assert.equal((await separate.call()).isError, false);
});

for (const stop of ['disconnect', 'close']) test(`HTTP ${stop} aborts in-flight transport work`,
  {timeout:5000}, async t => {
    const started = Promise.withResolvers();
    const handler = handlerFor(t, async (_url, {signal}) => {
      started.resolve(signal);
      return new Promise(() => {});
    });
    const controller = new AbortController();
    const name = fixtureTools[0].manifest.name;
    const request = post(endpoint, {...incoming,
      'MCP-Protocol-Version':'2026-07-28', 'MCP-Method':'tools/call', 'MCP-Name':name
    }, JSON.stringify({jsonrpc:'2.0', id:1, method:'tools/call', params:{
      name, arguments:fixtureTools[0].input,
      _meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28', 'io.modelcontextprotocol/clientCapabilities':{}}
    }}));
    const pending = handler.fetch(new Request(request, {signal:controller.signal}));
    const upstreamSignal = await started.promise;
    if (stop === 'disconnect') controller.abort();
    else await handler.close();
    const response = await pending;
    assert.equal(upstreamSignal.aborted, true);
    assert.equal(response.status, 499);
    assert.equal(await response.text(), '');
  });

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createMcpHandler} from '@modelcontextprotocol/server';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {loadManifest} from '../dist/index.js';
import {createFacetServer} from '../dist/mcp.js';
const fixture=JSON.parse(readFileSync(new URL('../fixtures/github.json',import.meta.url)));
const token='CREDENTIAL_SENTINEL';
const core=(f=fixture)=>loadManifest(JSON.stringify(f.manifest),{GITHUB_TOKEN:token});
const identity={'io.modelcontextprotocol/serverInfo':{name:'facetsieve',version:'1.4.2'}};
function assertMcpResult(actual,expected,messages) {
 const {resultType,...decoded}=expected;
 assert.deepEqual(actual,{...decoded,_meta:identity});
 const wire=messages.responses.filter(m=>m.result?.content).at(-1);
 assert.deepEqual(wire.result,{...expected,_meta:identity});
 for(const sentinel of [token,'SENTINEL','HEADER_SENTINEL','EXCEPTION_SENTINEL']) assert.ok(!JSON.stringify([actual,wire]).includes(sentinel));
}
const error=code=>({resultType:'complete',isError:true,content:[{type:'text',text:JSON.stringify({error:code})}]});
test('descriptor is fresh and exposes only tool metadata without mutating policy',()=>{
 const c=core(),expected={name:fixture.manifest.name,description:fixture.manifest.description,inputSchema:fixture.manifest.inputSchema};
 assert.deepEqual(c.describeTool(),expected);
 const d=c.describeTool();d.name='changed';d.description='changed';d.inputSchema.properties.issue_number.minimum=-9;d.inputSchema.required.length=0;
 assert.deepEqual(c.describeTool(),expected);
 assert.deepEqual(c.execute('{"issue_number":0}','{}'),error('INVALID_INPUT'));
 assert.equal(c.buildRequest('{"issue_number":1}').headers.Authorization,`Bearer ${token}`);
});
async function connect(t,upstream,f=fixture) {
 const c=core(f),messages=[];messages.responses=[];
 const handler=createMcpHandler(()=>createFacetServer(c,upstream),{legacy:'reject'});
 const client=new Client({name:'facetsieve-contract',version:'1.4.2'},{versionNegotiation:{mode:{pin:'2026-07-28'}}});
 const transport=new StreamableHTTPClientTransport(new URL('https://mcp.test/mcp'),{fetch:async(url,init)=>{
  const request=new Request(url,init);messages.push(await request.clone().json());const response=await handler.fetch(request);
  const text=await response.clone().text();
  if(response.headers.get('content-type')?.includes('text/event-stream')) {
   for(const line of text.split('\n')) if(line.startsWith('data: ')) messages.responses.push(JSON.parse(line.slice(6)));
  } else if(text) messages.responses.push(JSON.parse(text));
  return response;
 }});
 t.after(()=>client.close());
 await client.connect(transport);
 assert.equal(client.getProtocolEra(),'modern');
 return {client,c,messages};
}
test('modern MCP discovery, exact listing and exact successful call',async t=>{
 const calls=[];
 const {client,c,messages}=await connect(t,async(...args)=>{calls.push(args);return {status:200,headers:{hidden:'HEADER_SENTINEL'},text:async()=>JSON.stringify(fixture.response)};});
 const listed=await client.listTools();assert.deepEqual(listed.tools,[c.describeTool()]);
 const r=await client.callTool({name:fixture.manifest.name,arguments:fixture.input});
 assertMcpResult(r,c.execute(JSON.stringify(fixture.input),JSON.stringify(fixture.response)),messages);
 assert.equal(calls.length,1);
 const req=c.buildRequest(JSON.stringify(fixture.input));const [url,{signal,...options}]=calls[0];
 assert.ok(signal instanceof AbortSignal);
 assert.deepEqual([url,options],[req.url,{method:'GET',headers:req.headers,redirect:'error'}]);
 assert.ok(messages.some(m=>m.method==='server/discover'));
 assert.ok(messages.every(m=>m.params._meta['io.modelcontextprotocol/protocolVersion']==='2026-07-28'));
});
test('modern MCP invalid arguments retain fixed input errors and zero upstream calls',async t=>{
 let calls=0;const {client,messages}=await connect(t,async()=>{calls++;throw new Error(token);});
 for(const args of [{},{issue_number:1,extra:'INPUT_SENTINEL'},{issue_number:'bad'},{issue_number:0},{issue_number:2147483648}]) assertMcpResult(await client.callTool({name:fixture.manifest.name,arguments:args}),error('INVALID_INPUT'),messages);
 assertMcpResult(await client.callTool({name:fixture.manifest.name}),error('INVALID_INPUT'),messages);
 assert.equal(calls,0);
});
test('modern MCP upstream exceptions remain sanitized fixed errors',async t=>{
 let calls=0;const {client,messages}=await connect(t,async()=>{calls++;throw new Error(`EXCEPTION_SENTINEL ${token}`);});
 assertMcpResult(await client.callTool({name:fixture.manifest.name,arguments:fixture.input}),error('UPSTREAM_ERROR'),messages);assert.equal(calls,1);
});
test('modern MCP non-2xx bodies and headers never become result data',async t=>{
 let calls=0,reads=0;
 const {client,messages}=await connect(t,async()=>{calls++;return {status:503,headers:{secret:'HEADER_SENTINEL'},text:async()=>{reads++;return `BODY_SENTINEL ${token}`;}};});
 assertMcpResult(await client.callTool({name:fixture.manifest.name,arguments:fixture.input}),error('UPSTREAM_ERROR'),messages);
 assert.equal(calls,1);assert.equal(reads,0);
});
test('malformed MCP argument envelopes remain SDK protocol errors',async t=>{
 let calls=0;const {client}=await connect(t,async()=>{calls++;throw new Error(token);});
 await assert.rejects(()=>client.callTool({name:fixture.manifest.name,arguments:[]}));
 assert.equal(calls,0);
});
test('modern MCP GitLab fixture also advertises and executes the exact descriptor',async t=>{
 const f=JSON.parse(readFileSync(new URL('../fixtures/gitlab.json',import.meta.url)));
 let calls=0;const {client,c,messages}=await connect(t,async()=>{calls++;return {status:200,text:async()=>JSON.stringify(f.response)};},f);
 assert.deepEqual((await client.listTools()).tools,[c.describeTool()]);
 assertMcpResult(await client.callTool({name:f.manifest.name,arguments:f.input}),c.execute(JSON.stringify(f.input),JSON.stringify(f.response)),messages);
 assert.equal(calls,1);
});
test('tool names reject SDK registry collisions and invalid syntax without registration warnings',async t=>{
 const warnings=[];t.mock.method(console,'warn',(...args)=>warnings.push(args));
 for(const name of ['a','A_0','_','a'.repeat(128),'tool.name-2']) {
  const f=structuredClone(fixture);f.manifest.name=name;
  const server=createFacetServer(core(f),async()=>{throw new Error('unused');});await server.close();
 }
 for(const name of ['', 'a'.repeat(129),'café','a b','a/b','a\n','a\t','-a','a-','.a','a.',...Object.getOwnPropertyNames(Object.prototype)]) {
  const f=structuredClone(fixture);f.manifest.name=name;
  assert.throws(()=>core(f),/^Error: INVALID_MANIFEST$/,name);
 }
 assert.deepEqual(warnings,[]);
});
function rawHarness(f=fixture) {
 let calls=0;
 const c=core(f),handler=createMcpHandler(()=>createFacetServer(c,async()=>{calls++;return {status:200,headers:{private:'HEADER_SENTINEL'},text:async()=>JSON.stringify(f.response)};}),{legacy:'reject'});
 return {c,get calls(){return calls;},async call(args,name=f.manifest.name) {
  const meta=JSON.stringify({'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{}});
  const params=`{"name":${JSON.stringify(name)},"_meta":${meta}${args===undefined?'':`,"arguments":${args}`}}`;
  const response=await handler.fetch(new Request('https://mcp.test/mcp',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':'2026-07-28','MCP-Method':'tools/call','MCP-Name':String(name)},body:`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":${params}}`}));
  const text=await response.text();
  const messages=response.headers.get('content-type')?.includes('text/event-stream')?text.split('\n').filter(l=>l.startsWith('data: ')).map(l=>JSON.parse(l.slice(6))):[JSON.parse(text)];
  assert.equal(messages.length,1); // No notification or secondary result channel.
  for(const marker of ['INPUT_SENTINEL','HEADER_SENTINEL',token])assert.ok(!text.includes(marker));
  return messages[0];
 }};
}
test('raw MCP extra prototype keys produce exact INVALID_INPUT with zero upstream calls',async t=>{
 const writes=[];
 t.mock.method(process.stdout,'write',(...args)=>{writes.push(args[0]);return true;});
 t.mock.method(process.stderr,'write',(...args)=>{writes.push(args[0]);return true;});
 const h=rawHarness();
 for(const key of ['__proto__','constructor','toString','hasOwnProperty']) {
  const wire=await h.call(`{"issue_number":1,${JSON.stringify(key)}:"INPUT_SENTINEL"}`);
  assert.deepEqual(wire.result,{...error('INVALID_INPUT'),_meta:identity});assert.equal(h.calls,0);
 }
 assert.deepEqual(writes,[]);
});
test('raw MCP declared __proto__ argument is preserved and executable',async t=>{
 const f=structuredClone(fixture);
 f.manifest.inputSchema={type:'object',properties:JSON.parse('{"__proto__":{"type":"string","minLength":1,"maxLength":40}}'),required:['__proto__'],additionalProperties:false};
 f.manifest.request.url='https://example.com/{__proto__}';
 const {client,c}=await connect(t,async()=>({status:200,text:async()=>JSON.stringify(f.response)}),f);
 const listed=await client.listTools();assert.deepEqual(listed.tools,[c.describeTool()]);
 assert.ok(Object.hasOwn(listed.tools[0].inputSchema.properties,'__proto__'));
 const h=rawHarness(f),wire=await h.call('{"__proto__":"a/b"}');
 assert.deepEqual(wire.result,{...h.c.execute('{"__proto__":"a/b"}',JSON.stringify(f.response)),_meta:identity});assert.equal(h.calls,1);
});
test('raw MCP retains semantic failures, protocol errors and ordinary valid calls',async()=>{
 const h=rawHarness();
 for(const args of [undefined,'{}','{"issue_number":1,"extra":1}','{"issue_number":"bad"}','{"issue_number":0}']) assert.deepEqual((await h.call(args)).result,{...error('INVALID_INPUT'),_meta:identity});
 for(const args of ['null','[]','1','"bad"']) {const wire=await h.call(args);assert.equal(wire.error.code,-32602);assert.equal(wire.result,undefined);}
 for(const name of ['unknown',1]) {const wire=await h.call('{}',name);assert.equal(wire.error.code,-32602);}
 assert.equal(h.calls,0);
 const wire=await h.call('{"issue_number":1}');assert.deepEqual(wire.result,{...h.c.execute('{"issue_number":1}',JSON.stringify(fixture.response)),_meta:identity});assert.equal(h.calls,1);
});
test('duplicate MCP wire members collapse before core whereas direct core rejects duplicates',async()=>{
 const h=rawHarness(),input='{"issue_number":0,"issue_number":1}';
 assert.deepEqual(h.c.execute(input,JSON.stringify(fixture.response)),error('INVALID_INPUT'));
 const wire=await h.call(input);assert.equal(wire.result.isError,false);assert.equal(h.calls,1);
});

test('modern required metadata and unsupported versions fail before upstream without disclosure',async()=>{
 let calls=0;
 const handler=createMcpHandler(()=>createFacetServer(core(),async()=>{calls++;throw new Error('UPSTREAM_SENTINEL');}),{legacy:'reject'});
 for(const [version,meta,code] of [
  ['2026-07-28',{},-32602],
  ['2026-07-28',{'io.modelcontextprotocol/protocolVersion':'2026-07-28'},-32602],
  ['2099-01-01',{'io.modelcontextprotocol/protocolVersion':'2099-01-01','io.modelcontextprotocol/clientCapabilities':{}},-32022]
 ]) {
  const response=await handler.fetch(new Request('https://mcp.test/mcp',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':version,'MCP-Method':'tools/call','MCP-Name':fixture.manifest.name},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:fixture.manifest.name,arguments:{issue_number:1,extra:'ARGUMENT_SENTINEL'},_meta:meta}})}));
  const text=await response.text();
  const messages=response.headers.get('content-type')?.includes('text/event-stream')?text.split('\n').filter(l=>l.startsWith('data: ')).map(l=>JSON.parse(l.slice(6))):[JSON.parse(text)];
  assert.equal(messages.length,1);assert.equal(messages[0].error.code,code);assert.equal(messages[0].result,undefined);
  for(const secret of ['SENTINEL',token,fixture.manifest.description,fixture.manifest.request.url])assert.ok(!text.includes(secret));
  assert.equal(calls,0);
 }
});

test('both API disclosure fixtures remain exact across changed excluded fields and output channels',async t=>{
 const writes=[];t.mock.method(process.stdout,'write',chunk=>{writes.push(chunk);return true;});t.mock.method(process.stderr,'write',chunk=>{writes.push(chunk);return true;});
 for(const provider of ['github','gitlab']) {
  const f=JSON.parse(readFileSync(new URL(`../fixtures/${provider}.json`,import.meta.url)));
  const expected=core(f).execute(JSON.stringify(f.input),JSON.stringify(f.response));
  f.response.extra='EXCLUDED_SENTINEL';
  if(f.response.user)f.response.user.private='NESTED_SENTINEL';
  if(f.response.namespace)f.response.namespace.private='NESTED_SENTINEL';
  const h=rawHarness(f),wire=await h.call(JSON.stringify(f.input));
  assert.deepEqual(wire.result,{...expected,_meta:identity});assert.equal(h.calls,1);
  assert.ok(!JSON.stringify(wire).includes('SENTINEL'));
 }
 assert.deepEqual(writes,[]);
});

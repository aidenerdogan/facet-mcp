import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {InMemoryTransport} from '@modelcontextprotocol/server';
import {loadManifest, executeHTTP, contentBytes, error} from '../dist/index.js';
import {createFacetHttpHandler,loadLimits, createFacetServer, nativeFetchTransport} from '../dist/server.js';

const example = file => readFileSync(new URL('../examples/advanced/'+file+'.json',import.meta.url),'utf8');
const [a,b] = [example('page-1'),example('page-2')];
const input = '{"region":"eu"}';
const config = JSON.parse(example('orders'));
const load = (mutate=()=>{},env={}) => {
  const doc = structuredClone(config);
  mutate(doc,doc.request,doc.view);
  return loadManifest(JSON.stringify(doc),env);
};
const core = load();
const expected = [
  {id:1,lines:[{price:'19.9900',sku:'B'}],shop:{name:'Elm'}},
  {id:2,lines:[{price:'0.123456789012345678901',sku:'A'}],note:'Gift',shop:{name:'Oak'}}
];
const result = {resultType:'complete',isError:false,content:[{type:'text',text:JSON.stringify(expected)}],structuredContent:{items:expected}};
const response = text => ({status:200,text:async()=>text});
const bytes = contentBytes(result);

test('advanced profile binds page numbers and credentials at the adapter only',async()=>{
  const c = load((_,r)=>r.apiKeyEnv='EXAMPLE', {EXAMPLE:'PRIVATE-SENTINEL'});
  const urls = [];
  const actual=await executeHTTP(c,input,async(url,options)=>{
    urls.push(url);
    assert.deepEqual(options.headers,{Accept:'application/json','X-API-Key':'PRIVATE-SENTINEL'});
    assert.equal(options.redirect,'error');
    return response(urls.length === 1 ? a : b);
  });
  assert.deepEqual(actual,result);
  assert.deepEqual(urls,[1,2].map(i=>'https://orders.example.org/v1/orders?region=eu&page='+i));
  assert.doesNotMatch(JSON.stringify([c,c.describeTool(),actual]),/PRIVATE|EXAMPLE|Excluded/);
  assert.deepEqual(c.buildRequest('{"region":"eu","page":3}'),{error:'INVALID_INPUT'});
  for (const key of [undefined,'','with spaces','a\nb',123]) {
    assert.throws(()=>load((_,r)=>r.apiKeyEnv='EXAMPLE',{EXAMPLE:key}),/INVALID_MANIFEST/);
  }
});

test('closed pagination grammar and profile separation',()=>{
  for (const mutate of [
    (d)=>d.facetVersion='1.0', (_,r)=>r.url+='?p=1', (_,r)=>r.pagination.pageKey='region',
    (_,r)=>r.pagination.hasMore='/data', (_,r)=>r.pagination.hasMore='/a~',
    (_,r)=>r.pagination.pageKey='p=a', (_,r)=>r.pagination.next='/next',
    (_,r)=>r.pagination.maxPages=11, (_,r)=>r.pagination.maxPages=0,
    (_,r)=>r.pagination.maxPages=2.5, (_,r,v)=>delete v.list, (_,r,v)=>v.list.pointer='',
    (_,r)=>{r.apiKeyEnv='A';r.bearerTokenEnv='B'}
  ]) assert.throws(()=>load(mutate,{A:'demo',B:'demo'}),/INVALID_MANIFEST/);
});

test('only complete sequences pass, all limits include every row and copy',()=>{
  assert.deepEqual(core.executePages(input,[a,b]),result);
  const empty='{"meta":{"more":true},"data":[]}';
  assert.deepEqual(core.executePages(input,[a,empty,b]),result);
  for(const pages of [[],[a],[b,b],[empty,empty,empty],[a,a,a],[a,'{}'],[a,b.replace('false','0')]]) {
    assert.deepEqual(core.executePages(input,pages),error('VIEW_MISMATCH'));
  }
  assert.deepEqual(core.executePages(input,[a,'{"meta":1,"meta":2}']),error('INVALID_RESPONSE'));
  assert.deepEqual(core.executePages('{}',[]),error('INVALID_INPUT'));
  assert.deepEqual(load((_,r,v)=>v.list.maxItems=1).executePages(input,[a,b]),error('VIEW_MISMATCH'));
  assert.deepEqual(load((_,r,v)=>v.maxBytes=bytes).executePages(input,[a,b]),result);
  assert.deepEqual(load((_,r,v)=>v.maxBytes=bytes-1).executePages(input,[a,b]),error('OUTPUT_TOO_LARGE'));
  const single=load((_,r,v)=>{delete r.pagination; delete v.list; v.fields={name:'/name'};v.maxBytes=256});
  for (const n of [117,118]) {
    const text=JSON.stringify({name:'a'.repeat(n)});
    const actual=single.execute(input,text);
    if(n===117) assert.deepEqual(actual.structuredContent,JSON.parse(text));
    else assert.deepEqual(actual,error('OUTPUT_TOO_LARGE'));
  }
});

test('partial results never escape on cap exhaustion, cancellation, drift or transport failure',async()=>{
  for(const [next,code] of [[()=>response('bad'),'INVALID_RESPONSE'],[()=>response('{}'),'VIEW_MISMATCH'],
    [()=>({status:302}),'UPSTREAM_ERROR'],[()=>{throw new Error('SENTINEL')},'UPSTREAM_ERROR']]) {
    let calls=0;
    assert.deepEqual(await executeHTTP(core,input,async()=>++calls===1?response(a):next()),error(code));
    assert.equal(calls,2);
  }
  let calls=0;
  assert.deepEqual(await executeHTTP(core,input,async()=>{calls++;return response(a)}),error('VIEW_MISMATCH'));
  assert.equal(calls,3);
  const abort=new AbortController();
  calls=0;
  assert.deepEqual(await executeHTTP(core,input,async()=>{
    calls++;abort.abort();return response(a);
  },abort.signal),error('UPSTREAM_ERROR'));
  assert.equal(calls,1);
});

test('aggregate HTTP allowance counts BOM bytes and limits the second response',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>new Response(++calls%2 ? '\uFEFF'+a : b));
  for(const n of [3,2]) {
    const limits=loadLimits(JSON.stringify({maxResponseBytes:Buffer.byteLength(a+b)+n}));
    assert.deepEqual(await executeHTTP(core,input,nativeFetchTransport,undefined,limits),n===3?result:error('UPSTREAM_ERROR'));
  }
  assert.equal(calls,4);
});

test('time spent on earlier pages reduces the next page deadline',async t=>{
  let now=0,calls=0;
  t.mock.method(performance,'now',()=>now);
  const actual=await executeHTTP(core,input,async(_,opts)=>{
    calls++;
    assert.equal(opts.timeoutMs,calls===1?100:20);
    now+=calls===1?80:21;
    return response(calls===1?a:b);
  },undefined,loadLimits('{"timeoutMs":100}'));
  assert.equal(calls,2);
  assert.deepEqual(actual,error('UPSTREAM_ERROR'));
});

for(const mode of ['legacy',{pin:'2026-07-28'}]) test('MCP returns and charges both copies, '+JSON.stringify(mode),async t=>{
  let calls=0;
  const metrics=[];
  const fetcher=async()=>response(++calls%2?a:b);
  const options={onMetric:m=>metrics.push(m),limitsJSON:JSON.stringify({maxSessionBytes:bytes})};
  const client=new Client({name:'facetsieve-pages',version:'1'},{versionNegotiation:{mode}});
  if(mode==='legacy'){
    const server=createFacetServer(core,fetcher,{...options,legacy:true});
    const [host,remote]=InMemoryTransport.createLinkedPair();
    t.after(async()=>{await client.close();await server.close()});
    await server.connect(remote);await client.connect(host);
  }else{
    const endpoint='https://mcp.example.org/mcp';
    const handler=createFacetHttpHandler(core,fetcher,{...options,endpoint,authorize:()=>true});
    t.after(async()=>{await client.close();await handler.close()});
    await client.connect(new StreamableHTTPClientTransport(new URL(endpoint),{
      fetch(url,init){
        const request=new Request(url,init);
        request.headers.set('host','mcp.example.org');
        return handler.fetch(request);
      }
    }));
  }
  const call=()=>client.callTool({name:'orders',arguments:JSON.parse(input)});
  const first=await call();
  assert.deepEqual(first.content,result.content);
  assert.deepEqual(first.structuredContent,result.structuredContent);
  const second=await call();
  assert.deepEqual(second.content,error('BUSY').content);
  assert.equal(second.structuredContent,undefined);
  assert.equal(calls,2);
  assert.equal(metrics[0].outputBytes,bytes);
});

test('CLI replays page files in order and emits just one approved text view',()=>{
  for(const pages of [['page-1','page-2'],['page-1']]){
    const child=spawnSync(process.execPath,['dist/main.js','preview','examples/advanced/orders.json','orders',input,
      ...pages.map(p=>'examples/advanced/'+p+'.json')],{cwd:new URL('../',import.meta.url),encoding:'utf8',timeout:5000});
    assert.ifError(child.error);
    assert.equal(child.status,pages.length===2?0:2);
    assert.equal(child.stdout.trim(),pages.length===2?result.content[0].text:error('VIEW_MISMATCH').content[0].text);
  }
});

test('aggregate row and continuation mismatches precede field overflow on the same page',()=>{
  const oversized = b.replace('Gift','x'.repeat(200));
  assert.deepEqual(core.executePages(input,[a,oversized]),error('OUTPUT_TOO_LARGE'));
  const small=load((_,r,v)=>v.list.maxItems=1);
  assert.deepEqual(small.executePages(input,[a,oversized]),error('VIEW_MISMATCH'));
  const cap=load((_,r)=>r.pagination.maxPages=1);
  assert.deepEqual(cap.execute(input,oversized.replace('false','true')),error('VIEW_MISMATCH'));
});

// Follow-up to the burst test. Exercise the actual one-minute clock without external traffic.
import {req,load,cases,check,get,wait,sha} from './common.mjs';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const {Client,StreamableHTTPClientTransport}=req('@modelcontextprotocol/client');
const {createFacetHttpHandler}=await load('server');
const endpoint=new URL('https://local.example.test/mcp');
const set=cases.filter(c=>!c.round);
const report={start:new Date(),version:'1.5.0',calls:[],upstream:0};
let current;
const handler=createFacetHttpHandler(set.map(c=>c.core),async url=>{
  assert.equal(String(url),current.core.buildRequest(current.input).url);
  report.upstream++;
  if(report.upstream===7)return {status:503,text:async()=>{throw Error('unexpected read')}};
  return {status:200,text:async()=>get('examples/catalog/fixtures/'+current.name+'.json')};
},{endpoint:endpoint.href,authorize:()=>true});
const clients=[];
try{
 for(let i=0;i<2;i++){
  const c=new Client({name:'study-'+i,version:'1'},{versionNegotiation:{mode:{pin:'2026-07-28'}}});clients.push(c);
  await c.connect(new StreamableHTTPClientTransport(endpoint,{fetch(url,init){
    const r=new Request(url,init);r.headers.set('host',endpoint.host);return handler.fetch(r);
  }}));
 }
 const start=performance.now();
 for(let i=1;i<=82;i++){
  if(i===63)await wait(61000);
  const ix=i%2;
  current=set[(i-1)%20];
  const name=current.name,t=performance.now(),before=report.upstream;
  const r=await clients[ix].callTool({name,arguments:JSON.parse(current.input)});
  const status=r.isError?JSON.parse(r.content[0].text).error:'OK';
  report.calls.push({i,name,client:ix,elapsedMs:t-start,durationMs:performance.now()-t,status});
  assert.equal(status,i===7?'UPSTREAM_ERROR':i===61||i===62?'BUSY':'OK');
  assert.equal(report.upstream-before,status==='BUSY'?0:1);
  if(!r.isError){
   check(current.tool,r);
   assert.equal(sha(r.content[0].text),sha(current.core.execute(current.input,get('examples/catalog/fixtures/'+name+'.json')).content[0].text));
  }
  if(i===62)console.log('Both clients reached the shared limit. Waiting 61 seconds.');
 }
 report.end=new Date();
 assert.equal(report.upstream,80);
 writeFileSync('window.json',JSON.stringify(report,null,2)+'\n');
 console.log('Window recovery passed');
}finally{for(const c of clients)await c.close();await handler.close()}

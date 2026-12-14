// Local only. No socket or network requests. Every scenario gets a fresh handler.
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {req,load,cases,check,get,wait,sha} from './common.mjs';
const {Client,StreamableHTTPClientTransport}=req('@modelcontextprotocol/client');
const {createFacetHttpHandler}=await load('server');
const endpoint=new URL('https://local.example.test/mcp');
const {core,input,name,tool}=cases.find(x=>x.name==='github_repo');
const fixture=get('examples/catalog/fixtures/github_repo.json');
const expected=core.execute(input,fixture).content[0].text;
const report={start:new Date(),version:'1.5.0',fixtureSHA256:sha(fixture),runs:[]};
async function run(kind,width){
 const r={kind,width,peak:0,upstream:0,calls:[]};
 const clients=[];
 let active=0;
 const hold=Promise.withResolvers(),entered=Promise.withResolvers();
 const handler=createFacetHttpHandler([core],async()=>{
   r.upstream++; active++;r.peak=Math.max(r.peak,active);
   if(kind==='partition' && r.upstream===1){entered.resolve();await hold.promise}
   if(kind==='burst')await wait(20);
   active--;
   return {status:200,text:async()=>fixture};
 },{
   endpoint:endpoint.href, authorize:h=>['a','b'].includes(h.get('x-caller')),
   ...(kind==='partition'?{partition:h=>h.get('x-caller'),limitsJSON:'{"callerMaxConcurrent":1}'}:{})
 });
 async function client(id){
   const c=new Client({name:'study',version:'1'},{versionNegotiation:{mode:{pin:'2026-07-28'}}});
   clients.push(c);
   await c.connect(new StreamableHTTPClientTransport(endpoint,{fetch(url,init){
      const request=new Request(url,init);
      request.headers.set('host',endpoint.host);
      request.headers.set('x-caller',id);
      return handler.fetch(request);
   }}));
   return async phase=>{
     const row={id,phase};r.calls.push(row);
     const start=performance.now();
     const result=await c.callTool({name,arguments:JSON.parse(input)});
     row.ms=performance.now()-start;
     if(result.isError){
        assert.equal(result.content[0].text,'{"error":"BUSY"}');row.status='BUSY';
     }else{
        check(tool,result);assert.equal(result.content[0].text,expected);row.status='OK';
     }
     return row.status;
   };
 }
 try{
   const a=await client('a');
   if(kind==='burst'){
     for(let i=0;i<48/width;i++){
       const batch=await Promise.all(Array.from({length:width},()=>a(i)));
       assert.equal(batch.filter(x=>x==='OK').length,Math.min(width,4));
     }
     assert.equal(await a('recovery'),'OK');
     assert.equal(r.peak,Math.min(width,4));
   }else if(kind==='rate'){
     for(let i=1;i<=61;i++)assert.equal(await a(i),i===61?'BUSY':'OK');
   }else{
     const b=await client('b');
     const first=a('held');await entered.promise;
     assert.equal(await a('rejected'),'BUSY');
     assert.equal(await b('independent'),'OK');
     hold.resolve();assert.equal(await first,'OK');
     assert.equal(await a('recovery'),'OK');
   }
   assert.equal(r.upstream,r.calls.filter(x=>x.status==='OK').length);
   console.log(kind,width,r.upstream,'accepted of',r.calls.length,'peak',r.peak);
   report.runs.push(r);
 }finally{hold.resolve();for(const c of clients)await c.close();await handler.close()}
}
for(const width of [1,4,8,16])await run('burst',width);
await run('rate',1);await run('partition',2);
report.end=new Date();
writeFileSync('admission.json',JSON.stringify(report,null,2)+'\n');

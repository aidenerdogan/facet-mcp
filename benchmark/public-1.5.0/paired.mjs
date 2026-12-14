import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {writeFileSync} from 'node:fs';
import {cpus,loadavg} from 'node:os';
import {cases,bundle,sha,py,get,check,pinnedFetchTransport,executeHTTP,parseJSON,V1_MAX_DEPTH,wait} from './common.mjs';
const tokenizer=createRequire(resolve(process.env.TOKENIZER_ROOT||'.','package.json'))('js-tiktoken').getEncoding('o200k_base');
const tokens=s=>tokenizer.encode(s,[],[]).length;
const live=process.argv.includes('--live');
const report={version:'1.5.0',start:new Date(),node:process.version,platform:process.platform,arch:process.arch,cpu:cpus()[0].model,load:loadavg(),live,bundleSHA256:sha(bundle),cases:[]};
const output=live?'paired.json':'fixtures.json';
const transport=pinnedFetchTransport(),limited=new Set();
for(const c of cases.filter(c=>live||!c.round)){
 const {core,name,round,input,tool,manual,policy,host}=c;
 let body,stage='capture';
 const row={name,round,input:JSON.parse(input),host};
 try {
   let result;
   if(live){
     if(limited.has(host))throw Error('rate-limit');
     const start=performance.now();
     result=await executeHTTP(core,input,async (url,opts)=>{
       const res=await transport(url,opts);
       row.status=res.status;
       if(res.status===429)limited.add(host);
       return {status:res.status,cancel:res.cancel,get bodyBytes(){return res.bodyBytes},async text(){body=await res.text();return body}};
     });
     row.captureMs=performance.now()-start;
   }else{
     body=get('examples/catalog/fixtures/'+name+'.json');
     result=core.execute(input,body);
   }
   if(result.isError){row.error=JSON.parse(result.content[0].text).error;throw Error()}
   stage='field-and-byte-check';
   const projected=result.content[0].text;
   row.records=check(tool,result);
   const compact=JSON.stringify(JSON.parse(body));
   row.bodySHA256=sha(body);row.compactSHA256=sha(compact);row.outputSHA256=sha(projected);
   row.compactBytes=Buffer.byteLength(compact);row.viewBytes=Buffer.byteLength(projected);
   row.decodedBytes=Buffer.byteLength(body);
   row.compactTokens=tokens(compact);row.viewTokens=tokens(projected);
   const fns={
     native:()=>JSON.stringify(manual(JSON.parse(body))),
     strict:()=>JSON.stringify(manual(parseJSON(body,V1_MAX_DEPTH))),
     node:()=>{const r=core.execute(input,body);if(r.isError)throw Error();return r.content[0].text}
   };
   const samples={native:[],strict:[],node:[]},names=Object.keys(fns);
   for(let i=-8;i<45;i++)for(let j=0;j<3;j++){
     const arm=names[(i+9+j)%3]; stage='parity-'+arm;
     const start=performance.now(),got=fns[arm](),elapsed=(performance.now()-start)*1000;
     if(got!==projected)throw Error();
     if(i>=0)samples[arm].push(elapsed);
   }
   stage='python';
   const child=spawnSync(py,['-IB',resolve('pyarm.py')],{input:JSON.stringify({policy,input,body}),encoding:'utf8',timeout:30000,env:{PATH:process.env.PATH}});
   if(child.status!==0)throw Error();
   const other=JSON.parse(child.stdout);
   stage='parity-python';
   if(other.error||other.sha!==row.outputSHA256)throw Error();
   report.python=other.python;
   row.us={...samples,python:other.samples};
   row.ok=true;
 }catch{row.ok=false;row.stage=stage}
 report.cases.push(row);
 report.end=new Date();
 writeFileSync(output,JSON.stringify(report,null,2)+'\n');
 console.log(name,round,row.ok?'OK':row.stage,row.status??'-',row.error??'-');
 if(live)await wait(1000);
}

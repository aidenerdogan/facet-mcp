import {writeFileSync,readFileSync,rmSync,mkdtempSync} from 'node:fs';
import {tmpdir,cpus} from 'node:os';
import {join,dirname} from 'node:path';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {req,root,py,bundle,sha,defs,inputs,check,wait,cases} from './common.mjs';
const {Client}=req('@modelcontextprotocol/client');
const {StdioClientTransport}=req('@modelcontextprotocol/client/stdio');
const dir=mkdtempSync(join(tmpdir(),'facetsieve-bundle-')),path=join(dir,'catalog.json');
const live=process.argv.includes('--live'),output=live?'stdio.json':'startup.json';
const report={start:new Date(),version:'1.5.0',live,node:process.version,cpu:cpus()[0].model,bundleSHA256:sha(bundle),sessions:[],calls:[]};
const sessions={};
const save=()=>writeFileSync(output,JSON.stringify(report,null,2)+'\n');
try{
 writeFileSync(path,bundle,{mode:0o600});
 const limited=new Set(live?JSON.parse(readFileSync('paired.json')).cases.filter(r=>r.status===429).map(r=>r.host):[]);
 for(const runtime of ['node','python']){
  const client=new Client({name:'facetsieve-study',version:'1.0.0'},{versionNegotiation:{mode:{pin:'2026-07-28'}}});
  const launch=runtime==='node'?{command:process.execPath,args:[join(root,'dist/main.js')]}:{command:join(dirname(py),'facetsieve-python'),args:[]};
  launch.args.push('serve',path,'--policy-sha256',sha(bundle));
  const tr=new StdioClientTransport({...launch,stderr:'pipe',env:{}});
  const run={runtime}; report.sessions.push(run);
  tr.stderr.on('data',()=>{run.diagnostics=true});
  const start=performance.now();
  await client.connect(tr);
  sessions[runtime]=client;
  run.connectedMs=performance.now()-start;
  run.protocol=client.getNegotiatedProtocolVersion();
  run.version=client.getServerVersion().version;
  assert.equal(run.version,'1.5.0');
  const listed=await client.listTools();
  run.readyMs=performance.now()-start; run.tools=listed.tools.length;
  assert.deepEqual(listed.tools.map(t=>t.name).sort(),defs.map(t=>t.name).sort());
  console.log(runtime,run.version,run.tools,'tools',run.readyMs.toFixed(1),'ms to discovery');
 }
 if(live)for(const [i,tool] of defs.entries()){
  const name=tool.name, host=cases[i].host;
  for(const runtime of i%2?['python','node']:['node','python']){
   const entry={runtime,name};
   report.calls.push(entry);
   if(limited.has(host)){entry.error='PREVIOUS_RATE_LIMIT';save();continue}
   const t=performance.now();
   try{
    const result=await sessions[runtime].callTool({name,arguments:inputs[name]});
    entry.ms=performance.now()-t;
    if(result.isError){
      const code=JSON.parse(result.content[0].text).error;
      entry.error=['UPSTREAM_ERROR','BUSY','VIEW_MISMATCH','OUTPUT_TOO_LARGE','INVALID_RESPONSE','INVALID_INPUT'].includes(code)?code:'UNEXPECTED';
    }else{
      entry.rows=check(tool,result);
      entry.outputSHA256=sha(result.content[0].text);
      entry.bytes=Buffer.byteLength(result.content[0].text);
      entry.ok=true;
    }
   }catch{entry.ms??=performance.now()-t;entry.error='CALL_OR_CHECK_FAILED'}
   console.log(runtime,name,entry.ok?'OK':entry.error);
   save();
   await wait(1000);
  }
 }
 report.end=new Date();
 save();
} finally {
 for(const client of Object.values(sessions))await client.close();
 rmSync(path,{force:true});
 rmSync(dir,{recursive:true,force:true});
}

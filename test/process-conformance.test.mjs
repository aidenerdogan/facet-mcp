import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
const corpus=JSON.parse(readFileSync(new URL('../conformance/process-v0.1.json',import.meta.url),'utf8'));
const own=(o,k)=>Object.hasOwn(o,k);
function match(actual,rule,path) {
 switch(rule.match) {
  case 'exact':assert.deepEqual(actual,rule.value,path);break;
  case 'string':assert.equal(typeof actual,'string',path);assert.ok(actual.length>=rule.minLength,path);break;
  case 'boolean':assert.equal(typeof actual,'boolean',path);break;
  case 'integer':assert.ok(Number.isInteger(actual)&&actual>=rule.minimum,path);break;
  case 'enum':assert.ok(rule.values.includes(actual),path);break;
  case 'object':
   assert.ok(actual!==null&&typeof actual==='object'&&!Array.isArray(actual),path);
   for(const key of Object.keys(actual))assert.ok(own(rule.required,key)||own(rule.optional,key),`${path}: forbidden ${key}`);
   for(const [key,value] of Object.entries(rule.required)){assert.ok(own(actual,key),`${path}: missing ${key}`);match(actual[key],value,`${path}.${key}`);}
   for(const [key,value] of Object.entries(rule.optional))if(own(actual,key))match(actual[key],value,`${path}.${key}`);
   break;
  default:assert.fail(`${path}: unknown matcher ${rule.match}`);
 }
}
async function bounded(promise,ms,label) {
 let timer;
 try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(`${label}: timeout`)),ms);})]);}
 finally{clearTimeout(timer);}
}
function alive(pid) {
 if(!pid)return false;
 try{process.kill(pid,0);return true;}catch(error){if(error.code==='ESRCH')return false;throw error;}
}
async function waitGone(pid,ms) {
 const deadline=Date.now()+ms;
 while(alive(pid)) {
  if(Date.now()>=deadline)throw new Error('Child PID remains alive');
  await new Promise(resolve=>setTimeout(resolve,5));
 }
}
function candidate(fixture,child='process-corpus-server.mjs') {
 const dir=mkdtempSync(join(tmpdir(),'facetsieve-process-'));
 const config=join(dir,'fixture.json'),audit=join(dir,'audit.json');
 writeFileSync(config,JSON.stringify(fixture),{mode:0o600});
 const transport=new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL(`./fixtures/${child}`,import.meta.url)),config,audit],env:{},stderr:'pipe'});
 const errors=[],messages=[],unexpected=[],stderr=[];
 let pending,closed=false,pid,closePromise,closeSettled,closeError,closeCalls=0,auditReport;
 let resolveClosed;
 const closure=new Promise(resolve=>{resolveClosed=resolve;});
 transport.stderr.on('data',chunk=>stderr.push(chunk));
 transport.onerror=error=>{errors.push(error.message);pending?.reject(error);};
 transport.onclose=()=>{closed=true;resolveClosed();pending?.reject(new Error('Unexpected process exit'));};
 transport.onmessage=message=>{
  messages.push(message);
  if(!pending){unexpected.push(message);return;}
  const waiter=pending;pending=undefined;waiter.resolve(message);
 };
 function beginClose() {
  if(!closePromise) {
   pid??=transport.pid;
   closeCalls++;
   closePromise=Promise.resolve().then(()=>transport.close());
   // Retain settlement independently so rejection cannot skip actual exit checks.
   closeSettled=closePromise.catch(error=>{closeError=error;});
  }
  return closePromise;
 }
 async function finish(ms) {
  beginClose();
  await bounded(Promise.all([closeSettled,closure,waitGone(pid,ms)]),ms,'process shutdown');
  if(closeError)throw closeError;
 }
 return {
  dir,config,audit,errors,messages,unexpected,stderr,
  get pid(){return pid;},get closed(){return closed;},get closeCalls(){return closeCalls;},
  get closePromise(){return closePromise;},get auditReport(){return auditReport;},
  async start(){try{await bounded(transport.start(),5000,'process start');}finally{pid=transport.pid;}},
  async send(text,ms=5000) {
   const response=new Promise((resolve,reject)=>{pending={resolve,reject};});
   response.catch(()=>{}); // A send failure must not leave a rejected waiter unobserved.
   try {
    await bounded(transport.send(JSON.parse(text)),ms,'send');
    return await bounded(response,ms,'response');
   } finally {pending=undefined;}
  },
  finish,
  async cleanup() {
   const failures=[];
   try {await finish(6000);}catch(error) {
    failures.push(error);
    // Never use the SDK's cleared private child reference or launch a second close.
    if(alive(pid)) {
     failures.push(new Error('Forced termination required for captured child PID'));
     try{process.kill(pid,'SIGKILL');}catch(killError){if(killError.code!=='ESRCH')failures.push(killError);}
    }
    try{await bounded(Promise.all([closeSettled,closure,waitGone(pid,6000)]),6000,'forced cleanup');}
    catch(exitError){failures.push(exitError);throw new AggregateError(failures,`Cleanup incomplete; audit retained at ${dir}`);}
   }
   try{auditReport=JSON.parse(readFileSync(audit,'utf8'));}
   catch(error){failures.push(new Error('Final audit report missing or invalid after process exit',{cause:error}));}
   // Removal is allowed only after the original close settles and actual closure/PID exit.
   assert.equal(closed,true);assert.equal(alive(pid),false);
   rmSync(dir,{recursive:true,force:true});
   if(failures.length)throw new AggregateError(failures,'Process cleanup failed');
  }
 };
}
function checkMessages(messages,session,channel) {
 assert.equal(messages.length,session.steps.length,`${session.id}/${channel}: count`);
 let identity;
 for(const [index,message] of messages.entries()) {
  const step=session.steps[index],label=`${session.id}/${step.id}/${channel}`;
  match(message,step.response,label);
  for(const sentinel of session.forbiddenText)assert.ok(!JSON.stringify(message).includes(sentinel),`${label}: disclosure`);
  const info=message.result?._meta?.['io.modelcontextprotocol/serverInfo'];
  if(info!==undefined){if(identity!==undefined)assert.deepEqual(info,identity,`${label}: identity changed`);identity=structuredClone(info);}
 }
}
function checkRaw(report,session) {
 assert.equal(typeof report.stdoutBase64,'string');
 const bytes=Buffer.from(report.stdoutBase64,'base64');
 assert.equal(bytes.toString('base64'),report.stdoutBase64,'canonical audit base64');
 const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
 assert.ok(text.endsWith('\n'),`${session.id}: unterminated stdout`);
 const lines=text.slice(0,-1).split('\n');
 assert.equal(lines.length,session.steps.length,`${session.id}: raw line count`);
 assert.ok(lines.every(line=>line.trim().length>0),`${session.id}: blank stdout line`);
 for(const sentinel of session.forbiddenText)assert.ok(!text.includes(sentinel),`${session.id}: raw wire disclosure`);
 const messages=lines.map(line=>JSON.parse(line));
 checkMessages(messages,session,'raw');
 return messages;
}
assert.equal(new Set(corpus.sessions.map(s=>s.id)).size,corpus.sessions.length);
for(const session of corpus.sessions)test(`process conformance: ${session.id}`,{timeout:40000},async()=>{
 assert.equal(new Set(session.steps.map(s=>s.id)).size,session.steps.length);
 const child=candidate(session.fixture);
 try {
  await child.start();
  for(const step of session.steps) {
   const reply=await child.send(step.requestText,session.lifecycle.stepTimeoutMs);
   match(reply,step.response,`${session.id}/${step.id}/decoded`);
  }
  assert.equal(child.closed,false,`${session.id}: exited before EOF`);
  await child.finish(session.lifecycle.shutdownWithinMs);
  const report=JSON.parse(readFileSync(child.audit,'utf8'));
  const {stdoutBase64,...lifecycle}=report;
  assert.deepEqual(lifecycle,{code:session.lifecycle.eofExitCode,eof:true,signal:null,upstreamCalls:session.lifecycle.upstreamCalls},session.id);
  checkRaw(report,session);
  checkMessages(child.messages,session,'decoded');
  assert.equal(Buffer.concat(child.stderr).toString('utf8'),session.lifecycle.stderr,session.id);
  assert.deepEqual(child.errors,[],session.id);
  assert.equal(child.unexpected.length,session.lifecycle.unexpectedMessages,session.id);
 } finally {await child.cleanup();}
});

// Guard the oracle itself against accidental widening of result channels.
test('process response matcher rejects envelope and content mutations',()=>{
 const step=corpus.sessions.flatMap(s=>s.steps).find(s=>s.response.required.result?.required.isError?.value===false);
 const rule=step.response;
 const base={jsonrpc:'2.0',id:JSON.parse(step.requestText).id,result:{resultType:'complete',isError:false,content:[{type:'text',text:'{"value":"visible"}'}]}};
 match(base,rule,'oracle');
 const identified=structuredClone(base);
 identified.result._meta={'io.modelcontextprotocol/serverInfo':{name:'another-implementation',version:'9'}};
 match(identified,rule,'oracle');
 for(const mutate of [
  x=>x.id=7,x=>x.error={code:-32602,message:'extra'},x=>x.result.resultType='input_required',
  x=>x.result.structuredContent={},x=>x.result.content.push({type:'text',text:'extra'}),
  x=>x.result.content[0]._meta={},x=>x.result._meta={other:'extra'},
  x=>x.result._meta={'io.modelcontextprotocol/serverInfo':{name:'x',version:'1',secret:'extra'}},
 ]){const changed=structuredClone(base);mutate(changed);assert.throws(()=>match(changed,rule,'oracle'),assert.AssertionError);}
});

for(const location of ['error','serverInfo'])test(`raw audit rejects SDK-stripped ${location} fields`,{timeout:15000},async()=>{
 const step=corpus.sessions.flatMap(s=>s.steps).find(s=>location==='error'
  ?s.response.required.error?.required.code?.value===-32602
  :s.response.required.result?.required.isError?.value===false);
 const id=JSON.parse(step.requestText).id;
 const clean=location==='error'?{jsonrpc:'2.0',id,error:{code:-32602,message:'Invalid params'}}:
  {jsonrpc:'2.0',id,result:{resultType:'complete',isError:false,content:[{type:'text',text:'{"value":"visible"}'}],_meta:{'io.modelcontextprotocol/serverInfo':{name:'test-child',version:'1'}}}};
 const dirty=structuredClone(clean);
 const target=location==='error'?dirty.error:dirty.result._meta['io.modelcontextprotocol/serverInfo'];
 target.secret='RAW_SECRET_SENTINEL';
 const session={id:`audit-${location}`,steps:[step],forbiddenText:['RAW_SECRET_SENTINEL']};
 const child=candidate({responseText:JSON.stringify(dirty),exitDelayMs:0},'process-harness-child.mjs');
 try {
  await child.start();
  const decoded=await child.send(step.requestText);
  assert.deepEqual(decoded,clean,'official stdio decoding stripped the extra secret field');
  checkMessages([decoded],session,'decoded');
  await child.finish(1500);
  const report=JSON.parse(readFileSync(child.audit,'utf8'));
  assert.equal(Buffer.from(report.stdoutBase64,'base64').toString('utf8'),JSON.stringify(dirty)+'\n');
  assert.throws(()=>checkRaw(report,{...session,forbiddenText:[]}),/forbidden secret/);
  assert.throws(()=>checkRaw(report,session),/raw wire disclosure/);
  assert.deepEqual(child.errors,[]);
 } finally {await child.cleanup();}
});

test('cleanup retains the first close promise and waits for delayed EOF exit',{timeout:15000},async()=>{
 const child=candidate({responseText:'{"jsonrpc":"2.0","id":"ready","result":{}}',exitDelayMs:350},'process-harness-child.mjs');
 let cleaned=false,pid;
 try {
  await child.start();pid=child.pid;
  await child.send('{"jsonrpc":"2.0","id":"ready","method":"test"}');
  await assert.rejects(child.finish(20),/timeout|remains alive/);
  const original=child.closePromise;
  assert.equal(child.closeCalls,1);assert.equal(alive(pid),true);
  assert.equal(existsSync(child.config),true);assert.equal(existsSync(child.audit),false);
  const cleanup=child.cleanup();
  await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(alive(pid),true);assert.equal(existsSync(child.config),true);
  await cleanup;cleaned=true;
  const report=child.auditReport;
  assert.equal(child.closePromise,original);assert.equal(child.closeCalls,1);
  assert.equal(child.closed,true);assert.equal(alive(pid),false);assert.equal(existsSync(child.dir),false);
  assert.equal(report.filesPresentAtExit,true);assert.equal(report.eof,true);assert.equal(report.code,0);assert.equal(report.signal,null);
 } finally {if(!cleaned)await child.cleanup();}
});

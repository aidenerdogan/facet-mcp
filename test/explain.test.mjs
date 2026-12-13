import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {loadManifest,loadTools} from '../dist/index.js';
import {detailOf,reasonOf} from '../dist/diagnostic.js';

const cli = fileURLToPath(new URL('../dist/main.js',import.meta.url));
const github = JSON.parse(readFileSync(new URL('../examples/github.json',import.meta.url),'utf8'));
const single = github.tools[0];
const base = {facetVersion:'1.0',...single};
const advanced = {facetVersion:'1.1',tools:[{...single,view:{...single.view,fields:{
  a:{pointer:'/a',type:'object',fields:{b:{pointer:'/b',type:'strng'}}}
}}}]};

function run(...args) {
  const child = spawnSync(process.execPath,[cli,...args],{env:{},input:'',encoding:'utf8',timeout:6000});
  assert.ifError(child.error);
  return [child.status,child.stdout,child.stderr];
}
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(),'facetsieve-explain-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
const write = (dir,name,value) => {
  const path = join(dir,name);
  writeFileSync(path,typeof value === 'string' ? value : JSON.stringify(value));
  return path;
};
const withChange = change => {
  const copy = structuredClone(base);
  change(copy);
  return JSON.stringify(copy);
};
const reason = (text,env) => {
  try { loadTools(text,env); } catch (cause) { return detailOf(cause); }
  assert.fail('policy was accepted');
};

test('rejections name the location and the rule, never a value', () => {
  const cases = [
    [withChange(p => { delete p.view; }), 'missing view'],
    [withChange(p => { p.extra = 'PRIVATE_SENTINEL'; }), 'unexpected extra'],
    [withChange(p => { p.request.url = 'http://api.example.org/x'; }), 'request: url must be an absolute https URL'],
    [withChange(p => { p.request.url = 'https://127.0.0.1/x'; }), 'request: host must be a lowercase DNS name'],
    [withChange(p => { p.request.method = 'POST'; }), 'request: method must be GET'],
    [withChange(p => { p.view.maxBytes = 3; }), 'view: maxBytes must be an integer of at least 256'],
    [withChange(p => { p.view.fields.title.type = 'float'; }), 'view.fields.title: type must be string, integer or boolean'],
    [withChange(p => { p.view.fields['bad alias'] = '/x'; }), 'view.fields.?: field alias must be an identifier'],
    [withChange(p => { p.request.bearerTokenEnv = 'MISSING_TOKEN'; }), 'request: bearerTokenEnv names an environment variable that is not set'],
    [JSON.stringify(advanced), 'tools[0].view.fields.a.fields.b: type must be string, integer or boolean'],
    ['{"facetVersion":"1.0",', 'invalid JSON near offset'],
    ['{"a":1,"a":2}', 'invalid JSON near offset'],
    [JSON.stringify({facetVersion:'9'}), 'facetVersion must be 0.1, 1.0 or 1.1'],
  ];
  for (const [text,expected] of cases) {
    const detail = reason(text,{});
    assert.ok(detail?.includes(expected),`${expected} not in ${detail}`);
    assert.ok(!detail.includes('SENTINEL'));
  }
});

test('the error message and code stay the fixed INVALID_MANIFEST', () => {
  assert.throws(() => loadManifest('{"facetVersion":"1.0"}'),error => {
    assert.equal(error.message,'INVALID_MANIFEST');
    assert.equal(Object.keys(error).includes('detail'),false);
    assert.equal(JSON.stringify(error),'{}');
    return true;
  });
});

test('CLI prints the fixed code alone by default and the reason only with --explain',t => {
  const dir = scratch(t);
  const bad = write(dir,'bad.json',withChange(p => { p.view.maxBytes = 3; }));
  const failure = [1,'','STARTUP_ERROR\n'];
  assert.deepEqual(run('validate',bad),failure);
  assert.deepEqual(run('validate',bad,'--offline'),failure);
  assert.deepEqual(run('validate',bad,'--explain'),
    [1,'','STARTUP_ERROR\nreason: view: maxBytes must be an integer of at least 256\n']);
  assert.deepEqual(run('validate',bad,'--offline','--explain')[2].split('\n')[0],'STARTUP_ERROR');
  assert.deepEqual(run('inspect',bad,'--explain')[2],
    'STARTUP_ERROR\nreason: view: maxBytes must be an integer of at least 256\n');
  assert.deepEqual(run('serve',bad,'--explain')[2],
    'STARTUP_ERROR\nreason: view: maxBytes must be an integer of at least 256\n');
});

test('doctor adds a detail field only when explaining',t => {
  const dir = scratch(t);
  const bad = write(dir,'bad.json',withChange(p => { delete p.view; }));
  assert.deepEqual(JSON.parse(run('doctor',bad)[1]),{ready:false,code:'INVALID_MANIFEST'});
  assert.deepEqual(JSON.parse(run('doctor',bad,'--explain')[1]),
    {ready:false,code:'INVALID_MANIFEST',detail:'missing view'});
  const gone = join(dir,'gone.json');
  assert.deepEqual(JSON.parse(run('doctor',gone,'--explain')[1]),
    {ready:false,code:'POLICY_UNAVAILABLE',detail:'cannot read a file (ENOENT)'});
});

test('a policy directory names the offending file and unreadable paths name the errno',t => {
  const dir = scratch(t);
  const policies = join(dir,'policies');
  mkdirSync(policies);
  write(policies,'good.json',base);
  write(policies,'weird name.json',withChange(p => { p.name = 'other'; delete p.view; }));
  assert.deepEqual(run('validate',policies,'--offline','--explain')[2],
    'STARTUP_ERROR\nreason: ?: missing view\n');
  assert.deepEqual(run('validate',join(dir,'nope.json'),'--explain')[2],
    'STARTUP_ERROR\nreason: cannot read a file (ENOENT)\n');
});

test('--explain never changes proxy arguments, which belong to the child',t => {
  const dir = scratch(t);
  const policy = write(dir,'proxy.json',{proxyVersion:'1.0',tools:[]});
  const result = run('proxy',policy,'--','node','--explain');
  assert.deepEqual(result,[1,'','STARTUP_ERROR\n']);
});

test('OpenAPI import explains an unsupported shape',t => {
  const dir = scratch(t);
  const spec = write(dir,'spec.json',{openapi:'3.0.3',info:{title:'t',version:'1'},servers:[{url:'https://api.example.org'}],paths:{}});
  const selection = write(dir,'sel.json',{path:'/x',method:'GET',name:'x',description:'d',fields:{a:'/a'},maxBytes:512});
  const out = join(dir,'out.json');
  assert.deepEqual(run('import-openapi',spec,selection,out),[1,'','STARTUP_ERROR\n']);
  assert.deepEqual(run('import-openapi',spec,selection,out,'--explain')[2].split('\n')[0],'STARTUP_ERROR');
});

test('only errors this tool marked can explain themselves, and file names are sanitized',t => {
  assert.equal(reasonOf({detail:'FOREIGN_SENTINEL'}),undefined);
  assert.equal(reasonOf(Object.assign(new Error('x'),{detail:'FOREIGN_SENTINEL'})),undefined);
  assert.equal(reasonOf(Object.assign(new Error('x'),{code:'EACCES'})),'cannot read a file (EACCES)');
  assert.equal(reasonOf(Object.assign(new Error('x'),{code:'EACCES SENTINEL'})),undefined);
  const dir = scratch(t);
  const policies = join(dir,'policies');
  mkdirSync(policies);
  write(policies,'a.json',base);
  write(policies,process.platform === 'win32' ? 'unsafe name.json' : 'evil\u001b[31mRED name.json',{proxyVersion:'1.0',tools:[]});
  const [status,,stderr] = run('validate',policies,'--offline','--explain');
  assert.equal(status,1);
  assert.ok(!stderr.includes('\u001b'));
  assert.ok(stderr.includes('reason:'));
});

import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {diffPolicies,inspectPolicy,diagnosePolicy} from '../dist/review.js';

const root = fileURLToPath(new URL('../',import.meta.url));
const base = JSON.parse(readFileSync(join(root,'examples/github.json')));
const [issue,pulls] = base.tools;
const asText = JSON.stringify;
function change(edit) {
  const updated = structuredClone(base);
  edit(...updated.tools);
  return diffPolicies(asText(base),asText(updated));
}
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(),'facet-review-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
function cli(args,input) {
  const result = spawnSync(process.execPath,[
    '--import',new URL('./fixtures/forbid-fetch.mjs', import.meta.url).href,join(root,'dist/main.js'),...args
  ],{input,encoding:'utf8',timeout:8000,env:{}});
  assert.ifError(result.error);
  assert.equal(result.signal,null);
  assert.doesNotMatch(result.stderr+result.stdout,/SENTINEL/);
  return result;
}

test('policy diff handles ordering, defaults and budget direction',()=>{
  assert.deepEqual(change(t=>{
    t.view.fields.state.enum.reverse();
    t.view.fields.state.nullable=false;
    t.view.fields=Object.fromEntries(Object.entries(t.view.fields).reverse());
  }),{reviewRequired:false,changes:[]});
  assert.deepEqual(change((t,p)=>{
    p.view.maxBytes=256;
    p.view.list.maxItems=1;
  }),{reviewRequired:false,changes:[
    {tool:'open_pulls',code:'MAX_BYTES_LOWERED',review:false,before:4096,after:256},
    {tool:'open_pulls',code:'MAX_ITEMS_LOWERED',review:false,before:10,after:1}
  ]});
  const both = change((t,p)=>{t.view.maxBytes++;p.view.list.maxItems++});
  assert.equal(both.reviewRequired,true);
  assert.deepEqual(both.changes.map(x=>x.code),['MAX_BYTES_RAISED','MAX_ITEMS_RAISED']);
});
test('policy changes requiring review include indirect disclosure changes',()=>{
  for (const [code,edit] of [
    ['TOOL_ADDED',t=>{t.name='renamed'}],
    ['FIELD_ADDED',t=>{t.view.fields.email='/user/email'}],
    ['FIELD_REMOVED',t=>{delete t.view.fields.title}],
    ['FIELD_SOURCE_CHANGED',t=>{t.view.fields.author='/user/email'}],
    ['FIELD_CONSTRAINT_CHANGED',t=>{t.view.fields.title='/title'}],
    ['FIELD_CONSTRAINT_CHANGED',t=>{t.view.fields.state.enum.push('SENTINEL')}],
    ['FIELD_CONSTRAINT_CHANGED',t=>{t.view.fields.state.nullable=true}],
    ['LIST_SOURCE_CHANGED',(_t,p)=>{p.view.list.pointer='/items'}],
    ['ENDPOINT_CHANGED',t=>{t.request.url+='?token=SENTINEL'}],
    ['INPUT_CHANGED',(_t,p)=>{p.inputSchema.required=[]}],
    ['QUERY_CHANGED',(_t,p)=>{p.request.query.page='{count}';p.request.query.q='{page}'}],
    ['DESCRIPTION_CHANGED',t=>{t.description='SENTINEL'}],
    ['CREDENTIAL_CHANGED',t=>{t.request.bearerTokenEnv='SENTINEL'}]
  ]) {
    const {changes,reviewRequired}=change(edit);
    assert.equal(reviewRequired,true,code);
    assert.ok(changes.some(c=>c.code===code),code);
    assert.doesNotMatch(asText(changes),/SENTINEL/);
  }
});
test('proxy and HTTP policies use their respective runtime validators without side effects',()=>{
  const {request,...entry}=issue;
  const proxy={proxyVersion:'1.0',tools:[entry]};
  assert.equal(inspectPolicy(asText(proxy)).kind,'proxy');
  const diff=diffPolicies(asText(proxy),asText({...proxy,protocolVersion:'2026-07-28'}));
  assert.equal(diff.changes[0].code,'UPSTREAM_PROTOCOL_CHANGED');
  assert.equal(diffPolicies(asText(base),asText(proxy)).reviewRequired,true);
  for(const bad of ['{','{"facetVersion":"1.0","facetVersion":"1.0"}',
    asText({...proxy,command:'SENTINEL'}),asText({...proxy,tools:[issue]}),asText({...base,tools:[issue,issue]})]) {
    assert.throws(()=>diffPolicies(asText(base),bad),/^Error: INVALID_MANIFEST$/);
    assert.deepEqual(diagnosePolicy(bad),{ready:false,code:'INVALID_MANIFEST'});
  }
});
test('offline review of credential references does not require real tokens',t=>{
  const file=join(temp(t),'policy.json');
  const doc=structuredClone(base);
  doc.tools[0].request.bearerTokenEnv='SENTINEL';
  doc.tools[0].request.url+='?private=SENTINEL';
  const text=asText(doc);
  writeFileSync(file,text);
  assert.equal(diagnosePolicy(text,{SENTINEL:'abc'}).ready,true);
  assert.equal(diagnosePolicy(text,{SENTINEL:'bad token'}).code,'CREDENTIAL_UNAVAILABLE');
  assert.equal(cli(['validate',file]).status,1);
  assert.equal(cli(['validate',file,'--offline']).status,0);
  assert.equal(JSON.parse(cli(['inspect',file]).stdout).tools[0].authentication,'bearer');
  const doctor=cli(['doctor',file]);
  assert.equal(doctor.status,1);
  assert.equal(JSON.parse(doctor.stdout).code,'CREDENTIAL_UNAVAILABLE');
});
test('directory loading validates members first and fails atomically',t=>{
  const dir=temp(t);
  const file=join(dir,'a.json');
  writeFileSync(file,asText({facetVersion:'1.0',...issue}));
  writeFileSync(join(dir,'b.json'),asText({facetVersion:'1.0',tools:[pulls]}));
  assert.deepEqual(JSON.parse(cli(['validate',dir]).stdout),{tools:['issue_summary','open_pulls']});
  assert.equal(cli(['diff',join(root,'examples/github.json'),dir,'--fail-on-risk']).status,0);
  writeFileSync(file,asText({facetVersion:'1.0',...issue,view:{...issue.view,maxBytes:2048}}));
  const result=cli(['diff',join(root,'examples/github.json'),dir,'--fail-on-risk']);
  assert.equal(result.status,3);
  assert.equal(JSON.parse(result.stdout).reviewRequired,true);
  writeFileSync(file,asText({facetVersion:'1.0',...pulls}));
  assert.equal(cli(['validate',dir]).status,1);
  writeFileSync(file,'{"x":1,"x":2}');
  assert.equal(cli(['inspect',dir]).status,1);
});
test('interactive init validates the selection and creates files exclusively',t=>{
  const file=join(temp(t),'custom.json');
  const answers=['project','Read one record','https://public.example.org/p/{id}','integer','{"name":"/name"}','512',''].join('\n');
  const args=['init',file,'--interactive'];
  assert.equal(cli(args,answers).status,0);
  const text=readFileSync(file,'utf8');
  assert.equal(diagnosePolicy(text).ready,true);
  assert.equal(cli(args,answers.replace('512','1024')).status,1);
  assert.equal(readFileSync(file,'utf8'),text);
});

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
  const dir = mkdtempSync(join(tmpdir(),'facetsieve-review-'));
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

function advanced() {
  return {
    facetVersion:'1.1', name:'orders', description:'SENTINEL',
    inputSchema:{type:'object', properties:{}, required:[], additionalProperties:false},
    request:{method:'GET', url:'https://example.org/SENTINEL', apiKeyEnv:'KEY_SENTINEL',
      pagination:{pageKey:'page_SENTINEL', hasMore:'/more_SENTINEL', maxPages:3}},
    view:{maxBytes:1024, structured:true, list:{pointer:'/rows', maxItems:20},
      fields:{order:{pointer:'/order', type:'object', nullable:true, maxBytes:512,
        fields:{lines:{pointer:'/lines', type:'list', maxItems:4,
          fields:{
            amount:{pointer:'/price', type:'decimal', maxBytes:30, optional:true},
            sku:{pointer:'/sku', type:'string', enum:['a','SENTINEL']}
          }}}}}}
  };
}

test('offline review describes nested and structured output without private bindings or enum values', t => {
  const text = asText(advanced());
  const check = diagnosePolicy(text, {KEY_SENTINEL:'secret.SENTINEL'});
  assert.equal(check.authenticatedTools,1);
  assert.equal(check.ready,true);
  for (const env of [{},{KEY_SENTINEL:'bad token'}]) {
    assert.equal(diagnosePolicy(text,env).code,'CREDENTIAL_UNAVAILABLE');
  }
  assert.doesNotMatch(asText(check),/SENTINEL/);
  const file = join(temp(t),'orders.json');
  writeFileSync(file,text);
  assert.equal(cli(['validate',file,'--offline']).status,0);
  assert.equal(cli(['validate',file]).status,1);
  assert.equal(cli(['doctor',file]).status,1);
  const report = JSON.parse(cli(['inspect',file]).stdout);
  assert.equal(report.version,'1.1');
  const [summary] = report.tools;
  assert.equal(summary.authentication,'apiKey');
  assert.deepEqual(summary.pagination,{maxPages:3});
  assert.equal(summary.structured,true);
  const [order] = summary.fields;
  assert.equal(order.nullable,true);
  assert.equal(order.maxBytes,512);
  const [lines] = order.fields;
  assert.equal(lines.type,'list');
  assert.equal(lines.maxItems,4);
  assert.deepEqual(lines.fields,[
    {alias:'amount', pointer:'/price', type:'decimal', nullable:false, optional:true, maxBytes:30},
    {alias:'sku', pointer:'/sku', type:'string', nullable:false, optional:false, choices:2, textPolicy:'enum'}
  ]);
});

test('review gate checks pagination, auth, structured copies and each nested alias', () => {
  const start = asText(advanced());
  function compare(edit) {
    const doc = advanced();
    const lines = doc.view.fields.order.fields.lines;
    edit(doc,lines,lines.fields);
    const report = diffPolicies(start,asText(doc));
    assert.doesNotMatch(asText(report),/SENTINEL/);
    return report;
  }
  assert.deepEqual(compare((doc,lines,fields) => {
    fields.sku.enum.reverse();
    lines.optional = false;
    fields.amount.nullable = false;
  }), {reviewRequired:false, changes:[]});
  for (const [code,edit,field] of [
    ['CREDENTIAL_CHANGED',d => { d.request.apiKeyEnv = 'OTHER_SENTINEL'; }],
    ['CREDENTIAL_CHANGED',d => { d.request.bearerTokenEnv = d.request.apiKeyEnv; delete d.request.apiKeyEnv; }],
    ['PAGINATION_CHANGED',d => { delete d.request.pagination; }],
    ['PAGINATION_CHANGED',d => { d.request.pagination.maxPages++; }],
    ['PAGINATION_CHANGED',d => { d.request.pagination.pageKey = 'KEY_SENTINEL'; }],
    ['PAGINATION_CHANGED',d => { d.request.pagination.hasMore = '/other_SENTINEL'; }],
    ['STRUCTURED_CHANGED',d => { delete d.view.structured; }],
    ['FIELD_ADDED',(d,l,f) => { f.newAlias = '/SENTINEL'; },'order.lines.newAlias'],
    ['FIELD_REMOVED',(d,l,f) => { delete f.sku; },'order.lines.sku'],
    ['FIELD_SOURCE_CHANGED',(d,l,f) => { f.amount.pointer = '/SENTINEL'; },'order.lines.amount'],
    ['FIELD_CONSTRAINT_CHANGED',(d,l,f) => { f.amount.optional = false; },'order.lines.amount'],
    ['FIELD_CONSTRAINT_CHANGED',(d,l,f) => { f.amount.type = 'string'; },'order.lines.amount'],
    ['FIELD_CONSTRAINT_CHANGED',(d,l,f) => { delete f.amount.maxBytes; },'order.lines.amount'],
    ['FIELD_CONSTRAINT_CHANGED',(d,l) => { l.maxItems++; },'order.lines'],
    ['FIELD_CONSTRAINT_CHANGED',(d,l,f) => { f.sku.enum[0] = 'OTHER_SENTINEL'; },'order.lines.sku']
  ]) {
    const change = {tool:'orders',code,review:true};
    if (field) change.field = field;
    assert.deepEqual(compare(edit),{reviewRequired:true,changes:[change]},edit.toString());
  }
});

test('directory policies preserve 1.1 and fail atomically on mixed versions in either order', t => {
  const dir = temp(t);
  const a = join(dir,'a.json'), b = join(dir,'b.json');
  const {facetVersion,...orders} = advanced();
  writeFileSync(a,asText({facetVersion,tools:[orders]}));
  writeFileSync(b,asText({facetVersion,...issue}));
  const report = JSON.parse(cli(['inspect',dir]).stdout);
  assert.equal(report.version,'1.1');
  assert.deepEqual(report.tools.map(x=>x.name),['orders','issue_summary']);
  writeFileSync(b,asText({facetVersion:'1.0',...issue}));
  assert.equal(cli(['validate',dir,'--offline']).status,1);
  writeFileSync(a,asText({facetVersion:'1.0',...issue}));
  writeFileSync(b,asText(advanced()));
  assert.equal(cli(['inspect',dir]).status,1);
});

test('destination review is opt-in and never emits paths, query values, credentials or descriptions', t=>{
  const doc=structuredClone(base);
  doc.tools[0].request.bearerTokenEnv='GH_READ';
  doc.tools[0].request.url='https://api.github.com/SENTINEL/{number}?q=SENTINEL';
  const file=join(temp(t),'policy.json');
  writeFileSync(file,asText(doc));
  const plain=cli(['inspect',file]);
  assert.doesNotMatch(plain.stdout,/api\.github\.com|GH_READ/);
  const {tools}=JSON.parse(cli(['inspect',file,'--destinations']).stdout);
  assert.deepEqual(tools.map(t=>t.destination),[
    {host:'api.github.com',credentialEnv:'GH_READ'}, {host:'api.github.com',credentialEnv:null}
  ]);
  const detail=inspectPolicy(asText(advanced()),{destinations:true});
  assert.deepEqual(detail.tools[0].destination,{host:'example.org',credentialEnv:'KEY_SENTINEL'});
  assert.doesNotMatch(asText(detail),/\/SENTINEL|more_SENTINEL|page_SENTINEL/);
  const {request,...tool}=issue;
  assert.equal(inspectPolicy(asText({proxyVersion:'1.0',tools:[tool]}),{destinations:true}).tools[0].destination,undefined);
  assert.equal(cli(['inspect',file,'--other']).status,1);
});

test('text policies separate possible free text, length bounds and enums at every depth',()=>{
  const doc=advanced();
  const fields=doc.view.fields.order.fields.lines.fields;
  Object.assign(fields,{loose:'/loose', plain:{type:'string',pointer:'/plain'},
    empty:{type:'string',pointer:'/empty',maxLength:0}, short:{type:'string',pointer:'/short',maxBytes:12}});
  const order=inspectPolicy(asText(doc)).tools[0].fields[0];
  assert.equal(order.textPolicy,undefined);
  assert.deepEqual(Object.fromEntries(order.fields[0].fields.map(f=>[f.alias,f.textPolicy])),
    {amount:undefined,empty:'bounded',loose:'free',plain:'free',short:'bounded',sku:'enum'});
  for(const alias of ['short','empty','sku']) {
    const next=structuredClone(doc);
    const before=fields[alias];
    next.view.fields.order.fields.lines.fields[alias]={type:'string',pointer:before.pointer};
    const result=diffPolicies(asText(doc),asText(next));
    assert.equal(result.reviewRequired,true);
    assert.equal(result.changes[0].field,'order.lines.'+alias);
  }
});

test('all example REST strings have a per-field limit or explicit choices',()=>{
  for(const file of ['github.json','gitlab.json','pypi.json', 'catalog']) {
    const source=join(root,'examples',file);
    const report=JSON.parse(cli(['inspect',source]).stdout);
    assert.ok(report.tools.length>0);
    for(const tool of report.tools) {
      for(const field of tool.fields) {
        assert.notEqual(field.textPolicy,'free',tool.name+'.'+field.alias);
      }
    }
  }
});

test('operator guides link to the shared selected-text guidance',()=>{
  const read=name=>readFileSync(join(root,'docs',name+'.md'),'utf8');
  assert.match(read('review'),/^## Untrusted selected text$/m);
  for(const name of ['catalog','clients','operations','http']) {
    assert.ok(read(name).includes('(review.md#untrusted-selected-text)'), name);
  }
});

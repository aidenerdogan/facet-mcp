import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadManifest} from '../dist/index.js';
const fixture = n => JSON.parse(readFileSync(new URL(`../fixtures/${n}.json`,import.meta.url)));
const token='PRIVATE_TOKEN_SENTINEL';
const load = (m,env={}) => loadManifest(JSON.stringify(m),env);
test('exact request definitions with and without bearer auth',()=>{
 for(const name of ['github','gitlab']) {
  const f=fixture(name),c=load(f.manifest,{GITHUB_TOKEN:token});
  assert.deepEqual(c.buildRequest(JSON.stringify(f.input)),{
   method:'GET',url:name==='github'?'https://api.github.com/repos/github/docs/issues/1':'https://gitlab.com/api/v4/projects/123',
   headers:name==='github'?{Accept:'application/json',Authorization:`Bearer ${token}`}:{Accept:'application/json'}
  });
 }
});
test('reserved characters and Unicode stay in one percent-encoded segment',()=>{
 const f=fixture('gitlab'),c=load(f.manifest);
 const cases=[['a/b','a%2Fb'],['a?b','a%3Fb'],['a#b','a%23b'],['%2e%2e','%252e%252e'],['a b','a%20b'],['é😀','%C3%A9%F0%9F%98%80'],['https://evil.test/x','https%3A%2F%2Fevil.test%2Fx'],['\\host','%5Chost'],["!'()*",'%21%27%28%29%2A']];
 for(const [id,encoded] of cases){
  const r=c.buildRequest(JSON.stringify({id}));
  assert.deepEqual(r,{method:'GET',url:`https://gitlab.com/api/v4/projects/${encoded}`,headers:{Accept:'application/json'}});
  const u=new URL(r.url);assert.equal(u.origin,'https://gitlab.com');assert.equal(u.search,'');assert.equal(u.hash,'');assert.equal(u.pathname.split('/').length,5);
 }
});
test('literal origin and static path/query bytes are preserved',()=>{
 const m=fixture('gitlab').manifest;
 m.request.url='https://EXAMPLE.com:443/keep%2fCase//{id}/tail%20end?fixed=%2F';
 const c=load(m);
 assert.equal(c.buildRequest('{"id":"a/b"}').url,'https://EXAMPLE.com:443/keep%2fCase//a%2Fb/tail%20end?fixed=%2F');
 assert.deepEqual(c.buildRequest('{"id":"ok","url":"https://evil.test"}'),{error:'INVALID_INPUT'});
});
test('builder shares strict input validation and never leaks tokens in failures',()=>{
 const f=fixture('gitlab');f.manifest.request.bearerTokenEnv='TOKEN';const c=load(f.manifest,{TOKEN:token});
 for(const input of ['{}','null','{"id":"."}','{"id":".."}','{"id":"\\ud800"}','{"id":1}','{"id":"a","id":"b"}',JSON.stringify({id:token,headers:{Authorization:token}})]) {
  const r=c.buildRequest(input);assert.deepEqual(r,{error:'INVALID_INPUT'});assert.ok(!JSON.stringify(r).includes(token));
  assert.equal(JSON.parse(c.execute(input,'{}').content[0].text).error,'INVALID_INPUT');
 }
 for(const bad of [token+'\n',token+' ',undefined]) {
  assert.throws(()=>load(f.manifest,{TOKEN:bad}),e=>{assert.equal(e.message,'INVALID_MANIFEST');assert.ok(!String(e.stack).includes(token));return true;});
 }
});
test('deterministic fresh definitions and snapshotted validated authentication',()=>{
 const f=fixture('github'),env={GITHUB_TOKEN:token},c=load(f.manifest,env);
 env.GITHUB_TOKEN='changed\n';f.manifest.request.url='https://evil.test/';
 assert.equal(c.buildRequest('{"issue_number":1}').headers.Authorization,`Bearer ${token}`);
 const a=c.buildRequest('{"issue_number":1}'),b=c.buildRequest('{ "issue_number" : 1 }');
 assert.deepEqual(Buffer.from(JSON.stringify(a)),Buffer.from(JSON.stringify(b)));
 a.headers.Accept='changed';a.headers.Extra='bad';a.url='https://evil.test/';
 assert.deepEqual(c.buildRequest('{"issue_number":1}'),b);
 assert.deepEqual(Object.keys(b.headers),['Accept','Authorization']);
});
test('builder cannot bypass manifest validation or accept configurable headers',()=>{
 const m=fixture('gitlab').manifest;m.request.headers={Accept:'text/plain'};
 assert.throws(()=>load(m),/^Error: INVALID_MANIFEST$/);
 delete m.request.headers;m.request.url='https://example.com/{id}/..';
 assert.throws(()=>load(m),/^Error: INVALID_MANIFEST$/);
});
test('portable argument names accept identifiers and reject Unicode or punctuation',()=>{
 const manifest = name => {
  const m=fixture('gitlab').manifest;
  m.inputSchema.properties={[name]:{type:'string',minLength:1,maxLength:40}};
  m.inputSchema.required=[name];m.request.url=`https://example.com/{${name}}`;
  return m;
 };
 for(const name of ['id','issue_number','_page','item2','ID','itemA2']) {
  const c=load(manifest(name));
  assert.equal(c.buildRequest(JSON.stringify({[name]:'é/😀'})).url,'https://example.com/%C3%A9%2F%F0%9F%98%80');
 }
 for(const name of ['café','a-b','1id','%2F','a b','a.b','a!','', 'a\n']) {
  assert.throws(()=>load(manifest(name)),/^Error: INVALID_MANIFEST$/);
  const m=manifest('id');m.request.url=`https://example.com/{${name}}`;
  assert.throws(()=>load(m),/^Error: INVALID_MANIFEST$/);
 }
 for(const mutate of [m=>m.inputSchema.required=['ID'],m=>m.request.url='https://example.com/{ID}',m=>m.inputSchema.required=['id','id']]) {
  const m=manifest('id');mutate(m);assert.throws(()=>load(m),/^Error: INVALID_MANIFEST$/);
 }
});
test('repeated valid placeholders retain each encoded argument segment',()=>{
 const m=fixture('gitlab').manifest;m.request.url='https://example.com/{id}/again/{id}';
 assert.equal(load(m).buildRequest('{"id":"a/b"}').url,'https://example.com/a%2Fb/again/a%2Fb');
});
test('zero-argument manifests work without placeholders',()=>{
 const f=fixture('gitlab'),m=f.manifest;
 m.inputSchema.properties={};m.inputSchema.required=[];m.request.url='https://example.com/status';
 const c=load(m);
 assert.deepEqual(c.buildRequest('{}'),{method:'GET',url:m.request.url,headers:{Accept:'application/json'}});
 assert.equal(c.execute('{}',JSON.stringify(f.response)).isError,false);
 assert.deepEqual(c.buildRequest('{"id":"extra"}'),{error:'INVALID_INPUT'});
 m.request.url='https://example.com/{id}';assert.throws(()=>load(m),/^Error: INVALID_MANIFEST$/);
});
test('minLength zero permits an empty argument without removing adjacent segments',()=>{
 const f=fixture('gitlab'),m=f.manifest;m.inputSchema.properties.id.minLength=0;
 m.request.url='https://example.com/start/{id}/end';const c=load(m);
 assert.equal(c.buildRequest('{"id":""}').url,'https://example.com/start//end');
 assert.equal(c.execute('{"id":""}',JSON.stringify(f.response)).isError,false);
});
test('empty and repeated static query parameters are preserved exactly',()=>{
 for(const query of ['?','?empty=&key=one&key=two&&bare&=value&empty=','?key=&key=&']) {
  const m=fixture('gitlab').manifest;m.request.url=`https://example.com/{id}${query}`;
  assert.equal(load(m).buildRequest('{"id":"x?y"}').url,`https://example.com/x%3Fy${query}`);
 }
});
test('inherited environment credentials are rejected',()=>{
 const m=fixture('github').manifest;
 assert.throws(()=>load(m,Object.create({GITHUB_TOKEN:token})),/^Error: INVALID_MANIFEST$/);
});
test('mutating returned Authorization cannot change future definitions',()=>{
 const c=load(fixture('github').manifest,{GITHUB_TOKEN:token});
 const a=c.buildRequest('{"issue_number":1}');a.headers.Authorization='Bearer altered';
 assert.equal(c.buildRequest('{"issue_number":1}').headers.Authorization,`Bearer ${token}`);
});
test('upstream scalars equal to credentials are preserved without credential injection',()=>{
 const f=fixture('github'),c=load(f.manifest,{GITHUB_TOKEN:token});
 const normal=c.execute(JSON.stringify(f.input),JSON.stringify(f.response));
 assert.ok(!JSON.stringify(normal).includes(token));
 const echoed=c.execute(JSON.stringify(f.input),JSON.stringify({...f.response,title:token}));
 assert.equal(echoed.isError,false);assert.equal(JSON.parse(echoed.content[0].text).title,token);
});

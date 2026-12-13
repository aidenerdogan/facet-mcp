import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createRequire } from 'node:module';
import Ajv from 'ajv';
import { loadTools } from '@aidenerdogan/facetsieve';
import { importOpenAPI } from '@aidenerdogan/facetsieve/openapi';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const json = path => JSON.parse(read(path));
const schema = createRequire(import.meta.url)('@aidenerdogan/facetsieve/manifest.schema.json');
const ajv = new Ajv({ strict: true, ownProperties: true });
const validate = ajv.compile(schema);
const check = doc => assert.equal(validate(doc), true, ajv.errorsText(validate.errors));
const bundle = () => json('examples/github.json');
const single = () => json('examples/pypi.json');

test('editor schema accepts single tools, bundles and generated OpenAPI policies', () => {
  check(bundle());
  check(single());
  check(json('examples/gitlab.json'));
  check(JSON.parse(importOpenAPI(read('examples/openapi/spec.json'), read('examples/openapi/selection.json'))));
  const tool = single();
  tool.request.url = 'https://example.com//{project}/%7Bkey%7D?static=1&&x=/?%2f';
  tool.request.query = {};
  tool.view.fields = { ['__proto__']: '/~1~0', flag: { pointer: '/flag', type: 'boolean', nullable: true } };
  check(tool);
});

test('editor schema accepts every valid v1 manifest in the portable corpus', () => {
  const { cases, manifests } = json('conformance/core-v1.json');
  const checked = new Set();
  for (const c of cases) {
    if ('error' in c.expected || checked.has(c.manifest)) continue;
    const manifest = JSON.parse(manifests[c.manifest]);
    if (manifest.facetVersion !== '1.0') continue;
    check(manifest);
    checked.add(c.manifest);
  }
  assert.ok(checked.size > 0);
});

test('editor schema rejects invalid structure, bounds and unsupported request syntax', () => {
  for (const change of [
    m => { m.facetVersion = '0.1'; },
    m => { m.$schema = 'extra'; },
    m => { m.name = 'constructor'; },
    m => { m.name = 'x'.repeat(129); },
    m => { m.inputSchema.required = ['project', 'project']; },
    m => { m.inputSchema.properties.project.maxLength = 2 ** 53; },
    m => { m.inputSchema.properties.project.default = 'name'; },
    m => { m.inputSchema.additionalProperties = true; },
    m => { m.request.method = 'POST'; },
    m => { m.request.headers = {}; },
    m => { m.request.bearerTokenEnv = 'bad-key'; },
    m => { m.request.query = { q: 'literal' }; },
    m => { m.request.query = { q: '{project}' }; m.request.url += '?'; },
    ...['http://example.com/', 'https://x/', 'https://example.com:443/', 'https://xn--host.com/',
      'https://example.com/static{id}', 'https://example.com/%2E.', 'https://example.com/{project}#fragment'
    ].map(url => m => { m.request.url = url; }),
    m => { m.view.maxBytes = 255; },
    m => { m.view.maxBytes = 2 ** 53; },
    m => { m.view.fields = {}; },
    m => { m.view.fields = { 'bad-name': '/ok' }; },
    m => { m.view.fields.name = ''; },
    m => { m.view.fields.name = '/~2'; },
    m => { m.view.fields.name = { pointer: '/name', type: 'number' }; },
    m => { m.view.fields.name = { pointer: '/name', type: 'integer', maxLength: 10 }; },
    m => { m.view.fields.name = { pointer: '/name', type: 'string', enum: ['x', 'x'] }; },
    m => { m.view.list = { pointer: '', maxItems: 1001 }; },
    m => { m.view.list = { pointer: '', maxItems: 1, truncate: true }; }
  ]) {
    const manifest = single();
    change(manifest);
    assert.equal(validate(manifest), false, change.toString());
  }
  const { tools } = bundle();
  for (const entries of [[], [single()], [tools[0], tools[0]], Array.from({ length: 65 }, (_, i) => ({
    ...tools[0], name: 'tool' + i
  }))]) assert.equal(validate({ facetVersion: '1.0', tools: entries }), false);
});

test('cross-field consistency and credential checks remain authoritative in the core', () => {
  for (const change of [
    m => { m.inputSchema.required = []; },
    m => { m.inputSchema.properties.project.minLength = 999; },
    m => { m.request.bearerTokenEnv = 'TOKEN'; },
    m => { m.request.query = { q: '{unknown}' }; }
  ]) {
    const manifest = single();
    change(manifest);
    check(manifest);
    assert.throws(() => loadTools(JSON.stringify(manifest)), { message: 'INVALID_MANIFEST' });
  }
});

function advanced() {
  const doc = single();
  doc.facetVersion = '1.1';
  doc.request.apiKeyEnv = 'PROJECT_KEY';
  doc.request.pagination = {pageKey:'page',hasMore:'/next',maxPages:10};
  doc.view = {
    structured:true, maxBytes:2097152, list:{pointer:'/items',maxItems:20},
    fields:{project:{pointer:'/p',type:'object',optional:true,fields:{
      name:'/name',
      files:{pointer:'/files',type:'list',maxItems:1000,nullable:true,fields:{
        size:{pointer:'/size',type:'decimal',maxBytes:20},
        state:{pointer:'/state',type:'string',enum:['ok','failed'],maxLength:12}
      }}
    }}}
  };
  return doc;
}

test('1.1 editor schema accepts nested projections without relaxing 1.0 or bundle shape', () => {
  check(json('examples/advanced/orders.json'));
  const doc = advanced();
  const {facetVersion,...tool} = doc;
  check(doc);
  check({facetVersion,tools:[tool]});
  check({...single(),facetVersion});
  check({...bundle(),facetVersion});
  for (const invalid of [
    {facetVersion,tools:[doc]}, {facetVersion,tools:[tool,tool]}, {facetVersion,tools:[]},
    {...doc,facetVersion:'1.0'}, {...doc,facetVersion:'1.2'}, tool,
    {...doc,extra:true}, {facetVersion,tools:[tool],extra:true}
  ]) assert.equal(validate(invalid),false);
  for (const change of [
    d => { d.request.apiKeyEnv = 'KEY'; },
    d => { d.view.structured = false; },
    d => { d.view.fields.name.optional = false; },
    d => { d.view.fields.name.maxBytes = 5; },
    d => { d.view.fields.name.type = 'decimal'; },
    d => { d.view.fields = doc.view.fields; }
  ]) {
    const legacy = single();
    change(legacy);
    assert.equal(validate(legacy),false,change.toString());
  }
});

test('structured output excludes nested __proto__ aliases while text-only policies retain them', () => {
  const doc = advanced();
  doc.view.fields.project.fields.files.fields = {['__proto__']:'/raw'};
  assert.equal(validate(doc),false);
  doc.view.structured = false;
  check(doc);
  delete doc.view.structured;
  check(doc);
});

test('1.1 editor schema applies closed request and nested field rules', () => {
  for (const change of [
    d => { d.request.apiKeyEnv = 'not-an-id'; },
    d => { d.request.bearerTokenEnv = 'TOKEN'; },
    d => { d.request.url += '?'; },
    d => { d.request.pagination.maxPages = 0; },
    d => { d.request.pagination.maxPages = 11; },
    d => { d.request.pagination.hasMore = ''; },
    d => { d.request.pagination.pageKey = 'bad-key'; },
    d => { d.request.pagination.extra = true; },
    d => { delete d.request.pagination.pageKey; },
    d => { delete d.view.list; },
    d => { d.view.list.pointer = ''; },
    d => { d.view.structured = 'yes'; },
    d => { d.view.maxBytes++; },
    d => { d.view.fields.project.maxItems = 2; },
    (d,l) => { delete l.maxItems; },
    (d,l) => { l.maxItems++; },
    (d,l) => { l.fields = {}; },
    (d,l) => { delete l.fields; },
    (d,l) => { l.optional = null; },
    (d,l) => { l.enum = ['invalid']; },
    (d,l) => { l.fields.size.maxBytes = 0; },
    (d,l) => { l.fields.size.maxBytes = 2 ** 53; },
    (d,l) => { l.fields.size.type = 'float'; },
    (d,l) => { l.fields.size.fields = {extra:'/x'}; },
    (d,l) => { l.fields.size.maxLength = 4; },
    (d,l) => { l.fields.state.enum = ['a','a']; },
    (d,l) => { l.fields.state.unknown = true; }
  ]) {
    const doc = advanced();
    change(doc,doc.view.fields.project.fields.files);
    assert.equal(validate(doc),false,change.toString());
  }
});

test('editor schema accepts a cursor pointer in 1.1 pagination and rejects malformed ones', () => {
  const orders = json('examples/advanced/orders.json');
  const tool = () => (orders.tools ? structuredClone(orders.tools[0]) : structuredClone(orders));
  const doc = change => {
    const value = { facetVersion: '1.1', ...tool() };
    value.request.pagination = { ...value.request.pagination, cursor: '/meta/next' };
    change?.(value);
    return value;
  };
  check(doc());
  for (const bad of ['next', 5, null, ['/a']]) {
    assert.equal(validate(doc(value => { value.request.pagination.cursor = bad; })), false, JSON.stringify(bad));
  }
  assert.equal(validate(doc(value => { value.request.pagination.extra = '/x'; })), false);
});

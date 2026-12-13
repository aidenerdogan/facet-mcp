import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createRequire } from 'node:module';
import Ajv from 'ajv';
import { loadTools } from '@aidenerdogan/facet-mcp';
import { importOpenAPI } from '@aidenerdogan/facet-mcp/openapi';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const json = path => JSON.parse(read(path));
const schema = createRequire(import.meta.url)('@aidenerdogan/facet-mcp/manifest.schema.json');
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

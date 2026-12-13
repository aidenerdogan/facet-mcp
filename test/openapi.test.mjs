import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadManifest } from '@aidenerdogan/facetsieve';
import { importOpenAPI } from '@aidenerdogan/facetsieve/openapi';

const file = path => fileURLToPath(new URL(path, import.meta.url));
const example = name => file('../examples/openapi/' + name + '.json');
const read = name => readFileSync(example(name), 'utf8');
const expected = '[{"id":7,"state":"open","title":"Fix search"},{"id":8,"state":"closed","title":null}]';
const input = '{"owner":"docs","limit":2}';
const error = { name: 'Error', message: 'INVALID_OPENAPI' };

function fixture() {
  const spec = JSON.parse(read('spec'));
  const options = JSON.parse(read('selection'));
  const path = spec.paths[options.path];
  const get = path.get;
  const response = get.responses['200'];
  const media = response.content['application/json'];
  const list = media.schema.properties.items;
  const issue = spec.components.schemas.Issue;
  const query = get.parameters[0];
  const owner = path.parameters[0];
  return {
    spec, options, path, get, response, media, list, issue, query, owner,
    generate: () => importOpenAPI(JSON.stringify(spec), JSON.stringify(options))
  };
}

function rejects(...mutations) {
  for (const mutate of mutations) {
    const f = fixture();
    mutate(f);
    assert.throws(f.generate, error, mutate.toString());
  }
}

test('offline import derives only operator-selected fields, exact GET bindings and constraints', t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected fetch'); });
  const { get, issue, spec, generate } = fixture();
  get.description = 'INSTRUCTION_SENTINEL';
  spec.paths['/private'] = { get: { summary: 'OTHER_SENTINEL' } };
  issue.properties.body = { $ref: 'file:///UNSELECTED_SENTINEL' };
  const text = generate();
  assert.equal(text, generate());
  assert.doesNotMatch(text, /SENTINEL|listProjectIssues|body/);
  const manifest = JSON.parse(text);
  assert.equal(manifest.facetVersion, '1.0');
  assert.deepEqual(manifest.inputSchema, {
    type: 'object', required: ['owner'], additionalProperties: false,
    properties: {
      owner: { type: 'string', minLength: 1, maxLength: 64 },
      limit: { type: 'integer', minimum: 1, maximum: 10 }
    }
  });
  assert.deepEqual(manifest.view, {
    fields: {
      id: { pointer: '/id', type: 'integer' },
      state: { pointer: '/state', type: 'string', enum: ['open', 'closed'] },
      title: { pointer: '/title', type: 'string', nullable: true, maxLength: 100 }
    },
    list: { pointer: '/items', maxItems: 10 }, maxBytes: 512
  });
  const core = loadManifest(text);
  assert.equal(core.buildRequest(input).url, 'https://tracker.example.com/v1/projects/docs/issues?limit=2');
  assert.equal(core.buildRequest('{"owner":"a/b"}').url, 'https://tracker.example.com/v1/projects/a%2Fb/issues');
  assert.deepEqual(core.buildRequest('{"owner":"docs","limit":11}'), { error: 'INVALID_INPUT' });
  assert.equal(core.execute(input, read('response')).content[0].text, expected);
  assert.equal(core.execute(input, read('response').replace('closed', 'draft')).content[0].text, '{"error":"VIEW_MISMATCH"}');
  assert.equal(fetch.mock.callCount(), 0);
});

test('OpenAPI 3.0 supports a single object, nullable scalars and local parameter and response references', () => {
  const f = fixture();
  f.spec.openapi = '3.0.3';
  f.spec.servers[0].url += '/';
  f.spec.components.parameters = { limit: f.query };
  f.get.parameters = [{ $ref: '#/components/parameters/limit' }];
  f.query.required = true;
  f.spec.components.responses = { Single: f.response };
  f.get.responses['200'] = { $ref: '#/components/responses/Single' };
  f.media.schema = f.list.items;
  f.issue.properties.title = { type: 'string', nullable: true };
  f.issue.properties['a/b'] = {
    type: 'object', properties: { '~active': { type: 'boolean', readOnly: true } }
  };
  delete f.options.list;
  f.options.fields = { title: '/title', active: '/a~1b/~0active' };
  const core = loadManifest(f.generate());
  assert.deepEqual(core.buildRequest('{"owner":"docs"}'), { error: 'INVALID_INPUT' });
  assert.equal(core.buildRequest(input).url, 'https://tracker.example.com/v1/projects/docs/issues?limit=2');
  const result = core.execute(input, '{"title":null,"a/b":{"~active":false}}');
  assert.equal(result.content[0].text, '{"active":false,"title":null}');
});

test('root lists, zero arguments and literal own names survive conversion', () => {
  const f = fixture();
  f.spec.paths = { '/issues': { get: { responses: f.get.responses } } };
  f.options.path = '/issues';
  f.options.list.pointer = '';
  f.media.schema = f.list;
  f.issue.properties = { ['__proto__']: { type: ['null', 'string'], enum: ['ok', null] } };
  f.options.fields = { ['__proto__']: '/__proto__' };
  const core = loadManifest(f.generate());
  assert.equal(core.buildRequest('{}').url, 'https://tracker.example.com/v1/issues');
  const rows = '[{"__proto__":null},{"__proto__":"ok"}]';
  assert.equal(core.execute('{}', rows).content[0].text, rows);
  f.issue.properties.__proto__.enum = ['ok'];
  assert.equal(loadManifest(f.generate()).execute('{}', rows).content[0].text, '{"error":"VIEW_MISMATCH"}');
});

test('selection is explicit, closed, nonempty and bounded', () => {
  rejects(
    ...['path', 'method', 'name', 'description', 'fields', 'maxBytes'].map(k => f => { delete f.options[k]; }),
    f => { f.options.method = 'POST'; },
    f => { f.options.path = '/other'; },
    f => { f.options.url = 'https://other.example.com/'; },
    f => { f.options.name = 'constructor'; },
    f => { f.options.fields = {}; },
    f => { f.options.fields = { 'bad-key': '/title' }; },
    f => { f.options.fields = { body: { pointer: '/body' } }; },
    f => { f.options.maxBytes = 255; },
    f => { f.options.list.pointer = '/unknown'; },
    f => { f.options.list.pointer = ''; },
    f => { f.options.list.maxItems = 11; },
    f => { f.options.list.maxItems = 0; },
    f => { f.options.list.extra = 1; },
    f => { delete f.options.list; }
  );
});

test('source rejects ambiguous origins, authentication, unsupported GET shapes and URL changes', () => {
  rejects(
    f => { f.spec.openapi = '3.2.0'; },
    f => { f.spec.jsonSchemaDialect = 'https://example.com/dialect'; },
    f => { f.spec.servers = []; },
    f => { f.spec.servers.push({ url: 'https://other.example.com/' }); },
    ...['http://example.com', 'https://{host}', 'https://user@example.com', 'https://example.com/..',
      'https://example.com/path?token=PRIVATE', 'https://example.com/#fragment'].map(url => f => { f.spec.servers[0].url = url; }),
    f => { f.spec.servers[0].variables = {}; },
    f => { f.path.servers = []; },
    f => { f.get.servers = []; },
    f => { f.get.security = [{ token: [] }]; },
    f => { f.spec.security = [{ apiKey: [] }]; },
    f => { f.get.requestBody = {}; },
    f => { f.path.post = f.get; delete f.path.get; },
    f => { f.get.responses['201'] = f.response; },
    f => { f.get.responses = { default: f.response }; },
    f => { f.response.content = { 'text/plain': f.media }; },
    f => { delete f.media.schema; }
  );
});

test('unsupported or unbounded arguments cannot silently disappear or become less restrictive', () => {
  rejects(
    f => { f.owner.required = false; },
    f => { f.owner.in = 'query'; },
    f => { delete f.path.parameters; },
    f => { f.owner.name = 'other'; },
    f => { f.get.parameters.push(f.owner); },
    f => { f.query.in = 'header'; },
    f => { f.query.in = 'cookie'; },
    f => { f.query.style = 'deepObject'; },
    f => { f.query.allowReserved = true; },
    f => { f.query.name = 'q&limit'; },
    f => { f.query.schema = { type: 'boolean' }; },
    f => { f.query.schema.minimum = 1.5; },
    f => { f.query.schema.maximum = 0; },
    f => { delete f.query.schema.maximum; },
    f => { delete f.owner.schema.maxLength; },
    f => { f.owner.schema.pattern = '[A-Z]'; },
    f => { f.owner.schema.writeOnly = true; },
    f => { f.owner.schema.enum = ['only']; },
    f => { f.owner.schema.default = 'PRIVATE'; }
  );
});

test('unsupported, missing and write-only selections are rejected before serving', () => {
  rejects(
    ...['', '/~', '/missing', '/toString', '/title/nested'].map(path => f => { f.options.fields.title = path; }),
    f => { f.options.list.pointer = '/items/0'; },
    f => { f.list.type = 'object'; },
    f => { f.list.items = { type: 'string' }; },
    f => { f.issue.writeOnly = true; },
    f => { f.issue.required = 'id'; },
    f => { f.issue.additionalProperties = null; },
    f => { f.issue.properties.title.writeOnly = true; },
    f => { f.issue.properties.title.nullable = true; },
    f => { f.issue.properties.title.type = ['integer', 'string']; },
    f => { f.issue.properties.title.type = 'number'; },
    f => { f.issue.properties.title.type = 'object'; },
    f => { f.issue.properties.state.enum = ['open', 'open']; },
    f => { f.issue.properties.state.enum = ['open', null]; },
    f => { f.issue.properties.id.minimum = 1; },
    f => { f.issue.properties.id = { oneOf: [{ type: 'integer' }] }; }
  );
});

test('local recursion cannot generate a selection beyond the runtime document depth', () => {
  const f = fixture();
  f.issue.properties.child = { $ref: '#/components/schemas/Issue' };
  // Root object, items array, row, 125 child objects, then a scalar.
  f.options.fields = { id: '/child'.repeat(125) + '/id' };
  assert.doesNotThrow(f.generate);
  f.options.fields.id = '/child' + f.options.fields.id;
  assert.throws(f.generate, error);
});

test('foreign, cyclic, dangling, cross-kind and sibling references fail without contacting a resolver', t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error(); });
  rejects(
    ...['https://example.com/spec.json', 'file:///SECRET', './local.json', '#/components/parameters/limit',
      '#/components/schemas/unknown', '#/components/schemas/toString', '#/paths/get'].map(ref => f => { f.list.items.$ref = ref; }),
    f => { f.list.items.description = 'override'; },
    f => { f.spec.components.schemas.Issue = { $ref: '#/components/schemas/Issue' }; },
    f => {
      f.spec.components.schemas.Issue = { $ref: '#/components/schemas/Other' };
      f.spec.components.schemas.Other = { $ref: '#/components/schemas/Issue' };
    }
  );
  assert.equal(fetch.mock.callCount(), 0);
});

test('both input documents require strict primitive JSON and sanitized errors', () => {
  const spec = read('spec'), options = read('selection');
  for (const bad of ['{', 'openapi: 3.1.0', new String(spec), null,
    spec.replace('"openapi":', '"openapi":"PRIVATE","openapi":'),
    spec.replace('"Issue":', '"Issue":{},"\\u0049ssue":')]) {
    assert.throws(() => importOpenAPI(bad, options), error);
  }
  assert.throws(() => importOpenAPI(spec, options.replace('"id":', '"id":"PRIVATE","id":')), error);
});

test('CLI creates one new file offline, validates, previews and never overwrites it', t => {
  const dir = mkdtempSync(join(tmpdir(), 'facetsieve-import-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, 'generated.json');
  const cli = (...args) => {
    const result = spawnSync(process.execPath, [
      '--import', new URL('./fixtures/forbid-fetch.mjs', import.meta.url).href, file('../dist/main.js'), ...args
    ], { encoding: 'utf8', env: {}, timeout: 5000 });
    assert.equal(result.error, undefined);
    return [result.status, result.stdout, result.stderr];
  };
  const run = selection => cli('import-openapi', example('spec'), selection, output);
  assert.deepEqual(run(example('response')), [1, '', 'STARTUP_ERROR\n']);
  assert.equal(existsSync(output), false);
  assert.deepEqual(run(example('selection')), [0, '', '']);
  assert.equal(readFileSync(output, 'utf8'), importOpenAPI(read('spec'), read('selection')));
  assert.deepEqual(cli('validate', output), [0, '{"tools":["issues"]}\n', '']);
  assert.deepEqual(cli('preview', output, 'issues', input, example('response')), [0, expected + '\n', '']);
  writeFileSync(output, 'LOCAL_EDIT');
  assert.deepEqual(run(example('selection')), [1, '', 'STARTUP_ERROR\n']);
  assert.equal(readFileSync(output, 'utf8'), 'LOCAL_EDIT');
});

test('x- extensions are ignored everywhere in a spec, and a default response may accompany the 200', () => {
  const baseline = fixture().generate();
  const f = fixture();
  for (const holder of [f.spec, f.spec.servers[0], f.path, f.get, f.query, f.owner, f.response, f.media, f.list, f.issue,
    f.issue.properties.title]) {
    holder['x-vendor'] = { note: 'ignored' };
  }
  f.get.responses.default = f.response;
  f.get.responses['404'] = f.response;
  assert.equal(f.generate(), baseline);
  assert.ok(!baseline.includes('x-vendor'));
});

test('a default response is never read, so a malformed one cannot change the result', () => {
  const baseline = fixture().generate();
  for (const malformed of [{}, { $ref: '#/components/responses/Missing' }, 'text', null, [], { content: 7 }]) {
    const f = fixture();
    f.get.responses.default = malformed;
    assert.equal(f.generate(), baseline);
  }
});

test('extensions stay closed where the spec does not allow them', () => {
  rejects(
    f => { f.response.content['x-vendor'] = f.media; },
    f => { delete f.get.responses['200']; f.get.responses.default = f.response; },
    f => { f.query.schema = { $ref: '#/components/schemas/Issue', 'x-vendor': true }; },
    f => { f.options['x-vendor'] = true; },
    f => { f.issue.properties.title['xvendor'] = true; }
  );
});

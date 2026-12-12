import assert from 'node:assert/strict';
import test from 'node:test';
import { executeHTTP, loadManifest, loadTools } from '../dist/index.js';

function entry(name = 'lookup') {
  return {
    name, description: 'Read public fields',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    request: { method: 'GET', url: 'https://example.com/records' },
    view: { fields: { id: '/id' }, maxBytes: 256 }
  };
}
const single = (tool = entry()) => ({ facetVersion: '1.0', ...tool });
const bundle = (...tools) => ({ facetVersion: '1.0', tools });
const load = tool => loadManifest(JSON.stringify(single(tool)));
const invalid = manifest => assert.throws(() => loadTools(JSON.stringify(manifest)), /^Error: INVALID_MANIFEST$/);
const output = (text, isError = false) => ({ resultType: 'complete', isError, content: [{ type: 'text', text }] });
const failure = code => output(JSON.stringify({ error: code }), true);
const mismatch = failure('VIEW_MISMATCH');
const string = { type: 'string', minLength: 0, maxLength: 40 };
const integer = { type: 'integer', minimum: -1, maximum: 100 };

function search() {
  const tool = entry('search');
  tool.inputSchema.properties = { owner: string, page: integer, term: string };
  tool.inputSchema.required = ['owner'];
  tool.request.url += '/{owner}';
  tool.request.query = { q: '{term}', Page: '{page}' };
  return tool;
}

test('single manifests load identically via either API and keep v0.1 semantics', () => {
  for (const facetVersion of ['0.1', '1.0']) {
    const manifest = JSON.stringify({ ...single(), facetVersion });
    const [core] = loadTools(manifest);
    assert.deepEqual(core.describeTool(), loadManifest(manifest).describeTool());
    assert.deepEqual(core.execute('{}', '{"id":2}'), output('{"id":2}'));
  }
  const legacy = { ...single(), facetVersion: '0.1' };
  invalid({ ...legacy, request: { ...legacy.request, query: {} } });
  invalid({ ...legacy, view: { ...legacy.view, list: { pointer: '', maxItems: 1 } } });
  invalid({ ...legacy, view: { ...legacy.view, fields: { id: { pointer: '/id', type: 'integer' } } } });
  legacy.view.fields = {};
  assert.deepEqual(loadManifest(JSON.stringify(legacy)).execute('{}', '{}'), output('{}'));
  invalid({ ...legacy, facetVersion: '1.0' });
});

test('direct JSON arguments must be strings and are never coerced', () => {
  const core = load(entry());
  assert.throws(() => loadTools(new String(JSON.stringify(single()))), /^Error: INVALID_MANIFEST$/);
  assert.deepEqual(core.buildRequest(new String('{}')), { error: 'INVALID_INPUT' });
  assert.deepEqual(core.execute('{}', new String('{"id":1}')), failure('INVALID_RESPONSE'));
  let reads = 0;
  const hostile = { get length() { reads++; throw new Error('PRIVATE'); } };
  assert.deepEqual(core.execute(hostile, '{}'), failure('INVALID_INPUT'));
  assert.equal(reads, 0);
});

test('bundles preserve order and isolate policy, arguments and credentials', () => {
  const first = search(), second = entry('Search');
  first.request.bearerTokenEnv = 'TOKEN';
  const manifest = JSON.stringify(bundle(first, second));
  const env = { TOKEN: 'PRIVATE', get UNRELATED() { throw new Error(); } };
  const tools = loadTools(manifest, env);
  env.TOKEN = 'REPLACED';
  assert.deepEqual(tools.map(core => core.describeTool().name), ['search', 'Search']);
  for (const core of tools) assert.ok(Object.isFrozen(core));
  const descriptor = tools[0].describeTool();
  assert.deepEqual(descriptor, { name: first.name, description: first.description, inputSchema: first.inputSchema });
  descriptor.inputSchema.required.length = 0;
  assert.deepEqual(tools[0].buildRequest('{}'), { error: 'INVALID_INPUT' });
  assert.equal(tools[0].buildRequest('{"owner":"x"}').headers.Authorization, 'Bearer PRIVATE');
  assert.deepEqual(tools[1].buildRequest('{}').headers, { Accept: 'application/json' });
  assert.throws(() => loadTools(manifest), /^Error: INVALID_MANIFEST$/);
  assert.throws(() => loadTools(manifest, Object.create(env)), /^Error: INVALID_MANIFEST$/);
  assert.throws(() => loadTools(manifest, { get TOKEN() { throw new Error('PRIVATE'); } }), /^Error: INVALID_MANIFEST$/);
});

test('bundle size and shape are validated before returning any tools', () => {
  const entries = Array.from({ length: 64 }, (_, i) => entry('tool' + i));
  assert.equal(loadTools(JSON.stringify(bundle(...entries))).length, 64);
  assert.equal(loadTools(JSON.stringify(bundle(entry()))).length, 1);
  assert.throws(() => loadManifest(JSON.stringify(bundle(entry()))), /^Error: INVALID_MANIFEST$/);
  for (const manifest of [
    bundle(), bundle(...entries, entry()), bundle(entry(), entry()), bundle(single()), bundle(null),
    bundle(entry(), { ...entry('other'), view: null }), bundle(entry(), entry('constructor')),
    { ...bundle(entry()), facetVersion: '0.1' }, { ...bundle(entry()), extra: 1 },
    { ...single(), tools: [entry()] }, { facetVersion: '1.0', tools: {} }
  ]) invalid(manifest);
  const duplicate = JSON.stringify(bundle(entry())).replace('"id":', '"\\u0069d":"/hidden","id":');
  assert.throws(() => loadTools(duplicate), /^Error: INVALID_MANIFEST$/);
});

test('query names sort in ASCII order and values encode once, independently of path encoding', () => {
  const tool = search();
  tool.request.query.also = '{term}';
  tool.request.query._owner = '{owner}';
  const core = load(tool);
  const args = JSON.stringify({ term: "é😀?&x=2#%2F +!'()*", owner: 'one/two', page: -0 });
  const encoded = '%C3%A9%F0%9F%98%80%3F%26x%3D2%23%252F%20%2B%21%27%28%29%2A';
  assert.deepEqual(core.buildRequest(args), {
    method: 'GET', headers: { Accept: 'application/json' },
    url: 'https://example.com/records/one%2Ftwo?Page=0&_owner=one%2Ftwo&also=' + encoded + '&q=' + encoded
  });
  for (const term of ['', '.', '..']) {
    assert.equal(load(search()).buildRequest(JSON.stringify({ owner: 'x', term })).url,
      'https://example.com/records/x?q=' + term);
  }
  assert.equal(load(search()).buildRequest('{"owner":"x"}').url, 'https://example.com/records/x');
  assert.equal(load(search()).buildRequest('{"owner":"x","page":-1}').url, 'https://example.com/records/x?Page=-1');
});

test('optional prototype-like arguments use own properties and support literal query names', () => {
  const tool = entry();
  tool.inputSchema.properties = { ['__proto__']: string, constructor: integer };
  tool.request.query = { ['__proto__']: '{constructor}', toString: '{__proto__}' };
  const core = load(tool);
  assert.equal(core.buildRequest('{}').url, tool.request.url);
  assert.equal(core.buildRequest('{"__proto__":"a/b","constructor":0}').url,
    tool.request.url + '?__proto__=0&toString=a%2Fb');
  assert.deepEqual(core.buildRequest('{"toString":1}'), { error: 'INVALID_INPUT' });
});

test('required query arguments and optional argument values are checked before any I/O', async () => {
  const tool = search();
  tool.inputSchema.required.push('term');
  tool.inputSchema.properties.term = { ...string, maxLength: 1 };
  const core = load(tool);
  let calls = 0;
  const transport = async () => { calls++; throw new Error(); };
  for (const args of [
    '{"owner":"x"}', '{"owner":".","term":"x"}', '{"owner":"..","term":"x"}',
    '{"owner":"x","term":"xx"}', '{"owner":"x","term":"\\ud800"}', '{"owner":"x","term":null}',
    '{"owner":"x","term":"x","term":"y"}', '{"owner":"x","term":"x","page":101}',
    '{"owner":"x","term":"x","page":1.5}', '{"owner":"x","term":"x","page":"1"}'
  ]) {
    assert.deepEqual(core.buildRequest(args), { error: 'INVALID_INPUT' });
    assert.deepEqual(core.execute(args, '{'), failure('INVALID_INPUT'));
    assert.deepEqual(await executeHTTP(core, args, transport), failure('INVALID_INPUT'));
  }
  assert.equal(calls, 0);
  assert.equal(core.buildRequest('{"owner":"x","term":"😀"}').url, 'https://example.com/records/x?q=%F0%9F%98%80');
});

test('misconfigured placeholders, optional paths and mixed static/dynamic queries fail at load', () => {
  for (const change of [
    tool => { tool.inputSchema.required = []; },
    tool => { tool.inputSchema.required.push('owner'); },
    tool => { tool.inputSchema.required.push('unknown'); },
    tool => { tool.inputSchema.required.push(1); },
    tool => { tool.request.url += '?'; },
    tool => { tool.request.url += '?x=a'; },
    tool => { delete tool.request.query.q; },
    tool => { tool.request.query = null; },
    tool => { tool.request.query = []; },
    ...['1id', 'é', 'a-b', 'name&field', 'q\n'].map(key => tool => { tool.request.query[key] = '{term}'; }),
    ...['', 'fixed', '{term}!', '{term}{term}', '{unknown}', null, 2].map(value => tool => { tool.request.query.q = value; })
  ]) {
    const tool = search();
    change(tool);
    invalid(single(tool));
  }
  const staticTool = entry();
  staticTool.request.query = {};
  staticTool.request.url += '?x=%2f&x=';
  assert.equal(load(staticTool).buildRequest('{}').url, staticTool.request.url);
});

function records(pointer) {
  const tool = entry();
  tool.view.fields = {
    status: { pointer: '/state', type: 'string', enum: ['open', 'done'], maxLength: 4 },
    id: { pointer: '/id', type: 'integer' },
    active: { pointer: '/meta/active', type: 'boolean', nullable: true },
    extra: '/extra'
  };
  if (pointer !== undefined) tool.view.list = { pointer, maxItems: 2 };
  return tool;
}
const row = { id: 7, state: 'open', meta: { active: false }, extra: null, hidden: 'PRIVATE' };

test('typed records preserve false, zero, null and shorthand values without coercion', () => {
  const core = load(records());
  assert.deepEqual(core.execute('{}', JSON.stringify(row)),
    output('{"active":false,"extra":null,"id":7,"status":"open"}'));
  for (const change of [
    { id: '7' }, { id: true }, { id: null }, { id: 1.5 }, { id: 2 ** 53 },
    { state: 'OPEN' }, { state: null }, { state: 3 }, { meta: { active: 0 } },
    { meta: {} }, { meta: null }, { extra: [] }, { extra: 1.1 }
  ]) assert.deepEqual(core.execute('{}', JSON.stringify({ ...row, ...change })), mismatch);
  for (const root of ['null', '[]', '1']) assert.deepEqual(core.execute('{}', root), failure('INVALID_RESPONSE'));
});

test('enum and maximum Unicode code-point length both apply to selected strings', () => {
  const tool = entry();
  tool.view.fields.id = { pointer: '/id', type: 'string', nullable: true, enum: ['', '😀', 'é', '\ud800'], maxLength: 1 };
  const core = load(tool);
  for (const id of ['', '😀', '\ud800', null]) {
    const text = JSON.stringify({ id });
    assert.deepEqual(core.execute('{}', text), output(text));
  }
  for (const id of ['é', 'a']) assert.deepEqual(core.execute('{}', JSON.stringify({ id })), mismatch);
  assert.deepEqual(core.execute('{}', '{}'), mismatch);
  tool.view.fields.id.maxLength = 0;
  assert.deepEqual(load(tool).execute('{}', '{"id":""}'), output('{"id":""}'));
  assert.deepEqual(load(tool).execute('{}', '{"id":"😀"}'), mismatch);
});

test('typed field rules are closed and string constraints cannot appear on other types', () => {
  const field = { pointer: '/id', type: 'string' };
  for (const rule of [
    null, [], {}, { type: 'integer' }, { pointer: '/id' }, { ...field, pointer: '' },
    { ...field, type: 'number' }, { ...field, nullable: null }, { ...field, default: 2 },
    { ...field, type: 'boolean', enum: ['yes'] }, { ...field, type: 'integer', maxLength: 0 },
    ...[null, 'a', [], ['a', 'a'], ['a', 1], [null]].map(values => ({ ...field, enum: values })),
    ...[-1, 1.1, '2', false, 2 ** 53].map(maxLength => ({ ...field, maxLength }))
  ]) {
    const tool = entry();
    tool.view.fields.id = rule;
    invalid(single(tool));
  }
});

test('lists accept empty arrays and preserve input order while sorting each projected row', () => {
  const rows = [row, { ...row, id: 0, state: 'done', meta: { active: null }, extra: 'ok' }];
  const expected = output('[{"active":false,"extra":null,"id":7,"status":"open"},{"active":null,"extra":"ok","id":0,"status":"done"}]');
  for (const [pointer, wrap] of [
    ['', x => x], ['/', x => ({ '': x })], ['/a~1b/~0items', x => ({ 'a/b': { '~items': x }, ignored: 'PRIVATE' })]
  ]) {
    const core = load(records(pointer));
    assert.deepEqual(core.execute('{}', JSON.stringify(wrap(rows))), expected);
    assert.deepEqual(core.execute('{}', JSON.stringify(wrap([]))), output('[]'));
    for (const bad of [null, {}, 0, [row, row, row], [row, null], [row, []], [row, { ...row, id: '7' }]]) {
      assert.deepEqual(core.execute('{}', JSON.stringify(wrap(bad))), mismatch);
    }
  }
});

test('list pointers only walk own object members and JSON errors precede list validation', () => {
  const core = load(records('/results/0'));
  assert.deepEqual(core.execute('{}', '{"results":{"0":[]}}'), output('[]'));
  for (const body of ['[]', 'null', '{}', '{"results":[[]]}', '{"results":{"0":{}}}']) {
    assert.deepEqual(core.execute('{}', body), mismatch);
  }
  for (const body of ['{', '[1,2,3,1e999]', '{"results":{"0":[],"\\u0030":[]}}']) {
    assert.deepEqual(core.execute('{}', body), failure('INVALID_RESPONSE'));
  }
  assert.deepEqual(load(records('/constructor')).execute('{}', '{}'), mismatch);
});

test('list shape, pointer syntax and integer item limits are mandatory', () => {
  for (const list of [
    null, true, [], {}, { pointer: '' }, { maxItems: 1 }, { pointer: '', maxItems: 1, extra: true },
    ...['not/a/pointer', '/~2', 3, null].map(pointer => ({ pointer, maxItems: 1 })),
    ...[0, 1.5, 1001, '1', true, null].map(maxItems => ({ pointer: '', maxItems }))
  ]) {
    const tool = records('');
    tool.view.list = list;
    invalid(single(tool));
  }
  const tool = entry();
  tool.view.list = { pointer: '', maxItems: 1000 };
  tool.view.maxBytes = 20_000;
  const rows = Array.from({ length: 1000 }, (_, id) => ({ id }));
  assert.deepEqual(load(tool).execute('{}', JSON.stringify(rows)), output(JSON.stringify(rows)));
  assert.deepEqual(load(tool).execute('{}', JSON.stringify([...rows, row])), mismatch);
});

test('list budgets include escaped values, brackets and separators, with no partial output', () => {
  const tool = entry();
  tool.view.list = { pointer: '', maxItems: 2 };
  const core = load(tool);
  for (const size of [255, 256, 257]) {
    const rows = [{ id: '😀"\n' }, { id: 0 }];
    rows[0].id += 'a'.repeat(size - Buffer.byteLength(JSON.stringify(rows)));
    const body = JSON.stringify(rows);
    assert.equal(Buffer.byteLength(body), size);
    assert.deepEqual(core.execute('{}', body), size > 256 ? failure('OUTPUT_TOO_LARGE') : output(body));
  }
  const oversized = { id: 'x'.repeat(300) };
  assert.deepEqual(core.execute('{}', JSON.stringify([oversized, {}])), mismatch);
  assert.deepEqual(core.execute('{}', JSON.stringify([oversized, row])), failure('OUTPUT_TOO_LARGE'));
});

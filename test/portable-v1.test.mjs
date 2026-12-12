import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {loadManifest, loadTools} from '../dist/index.js';

const corpus = JSON.parse(readFileSync(new URL('../conformance/core-v1.json', import.meta.url), 'utf8'));
const {cases, manifests} = corpus;
function keys(value, names) {
  assert.deepEqual(Object.keys(value).sort(), [...names].sort());
}
keys(corpus, ['corpusVersion', 'facetVersion', 'manifests', 'cases']);
assert.equal(corpus.corpusVersion, '2');
assert.equal(corpus.facetVersion, '1.0');
assert.ok(Array.isArray(cases) && cases.length > 0);
assert.equal(new Set(cases.map(c => c.id)).size, cases.length, 'duplicate case ID');
assert.deepEqual(new Set(cases.map(c => c.manifest)), new Set(Object.keys(manifests)));

for (const c of cases) test(`portable v1: ${c.id}`, t => {
  const {expected} = c;
  assert.match(c.id, /^[a-z][a-z0-9.-]*$/);
  keys(c, ['id', 'manifest', 'environment', 'expected',
    ...('request' in expected ? ['tool', 'inputJSON', 'responseJSON'] : [])]);
  const text = manifests[c.manifest];
  assert.equal(typeof text, 'string');
  assert.equal(Object.getPrototypeOf(c.environment), Object.prototype);
  assert.ok(Object.values(c.environment).every(v => typeof v === 'string'));
  const env = {...c.environment};
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected fetch'); });
  t.after(() => assert.equal(fetch.mock.callCount(), 0));

  if ('error' in expected) {
    assert.deepEqual(expected, {error: 'INVALID_MANIFEST'});
    for (const load of [loadTools, loadManifest]) {
      assert.throws(() => load(text, env), {message: expected.error});
    }
    return;
  }

  const tools = loadTools(text, env);
  for (const key of Object.keys(env)) delete env[key]; // Use only the credential snapshot.
  if ('descriptors' in expected) {
    keys(expected, ['descriptors', 'single']);
    assert.deepEqual(tools.map(core => core.describeTool()), expected.descriptors);
    assert.equal(typeof expected.single, 'boolean');
    if (expected.single) {
      assert.deepEqual([loadManifest(text, c.environment).describeTool()], expected.descriptors);
    } else {
      assert.throws(() => loadManifest(text, c.environment), {message: 'INVALID_MANIFEST'});
    }
    return;
  }

  assert.equal(typeof c.inputJSON, 'string');
  assert.equal(typeof c.responseJSON, 'string');
  const matches = tools.filter(tool => tool.describeTool().name === c.tool);
  assert.equal(matches.length, 1, 'unknown or ambiguous tool name');
  const request = matches[0].buildRequest(c.inputJSON);
  const result = matches[0].execute(c.inputJSON, c.responseJSON);
  const contentBytes = Buffer.byteLength(result.content[0].text, 'utf8');
  assert.deepEqual({request, result, contentBytes}, expected);
});

// Deterministic, local comparison of cursor pagination in both cores against independently computed results.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {contentBytes, executeHTTP, loadManifest} from '../dist/index.js';

const encode = JSON.stringify;
const cursors = [
  ['abc123', 'abc123'], ['dGVzdA==', 'dGVzdA%3D%3D'], ['a+b/c=', 'a%2Bb%2Fc%3D'], ['v1:2026.01~x', 'v1%3A2026.01~x'],
  ['x'.repeat(256), 'x'.repeat(256)], ['-_.~', '-_.~'], ['0', '0'], ['A:B:C', 'A%3AB%3AC']
];
const invalid = ['', ' ', 'a b', 'a&b=1', 'é', 'a%20b', 'x'.repeat(257), 'a\n', '\\', '?', '#', '😀'];
const modes = 14;

function scenario(variant, mode) {
  const id = variant + '/' + mode;
  const [token, wire] = cursors[variant % cursors.length];
  const bad = invalid[variant % invalid.length];
  const request = {
    method: 'GET', url: 'https://things.example.invalid/{kind}', query: {limit: '{count}'},
    pagination: {pageKey: 'after', hasMore: '/paging/more', cursor: '/paging/next', maxPages: 3}
  };
  const manifest = {
    facetVersion: '1.1', name: 'things', description: 'Read things',
    inputSchema: {type: 'object', properties: {
      kind: {type: 'string', minLength: 1, maxLength: 16}, count: {type: 'integer', minimum: 1, maximum: 9}
    }, required: ['kind', 'count'], additionalProperties: false},
    request, view: {fields: {id: {pointer: '/id', type: 'integer'}}, list: {pointer: '/items', maxItems: 4}, maxBytes: 512}
  };
  const row = n => ({id: 100 * variant + n, secret: 'UNSELECTED'});
  const page = (items, more, next) => ({items, paging: {more, ...(next === undefined ? {} : {next})}});
  const tokens = [token, token.slice(0, -1) + 'z'];
  let sources = [page([row(1), row(2)], true, tokens[0]), page([row(3)], false, null)];
  let code;
  let pages;
  switch (mode) {
    case 0: break;
    case 1: sources = [page([row(1)], true, tokens[0]), page([row(2)], true, tokens[1]), page([row(3)], false)]; break;
    case 2: sources[0] = page([row(1)], true); code = 'VIEW_MISMATCH'; break;
    case 3: sources[0] = page([row(1)], true, variant); code = 'VIEW_MISMATCH'; break;
    case 4: sources[0] = page([row(1)], true, bad); code = 'VIEW_MISMATCH'; break;
    case 5: sources[1] = page([row(3)], false, bad); break;
    case 6: sources = [page([row(1)], true, tokens[0]), page([row(2)], true, tokens[1]), page([row(3)], true, 'c3')];
      code = 'VIEW_MISMATCH'; break;
    case 7: request.pagination.cursor = request.pagination.hasMore; code = 'INVALID_MANIFEST'; break;
    case 8: request.pagination.cursor = '/items'; code = 'INVALID_MANIFEST'; break;
    case 9: request.pagination.cursor = variant % 2 ? 'next' : ''; code = 'INVALID_MANIFEST'; break;
    case 10: pages = [encode(sources[0]), '{"items":[],"items":[]}']; code = 'INVALID_RESPONSE'; break;
    case 11: sources[0].paging.next = null; code = 'VIEW_MISMATCH'; break;
    case 12: request.pagination.cursor = '/paging/~2'; code = 'INVALID_MANIFEST'; break;
    case 13: sources = [page([row(1)], false, token)]; break;
  }
  const fixture = {id, manifest: encode(manifest), input: encode({kind: 'a b', count: 2}), environment: {},
    pages: pages ?? sources.map(x => encode(x))};
  if (code === 'INVALID_MANIFEST') return {fixture, code, expected: {error: code}};
  const base = 'https://things.example.invalid/a%20b?limit=2';
  const headers = {Accept: 'application/json'};
  const selected = sources.flatMap(source => source.items.map(({id: value}) => ({id: value})));
  const text = encode(code ? {error: code} : selected);
  const result = {resultType: 'complete', isError: !!code, content: [{type: 'text', text}]};
  const expected = {request: {method: 'GET', headers, url: base}, result};
  if (!code) {
    expected.requests = sources.map((_, index) => {
      if (index === 0) return {method: 'GET', headers, url: base};
      const carried = sources[index - 1].paging.next;
      return {method: 'GET', headers, url: base + '&after=' + carried.replace(/[^A-Za-z0-9._~-]/g,
        ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'))};
    });
  }
  return {fixture, code, expected, count: Buffer.byteLength(text)};
}

async function evaluate({manifest, input, pages, environment}) {
  let core;
  try { core = loadManifest(manifest, environment); }
  catch (error) {
    if (error.message !== 'INVALID_MANIFEST') throw error;
    return {error: error.message};
  }
  const result = core.executePages(input, pages);
  const value = {request: core.buildRequest(input), result};
  if (!result.isError) {
    const requests = [];
    const wire = await executeHTTP(core, input, async (url, {headers, method, redirect}) => {
      assert.equal(redirect, 'error');
      const body = pages[requests.length];
      requests.push({url, headers, method});
      return {status: 200, text: async () => body};
    });
    assert.deepEqual(wire, result);
    value.requests = requests;
  }
  return value;
}

const cases = Array.from({length: 24 * modes}, (_, i) => scenario(Math.floor(i / modes), i % modes));
const payload = encode(cases.map(c => c.fixture));
const helper = fileURLToPath(new URL('./advanced.py', import.meta.url));
const {python, results} = JSON.parse(execFileSync(process.env.PYTHON || 'python3', ['-I', '-B', helper], {
  input: payload, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 120_000
}));
assert.equal(results.length, cases.length);
const outcomes = {};
for (const [index, {fixture, code, expected, count}] of cases.entries()) {
  try {
    const actual = await evaluate(fixture);
    assert.deepEqual(actual, expected, 'TypeScript differs from expected view or requests');
    assert.deepEqual(results[index], expected, 'Python differs from expected view or requests');
    if (actual.result) assert.equal(contentBytes(actual.result), count);
    outcomes[code ?? 'SUCCESS'] = (outcomes[code ?? 'SUCCESS'] ?? 0) + 1;
  } catch (error) {
    console.error('Cursor comparison failed at variant/scenario', fixture.id);
    throw error;
  }
}
console.log(encode({
  node: process.version, python, cases: cases.length, outcomes,
  corpusSHA256: createHash('sha256').update(payload).digest('hex')
}, null, 2));

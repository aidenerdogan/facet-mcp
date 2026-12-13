import test from 'node:test';
import assert from 'node:assert/strict';
import {executeHTTP, loadManifest, loadTools} from '../dist/index.js';
import {diffPolicies, inspectPolicy} from '../dist/review.js';

const policy = (change = () => {}) => {
  const value = {
    facetVersion:'1.1', name:'things', description:'Read things',
    inputSchema:{type:'object', properties:{kind:{type:'string', minLength:1, maxLength:16}}, required:['kind'],
      additionalProperties:false},
    request:{method:'GET', url:'https://things.example.invalid/{kind}',
      pagination:{pageKey:'after', hasMore:'/paging/more', cursor:'/paging/next', maxPages:3}},
    view:{fields:{id:{pointer:'/id', type:'integer'}}, list:{pointer:'/items', maxItems:4}, maxBytes:512}
  };
  change(value);
  return JSON.stringify(value);
};
const page = (ids, more, next) => JSON.stringify({items:ids.map(id => ({id, secret:'UNSELECTED'})),
  paging:{more, ...(next === undefined ? {} : {next})}});

function transport(bodies) {
  const urls = [];
  return {urls, fn:async url => { urls.push(url); return {status:200, text:async () => bodies[urls.length - 1]}; }};
}
const run = async (bodies, text = policy()) => {
  const t = transport(bodies);
  return {result:await executeHTTP(loadManifest(text), '{"kind":"a"}', t.fn), urls:t.urls};
};

test('the first request carries no page parameter and each continuation carries the previous cursor', async () => {
  const {result, urls} = await run([page([1,2], true, 'a+b/c='), page([3], true, 'v1:2'), page([4], false)]);
  assert.equal(result.content[0].text, '[{"id":1},{"id":2},{"id":3},{"id":4}]');
  assert.deepEqual(urls, [
    'https://things.example.invalid/a',
    'https://things.example.invalid/a?after=a%2Bb%2Fc%3D',
    'https://things.example.invalid/a?after=v1%3A2'
  ]);
  assert.ok(!JSON.stringify(result).includes('UNSELECTED'));
});

test('a cursor that is missing, mistyped or outside the token set rejects the whole call', async () => {
  const bad = [undefined, null, 7, true, '', ' ', 'a b', 'a&b', 'é', 'a%20', 'x'.repeat(257), ['a'], {a:1}];
  for (const value of bad) {
    const {result, urls} = await run([page([1], true, value), page([2], false)]);
    assert.equal(result.content[0].text, '{"error":"VIEW_MISMATCH"}', JSON.stringify(value));
    assert.equal(urls.length, 1);
  }
  const {result} = await run([page([1], true, 'x'.repeat(256)), page([2], false)]);
  assert.equal(result.isError, false);
});

test('the cursor is ignored once there are no more pages, and a stuck cursor still hits the page cap', async () => {
  const last = await run([page([1], true, 'a'), page([2], false, '??? not a token')]);
  assert.equal(last.result.isError, false);
  const loop = await run(Array.from({length:3}, () => page([1], true, 'same')));
  assert.equal(loop.result.content[0].text, '{"error":"VIEW_MISMATCH"}');
  assert.equal(loop.urls.length, 3);
});

test('a bad later page fails the call and no cursor reaches the caller', async () => {
  const {result} = await run([page([1], true, 'SECRET_CURSOR_SENTINEL'), '{"items":[],"items":[]}']);
  assert.equal(result.content[0].text, '{"error":"INVALID_RESPONSE"}');
  assert.ok(!JSON.stringify(result).includes('SENTINEL'));
  const [tool] = loadTools(policy());
  assert.ok(!JSON.stringify(tool.describeTool()).includes('after'));
});

test('cursor policies must name a distinct pointer', () => {
  for (const change of [
    p => { p.request.pagination.cursor = p.request.pagination.hasMore; },
    p => { p.request.pagination.cursor = '/items'; },
    p => { p.request.pagination.cursor = 'next'; },
    p => { p.request.pagination.cursor = ''; },
    p => { p.request.pagination.cursor = '/a~2'; },
    p => { p.request.pagination.cursor = 5; },
    p => { p.facetVersion = '1.0'; }
  ]) assert.throws(() => loadManifest(policy(change)), /^Error: INVALID_MANIFEST$/);
});

test('inspection reports a cursor and a diff requires review when it changes', () => {
  const inspected = inspectPolicy(policy()).tools[0];
  assert.deepEqual(inspected.pagination, {maxPages:3, cursor:true});
  const numbered = policy(p => { delete p.request.pagination.cursor; });
  assert.deepEqual(inspectPolicy(numbered).tools[0].pagination, {maxPages:3});
  for (const [before, after] of [[numbered, policy()], [policy(), numbered],
    [policy(), policy(p => { p.request.pagination.cursor = '/paging/other'; })]]) {
    const report = diffPolicies(before, after);
    assert.equal(report.reviewRequired, true);
    assert.ok(report.changes.some(change => change.code === 'PAGINATION_CHANGED'));
  }
});

test('offline replay applies the same cursor rules', () => {
  const core = loadManifest(policy());
  assert.equal(core.executePages('{"kind":"a"}', [page([1], true, 'ok'), page([2], false)]).isError, false);
  assert.equal(core.executePages('{"kind":"a"}', [page([1], true), page([2], false)]).content[0].text,
    '{"error":"VIEW_MISMATCH"}');
});

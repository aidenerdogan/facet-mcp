import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Client, StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {loadManifest} from '../dist/index.js';
import {createFacetHttpHandler, loadLimits} from '../dist/server.js';

const endpoint = 'https://mcp.example.test:8443/mcp';
const authority = new URL(endpoint).host;
const fixture = JSON.parse(readFileSync(new URL('../fixtures/github.json', import.meta.url)));
const core = loadManifest(JSON.stringify(fixture.manifest), {GITHUB_TOKEN:'CREDENTIAL_SENTINEL'});
const upstream = () => ({status:200, text:async () => JSON.stringify(fixture.response)});

function handlerFor(t, transport, options) {
  const handler = createFacetHttpHandler([core], transport, {
    endpoint, authorize:headers => headers.has('x-caller'), ...options
  });
  t.after(() => handler.close());
  return handler;
}

async function clientFor(t, handler, caller) {
  const client = new Client({name:'partition-test', version:'1'}, {versionNegotiation:{mode:{pin:'2026-07-28'}}});
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    fetch(url, init) {
      const request = new Request(url, init);
      request.headers.set('host', authority);
      request.headers.set('x-caller', caller);
      return handler.fetch(request);
    }
  });
  t.after(() => client.close());
  await client.connect(transport);
  return () => client.callTool({name:fixture.manifest.name, arguments:fixture.input});
}

const busy = result => result.content[0].text === '{"error":"BUSY"}';

test('limits accept caller ceilings that can only lower the defaults', () => {
  assert.equal(loadLimits('{"callerMaxConcurrent":2,"callerCallsPerMinute":10}').callerMaxConcurrent, 2);
  for (const bad of ['{"callerMaxConcurrent":5}', '{"callerCallsPerMinute":61}', '{"callerMaxConcurrent":0}']) {
    assert.throws(() => loadLimits(bad), /^Error: INVALID_LIMITS$/);
  }
});

test('one caller at its concurrency ceiling does not block another caller', {timeout:5000}, async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let calls = 0;
  const handler = handlerFor(t, async () => {
    if (++calls === 1) { entered.resolve(); await release.promise; }
    return upstream();
  }, {partition:headers => headers.get('x-caller'), limitsJSON:'{"callerMaxConcurrent":1}'});
  const a = await clientFor(t, handler, 'a'), b = await clientFor(t, handler, 'b');
  const first = a();
  await entered.promise;
  assert.ok(busy(await a()));
  assert.equal((await b()).isError, false);
  release.resolve();
  assert.equal((await first).isError, false);
  assert.equal((await a()).isError, false);
});

test('one caller at its rolling ceiling does not consume another caller\'s calls', {timeout:5000}, async t => {
  const handler = handlerFor(t, async () => upstream(), {
    partition:headers => headers.get('x-caller'), limitsJSON:'{"callerCallsPerMinute":1}'
  });
  const a = await clientFor(t, handler, 'a'), b = await clientFor(t, handler, 'b');
  assert.equal((await a()).isError, false);
  assert.ok(busy(await a()));
  assert.equal((await b()).isError, false);
  assert.ok(busy(await b()));
});

test('server-wide limits still cap the sum of all callers', {timeout:5000}, async t => {
  const handler = handlerFor(t, async () => upstream(), {
    partition:headers => headers.get('x-caller'), limitsJSON:'{"callsPerMinute":2}'
  });
  const a = await clientFor(t, handler, 'a'), b = await clientFor(t, handler, 'b');
  assert.equal((await a()).isError, false);
  assert.equal((await b()).isError, false);
  assert.ok(busy(await a()));
});

test('without a partition the caller ceilings are inert', {timeout:5000}, async t => {
  const handler = handlerFor(t, async () => upstream(), {limitsJSON:'{"callerCallsPerMinute":1}'});
  const a = await clientFor(t, handler, 'a');
  assert.equal((await a()).isError, false);
  assert.equal((await a()).isError, false);
});

test('a failing, empty or oversized partition rejects the request before any work', async t => {
  let calls = 0;
  for (const partition of [() => {throw new Error('SENTINEL');}, () => '', () => 'x'.repeat(257), () => 7,
    async () => Promise.reject(new Error('SENTINEL'))]) {
    const handler = handlerFor(t, async () => { calls++; return upstream(); }, {partition});
    const response = await handler.fetch(new Request(endpoint, {method:'POST', body:'{}', headers:{
      host:authority, 'x-caller':'a', 'Content-Type':'application/json', Accept:'application/json, text/event-stream'
    }}));
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  assert.equal(calls, 0);
});

test('a partition option must be a function', () => {
  assert.throws(() => createFacetHttpHandler([core], upstream, {
    endpoint, authorize:() => true, partition:'x-caller'
  }), /^Error: INVALID_HTTP_OPTIONS$/);
});

test('caller buckets are created once, evict only idle callers, and refuse growth past the cap', async () => {
  const {callerBuckets} = await import('../dist/mcp.js');
  const resolve = callerBuckets(3);
  assert.equal(resolve(undefined), undefined);
  const [a, b, c] = ['a', 'b', 'c'].map(resolve);
  assert.equal(resolve('a'), a);
  a.active = 1;                      // in flight
  b.starts.push(performance.now());  // recently started
  c.starts.push(performance.now());
  assert.equal(resolve('d'), null, 'a, b and c are all busy or recent, so nothing can be evicted');
  c.starts.length = 0;               // c is now idle
  const d = resolve('d');
  assert.ok(d && d !== a && d !== b && d !== c);
  assert.equal(resolve('a'), a, 'a bucket with a call in flight survives eviction');
  assert.equal(resolve('b'), b, 'a recently active bucket survives eviction');
  assert.notEqual(resolve('c'), c, 'the idle bucket was forgotten and starts fresh');
});

test('partition is captured at setup and a pending identity cannot outlive the request', {timeout:5000}, async () => {
  for (const stop of ['abort','close']) {
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    const options = {endpoint, authorize:()=>true, partition:async () => {
      entered.resolve(); await resume.promise; return 'tenant';
    }};
    const handler = createFacetHttpHandler([core], upstream, options);
    delete options.partition;
    const controller = new AbortController();
    const pending = handler.fetch(new Request(endpoint,{method:'POST', signal:controller.signal,
      headers:{host:authority},body:'{}'}));
    await entered.promise;
    if (stop==='abort') controller.abort();
    else await handler.close();
    resume.resolve();
    assert.equal((await pending).status,stop==='abort'?499:503);
    if (stop==='abort') await handler.close();
  }
});

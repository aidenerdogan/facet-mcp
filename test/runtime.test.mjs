import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Client} from '@modelcontextprotocol/client';
import {InMemoryTransport} from '@modelcontextprotocol/server';
import {executeHTTP, loadManifest} from '../dist/index.js';
import {createFacetServer} from '../dist/mcp.js';
import {nativeFetchTransport} from '../dist/runtime.js';

const fixtures = ['gitlab', 'github'].map(name =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url))));
const tools = fixtures.map(f => loadManifest(JSON.stringify(f.manifest), {GITHUB_TOKEN:'TOKEN_SENTINEL'}));
const run = (transport, signal) => executeHTTP(tools[0], JSON.stringify(fixtures[0].input), transport, signal);
const failure = code => ({isError:true, content:[{type:'text', text:JSON.stringify({error:code})}]});
const upstreamError = {resultType:'complete', ...failure('UPSTREAM_ERROR')};
const maxBytes = 2 * 1024 * 1024;
const never = () => new Promise(() => {});

function padded(size) {
  const value = {...fixtures[0].response, name:'café', private:''};
  value.private = 'x'.repeat(size - Buffer.byteLength(JSON.stringify(value)));
  return JSON.stringify(value);
}

test('native streaming accepts exactly 2 MiB, including a split BOM and multibyte code point', async t => {
  const body = padded(maxBytes - 3);
  const bytes = Buffer.from('\ufeff' + body);
  const split = bytes.indexOf('é') + 1;
  assert.equal(bytes.length, maxBytes);
  const stream = new ReadableStream({
    start(controller) {
      for (const part of [bytes.subarray(0, 2), bytes.subarray(2, split), bytes.subarray(split)]) {
        controller.enqueue(part);
      }
      controller.close();
    }
  });
  t.mock.method(globalThis, 'fetch', async () => new Response(stream));
  const result = await run(nativeFetchTransport);
  assert.equal(result.isError, false);
  assert.equal(result.content[0].text, '{"description":null,"name":"café","namespace":"team","visibility":"public"}');
  assert.equal(stream.locked, false);
});

test('native streaming stops at the first excess byte regardless of declared length', async t => {
  let pulls = 0, cancels = 0;
  const stream = new ReadableStream({
    pull(controller) {
      pulls++;
      if (pulls === 1) controller.enqueue(Buffer.from(padded(maxBytes)));
      else if (pulls === 2) controller.enqueue(Buffer.from(' '));
      else controller.error(new Error('READ_PAST_LIMIT_SENTINEL'));
    },
    cancel() { cancels++; }
  }, {highWaterMark:0});
  t.mock.method(globalThis, 'fetch', async () =>
    new Response(stream, {headers:{'Content-Length':'5', 'Content-Encoding':'gzip'}}));
  assert.deepEqual(await run(nativeFetchTransport), upstreamError);
  assert.equal(pulls, 2);
  assert.equal(cancels, 1);
  assert.equal(stream.locked, false);
});

test('text-only transport limit counts UTF-8 bytes, including excluded values', async () => {
  const body = padded(maxBytes);
  const transport = text => async () => ({status:200, text:async () => text});
  assert.equal((await run(transport(body))).isError, false);
  const overflow = body.replace('xx', 'xé');
  assert.equal(overflow.length, body.length);
  assert.equal(Buffer.byteLength(overflow), maxBytes + 1);
  assert.deepEqual(await run(transport(overflow)), upstreamError);
});

test('replacement characters cannot expand decoded text past the byte limit', async t => {
  const bytes = Buffer.from(padded(maxBytes));
  bytes[bytes.indexOf('xx')] = 0xff;
  assert.equal(Buffer.byteLength(new TextDecoder().decode(bytes)), maxBytes + 2);
  t.mock.method(globalThis, 'fetch', async () => new Response(bytes));
  assert.deepEqual(await run(nativeFetchTransport), upstreamError);
});

test('a continuously ready stream cannot starve the deadline timer', async t => {
  let now = 0, pulls = 0, cancels = 0;
  t.mock.method(performance, 'now', () => now);
  const stream = new ReadableStream({
    pull(controller) {
      if (++pulls > 2) return controller.error(new Error('LATE_READ_SENTINEL'));
      now += 5_000;
      controller.enqueue(Buffer.from(' '));
    },
    cancel() { cancels++; }
  }, {highWaterMark:0});
  t.mock.method(globalThis, 'fetch', async () => new Response(stream));
  assert.deepEqual(await run(nativeFetchTransport), upstreamError);
  assert.equal(pulls, 2);
  assert.equal(cancels, 1);
});

test('rejected status and redirect cancel native bodies without pulling them', async t => {
  let pulls = 0, cancels = 0;
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    const stream = new ReadableStream({
      pull() { pulls++; },
      cancel() { cancels++; }
    }, {highWaterMark:0});
    const response = new Response(stream, {status:cancels === 0 ? 503 : 200});
    Object.defineProperty(response, 'redirected', {value:cancels !== 0});
    return response;
  });
  for (let i = 0; i < 2; i++) assert.deepEqual(await run(nativeFetchTransport), upstreamError);
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(pulls, 0);
  assert.equal(cancels, 2);
});

test('cleanup cannot expose a failure or delay the error result', {timeout:2000}, async () => {
  const fail = () => { throw new Error('CLEANUP_SENTINEL'); };
  for (const cancel of [fail, async () => fail(), never]) {
    assert.deepEqual(await run(async () => ({status:500, cancel, text:fail})), upstreamError);
  }
  assert.deepEqual(await run(async () => ({status:500, get cancel() { return fail(); }})), upstreamError);
});

test('10s deadline aborts a stalled transport and discards its late response', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const headers = Promise.withResolvers();
  let signal, cancels = 0, reads = 0;
  const result = run((_url, init) => {
    signal = init.signal;
    return headers.promise;
  });
  t.mock.timers.tick(9_999);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(signal.aborted, true);
  assert.deepEqual(await result, upstreamError);
  headers.resolve({status:200, text() { reads++; }, cancel() { cancels++; }});
  await headers.promise;
  assert.equal(reads, 0);
  assert.equal(cancels, 1);
});

test('the same deadline covers headers and a stalled native reader', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const headers = Promise.withResolvers(), reading = Promise.withResolvers();
  let signal, cancels = 0;
  const stream = new ReadableStream({
    pull() { reading.resolve(); },
    cancel() { cancels++; }
  }, {highWaterMark:0});
  t.mock.method(globalThis, 'fetch', (_url, init) => {
    signal = init.signal;
    return headers.promise;
  });
  const result = run(nativeFetchTransport);
  t.mock.timers.tick(9_999);
  headers.resolve(new Response(stream));
  await reading.promise;
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(signal.aborted, true);
  assert.deepEqual(await result, upstreamError);
  assert.equal(cancels, 1);
  assert.equal(stream.locked, false);
});

test('caller cancellation prevents new work and interrupts uncooperative text reads', async () => {
  let calls = 0, cancels = 0;
  const reading = Promise.withResolvers(), controller = new AbortController();
  const send = async (_url, {signal}) => {
    calls++;
    return {status:200, text() { reading.resolve(signal); return never(); }, cancel() { cancels++; }};
  };
  const pending = run(send, controller.signal);
  const signal = await reading.promise;
  controller.abort(new Error('CANCEL_SENTINEL'));
  assert.equal(signal.aborted, true);
  assert.deepEqual(await pending, upstreamError);
  assert.deepEqual(await run(send, controller.signal), upstreamError);
  assert.equal(calls, 1);
  assert.equal(cancels, 1);
});

// One connected SDK server instance lets us exercise shared admission across
// multiple tools and requests without involving a clock or network service.
async function connect(t, send) {
  const registry = [...tools];
  const server = createFacetServer(registry, send, {legacy:true});
  registry.length = 0;
  const [local, remote] = InMemoryTransport.createLinkedPair();
  const client = new Client({name:'facetsieve-admission', version:'1'}, {versionNegotiation:{mode:'legacy'}});
  t.after(async () => {
    await client.close();
    await server.close();
  });
  await server.connect(remote);
  await client.connect(local);
  assert.deepEqual((await client.listTools()).tools, tools.map(tool => tool.describeTool()));
  return (index, options, args = fixtures[index].input) =>
    client.callTool({name:fixtures[index].manifest.name, arguments:args}, options);
}

function success(url) {
  const fixture = fixtures[url.startsWith('https://gitlab.com/') ? 0 : 1];
  return {status:200, text:async () => JSON.stringify(fixture.response)};
}

test('tool dispatch scopes request credentials and output fields to the named policy', async t => {
  const requests = [];
  const call = await connect(t, async (url, {headers}) => {
    requests.push({url, headers});
    return success(url);
  });
  for (const index of [0, 1, 0]) {
    const fixture = fixtures[index];
    const request = tools[index].buildRequest(JSON.stringify(fixture.input));
    const result = await call(index);
    assert.equal(result.isError, false);
    assert.deepEqual(JSON.parse(result.content[0].text), fixture.expected);
    assert.ok(!JSON.stringify(result).includes('SENTINEL'));
    assert.deepEqual(requests.pop(), {url:request.url, headers:request.headers});
    assert.equal(request.headers.Authorization, index === 1 ? 'Bearer TOKEN_SENTINEL' : undefined);
  }
});

test('four active calls share capacity across tools and release it after errors', {timeout:5000}, async t => {
  const gates = Array.from({length:4}, () => Promise.withResolvers());
  const full = Promise.withResolvers();
  let requests = 0;
  const call = await connect(t, async url => {
    const gate = gates[requests++];
    if (!gate) return success(url);
    return {status:200, async text() {
      if (requests === 4) full.resolve();
      await gate.promise;
      return success(url).text();
    }};
  });
  const pending = gates.map((_, i) => call(i % 2));
  await full.promise;
  assert.deepEqual(await call(1), failure('BUSY'));
  assert.equal(requests, 4);
  gates[0].reject(new Error('BODY_SENTINEL'));
  assert.deepEqual(await pending[0], failure('UPSTREAM_ERROR'));
  assert.equal((await call(1)).isError, false);
  for (const gate of gates.slice(1)) gate.resolve();
  for (const result of await Promise.all(pending.slice(1))) assert.equal(result.isError, false);
  assert.equal(requests, 5);
});

test('SDK cancellation reaches the in-flight transport', {timeout:5000}, async t => {
  const started = Promise.withResolvers(), aborted = Promise.withResolvers();
  const call = await connect(t, async (_url, {signal}) => {
    signal.addEventListener('abort', aborted.resolve, {once:true});
    started.resolve();
    return never();
  });
  const controller = new AbortController();
  const pending = call(1, {signal:controller.signal});
  await started.promise;
  controller.abort();
  await assert.rejects(pending);
  await aborted.promise;
});

test('60 starts per rolling minute include invalid inputs and are isolated per server', {timeout:5000}, async t => {
  let now = 0, requests = 0;
  t.mock.method(performance, 'now', () => now);
  const send = async url => { requests++; return success(url); };
  const call = await connect(t, send);
  assert.deepEqual(await call(1, undefined, {}), failure('INVALID_INPUT'));
  now = 4_000;
  for (let i = 0; i < 59; i++) assert.equal((await call(i % 2)).isError, false);
  now = 59_999;
  assert.deepEqual(await call(0), failure('BUSY'));
  assert.deepEqual(await call(1), failure('BUSY'));
  assert.equal(requests, 59);
  const other = await connect(t, send);
  assert.equal((await other(1)).isError, false);
  now = 60_000;
  assert.equal((await call(1)).isError, false);
  assert.deepEqual(await call(0), failure('BUSY'));
  now = 64_000;
  for (let i = 0; i < 59; i++) assert.equal((await call(i % 2)).isError, false);
  assert.deepEqual(await call(0), failure('BUSY'));
  assert.equal(requests, 120);
});

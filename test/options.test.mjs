import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Client} from '@modelcontextprotocol/client';
import {InMemoryTransport} from '@modelcontextprotocol/server';
import {executeHTTP,loadTools} from '../dist/index.js';
import {createFacetServer,nativeFetchTransport,loadLimits} from '../dist/server.js';

const [, tool] = loadTools(readFileSync(new URL('../examples/github.json',import.meta.url),'utf8'));

async function session(t, limits, send, onMetric) {
  const server = createFacetServer(tool,send,{legacy:true,limitsJSON:JSON.stringify(limits),onMetric});
  const [local,remote] = InMemoryTransport.createLinkedPair();
  const client = new Client({name:'test', version:'1'},{versionNegotiation:{mode:'legacy'}});
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(remote);
  await client.connect(local);
  return async () => (await client.callTool({name:'open_pulls', arguments:{count:1}})).content[0].text;
}

test('server limits are closed, bounded, positive and immutable',()=>{
  assert.ok(Object.isFrozen(loadLimits()));
  for (const invalid of ['{}[]','[]','{"maxConcurrent":1,"maxConcurrent":1}','{"unknown":1}',
    '{"timeoutMs":0}','{"callsPerMinute":61}','{"maxResponseBytes":2097153}',
    '{"maxConcurrent":5}','{"maxSessionBytes":1.25}','{"timeoutMs":10001}']) {
    assert.throws(()=>loadLimits(invalid),/^Error: INVALID_LIMITS$/);
  }
});

test('session budget follows completion order, counts UTF-8, never overspends under concurrency', {timeout:5000},async t=>{
  const body = '[{"author":"é","number":1,"title":"Happy"}]';
  const payload = '[{"user":{"login":"é"},"number":1,"title":"Happy","hidden":"SENTINEL"}]';
  const metrics = [], first = Promise.withResolvers(), ready = Promise.withResolvers();
  let starts=0;
  const call = await session(t,{maxSessionBytes:Buffer.byteLength(body)},async ()=>{
    if (++starts === 1) { ready.resolve(); await first.promise; }
    return {status:200,text:async()=>payload};
  },async m=>{metrics.push(m);throw new Error('SENTINEL');});
  const pending=call();
  await ready.promise;
  assert.equal(await call(),body);
  first.resolve();
  assert.equal(await pending,'{"error":"OUTPUT_TOO_LARGE"}');
  assert.equal(await call(),'{"error":"BUSY"}');
  assert.equal(starts,2);
  assert.deepEqual(metrics.map(m=>m.outcome),['success','budget','budget']);
  assert.equal(metrics[0].outputBytes,Buffer.byteLength(body));
  for (const metric of metrics) assert.deepEqual(Object.keys(metric).sort(),['durationMs','outcome','outputBytes']);
});

test('lower HTTP limits apply to byte streams and timers',async t=>{
  const limits = loadLimits('{"maxResponseBytes":2,"timeoutMs":100}');
  const run = transport=>executeHTTP(tool,'{"count":1}',transport,undefined,limits);
  let body = '[]';
  t.mock.method(globalThis,'fetch',async (_,opts)=>{
    assert.ok(!('maxResponseBytes' in opts || 'timeoutMs' in opts));
    return new Response(body);
  });
  assert.equal((await run(nativeFetchTransport)).isError,false);
  body = '[] ';
  assert.equal((await run(nativeFetchTransport)).content[0].text,'{"error":"UPSTREAM_ERROR"}');
  t.mock.timers.enable({apis:['setTimeout']});
  let signal;
  const pending=run(async (_,opts)=>{signal=opts.signal;return new Promise(()=>{});});
  t.mock.timers.tick(100);
  assert.ok(signal.aborted);
  assert.equal((await pending).content[0].text,'{"error":"UPSTREAM_ERROR"}');
});

test('lower concurrency and rate ceilings cannot be bypassed by a failing metrics sink', {timeout:5000},async t=>{
  const entered=Promise.withResolvers(), release=Promise.withResolvers();
  let starts=0;
  const call=await session(t,{maxConcurrent:1,callsPerMinute:2},async ()=>{
    starts++;entered.resolve();await release.promise;
    return {status:200,text:async()=>'[]'};
  },()=>{throw new Error('METRIC_SENTINEL');});
  const pending=call();
  await entered.promise;
  assert.equal(await call(),'{"error":"BUSY"}');
  release.resolve();
  assert.equal(await pending,'[]');
  assert.equal(await call(),'[]');
  assert.equal(await call(),'{"error":"BUSY"}');
  assert.equal(starts,2);
});

test('serve accepts a valid limits file and rejects malformed options before startup',async()=>{
  const {spawnSync} = await import('node:child_process');
  for (const [options,status] of [
    [['--limits','examples/limits.json'],0],
    [['--modern-only','--limits','examples/limits.json'],0],
    [['--limits','examples/github.json'],1],
    [['--limits'],1],
    [['--limits','examples/limits.json','extra'],1]
  ]) {
    const result = spawnSync(process.execPath,['dist/main.js','serve','examples/github.json',...options],
      {cwd:new URL('../',import.meta.url),timeout:5000,encoding:'utf8',env:{}});
    assert.ifError(result.error);
    assert.equal(result.status,status);
    assert.equal(result.stdout,'');
    assert.equal(result.stderr,status ? 'STARTUP_ERROR\n' : '');
  }
});

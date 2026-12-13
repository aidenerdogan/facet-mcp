import assert from 'node:assert/strict';
import test from 'node:test';
import {Client} from '@modelcontextprotocol/client';
import {InMemoryTransport} from '@modelcontextprotocol/server';
import {loadManifest} from '@aidenerdogan/facetsieve';
import {createFacetServer} from '@aidenerdogan/facetsieve/server';
import {createFacetMetrics} from '@aidenerdogan/facetsieve/server';

test('metrics count each outcome, use inclusive cumulative bounds and return independent snapshots', () => {
  const {onMetric, snapshot, prometheus} = createFacetMetrics();
  const initial = snapshot();
  assert.equal(initial.durationMs.count,0);
  const emptySeries = prometheus().split('\n').filter(line => line && line[0] !== '#');
  assert.equal(emptySeries.length,23);
  for (const line of emptySeries) assert.match(line,/ 0$/);

  for (const [outcome,durationMs,outputBytes] of [
    ['success',0,40], ['success',1,10], ['busy',5,8], ['error',6,20], ['budget',10000,9], ['error',10001,20]
  ]) onMetric({outcome,durationMs,outputBytes});
  const current = snapshot();
  assert.deepEqual(current.calls,{success:2,error:2,busy:1,budget:1});
  assert.deepEqual(current.outputBytes,{success:50,error:40,busy:8,budget:9});
  assert.deepEqual(current.durationMs,{
    count:6,sum:20013,
    buckets:[1,5,10,25,50,100,250,500,1000,2500,5000,10000].map(le => ({
      le,count:le === 1 ? 2 : le === 5 ? 3 : le === 10000 ? 5 : 4
    }))
  });
  const expected = structuredClone(current);
  current.calls.busy = 99;
  current.outputBytes.error = 99;
  current.durationMs.buckets[0].le = 999;
  assert.deepEqual(snapshot(),expected);
  assert.deepEqual(createFacetMetrics().snapshot(),initial);

  const text = prometheus();
  assert.ok(text.endsWith('\n'));
  assert.match(text, /^# TYPE facetsieve_calls_total counter$/m);
  assert.match(text, /^# TYPE facetsieve_output_bytes_total counter$/m);
  assert.match(text, /^# TYPE facetsieve_call_duration_seconds histogram$/m);
  const lines = text.split('\n').filter(line => line && line[0] !== '#');
  const series = rows => rows.map(row => row.split(' ')[0]);
  assert.deepEqual(series(lines),series(emptySeries));
  assert.ok(lines.includes('facetsieve_calls_total{outcome="success"} 2'));
  assert.ok(lines.includes('facetsieve_output_bytes_total{outcome="error"} 40'));
  assert.ok(lines.includes('facetsieve_call_duration_seconds_bucket{le="0.005"} 3'));
  assert.ok(lines.includes('facetsieve_call_duration_seconds_bucket{le="+Inf"} 6'));
  assert.ok(lines.includes('facetsieve_call_duration_seconds_sum 20.013'));
  assert.ok(lines.includes('facetsieve_call_duration_seconds_count 6'));
});

test('collector ignores invalid measurements without recording arbitrary fields or labels', () => {
  const metrics = createFacetMetrics();
  const empty = metrics.prometheus();
  const valid = {outcome:'success',durationMs:3,outputBytes:12};
  for (const bad of [null,undefined,{},'SENTINEL',
    ...['__proto__','toString','failure','"}\nSENTINEL 10',{}].map(outcome => ({...valid,outcome})),
    ...[-1,1.2,NaN,Infinity,2 ** 53,'123',null].flatMap(x => [
      {...valid,durationMs:x},{...valid,outputBytes:x}
    ])
  ]) metrics.onMetric(bad);
  assert.equal(metrics.prometheus(),empty);
  for (let i=0; i<10000; i++) metrics.onMetric({...valid,tool:'SENTINEL'+i,headers:{token:'SENTINEL'}});
  assert.equal(metrics.snapshot().calls.success,10000);
  assert.doesNotMatch(JSON.stringify(metrics.snapshot())+metrics.prometheus(),/SENTINEL/);
  assert.ok(metrics.prometheus().length < 2048);
});

test('byte and time sums saturate at the safe integer ceiling', () => {
  const metrics = createFacetMetrics();
  const max = Number.MAX_SAFE_INTEGER;
  for (const x of [max-3,4,1]) metrics.onMetric({outcome:'success',durationMs:x,outputBytes:x});
  assert.equal(metrics.snapshot().outputBytes.success,max);
  assert.equal(metrics.snapshot().durationMs.sum,max);
  assert.equal(metrics.snapshot().durationMs.count,3);
});

test('real MCP calls count structured UTF-8 copies, error bytes and both kinds of admission rejection',
  {timeout:5000}, async t => {
    const metrics = createFacetMetrics();
    const manifest = {
      facetVersion:'1.1', name:'SENTINEL_tool', description:'SENTINEL',
      inputSchema:{type:'object',properties:{},required:[],additionalProperties:false},
      request:{method:'GET',url:'https://example.org/SENTINEL',apiKeyEnv:'SENTINEL_KEY'},
      view:{fields:{label:'/value'},structured:true,maxBytes:256}
    };
    const core = loadManifest(JSON.stringify(manifest),{SENTINEL_KEY:'SENTINEL.secret'});
    const content = '{"label":"éSENTINEL"}';
    const bytes = 2 * Buffer.byteLength(content);
    let requests = 0;
    const server = createFacetServer(core, async () => {
      requests++;
      return {status:200,text:async ()=>'{"value":"éSENTINEL","other":"SENTINEL"}'};
    }, {
      legacy:true,onMetric:metrics.onMetric,
      limitsJSON:JSON.stringify({callsPerMinute:3,maxSessionBytes:bytes + 2})
    });
    const client = new Client({name:'test',version:'1'},{versionNegotiation:{mode:'legacy'}});
    const [local,remote] = InMemoryTransport.createLinkedPair();
    t.after(async () => { await client.close(); await server.close(); });
    await server.connect(remote);
    await client.connect(local);
    await client.listTools();
    assert.equal(metrics.snapshot().durationMs.count,0);
    const call = args => client.callTool({name:manifest.name,arguments:args});
    const result = await call({});
    assert.equal(result.content[0].text,content);
    assert.deepEqual(result.structuredContent,JSON.parse(content));
    const invalid = await call({SENTINEL:1}), overflow = await call({}), busy = await call({});
    assert.equal(invalid.content[0].text,'{"error":"INVALID_INPUT"}');
    assert.equal(overflow.content[0].text,'{"error":"OUTPUT_TOO_LARGE"}');
    assert.equal(busy.content[0].text,'{"error":"BUSY"}');
    assert.equal(requests,2);
    const summary = metrics.snapshot();
    assert.deepEqual(summary.calls,{success:1,error:1,budget:1,busy:1});
    assert.deepEqual(summary.outputBytes,{
      success:bytes, error:Buffer.byteLength(invalid.content[0].text),
      budget:Buffer.byteLength(overflow.content[0].text), busy:Buffer.byteLength(busy.content[0].text)
    });
    assert.equal(summary.durationMs.count,4);
    assert.doesNotMatch(metrics.prometheus()+JSON.stringify(summary),/SENTINEL/);
  });

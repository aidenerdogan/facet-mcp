import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {inspectProxyPolicy} from '../dist/proxy.js';

const main = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const upstream = fileURLToPath(new URL('./fixtures/proxy-upstream.mjs', import.meta.url));
const fields = {name:{pointer:'/profile/name', type:'string'}};
const lookup = {
  name:'lookup', description:'Get a public display name.',
  inputSchema:{
    type:'object',
    properties:{id:{type:'integer', minimum:1, maximum:20}, q:{type:'string', minLength:0, maxLength:8}},
    required:['id'], additionalProperties:false
  },
  view:{fields, maxBytes:256}
};
const search = {
  name:'search', description:'List public names.',
  inputSchema:{type:'object', properties:{}, required:[], additionalProperties:false},
  view:{list:{pointer:'', maxItems:2}, fields, maxBytes:256}
};
const policy = {proxyVersion:'1.0', tools:[lookup, search]};
const identity = {'io.modelcontextprotocol/serverInfo':{name:'facetsieve', version:'1.4.2'}};
const result = (text, isError = false) => ({isError, content:[{type:'text', text}]});
const failure = code => result(JSON.stringify({error:code}), true);
const projected = result('{"name":"Ada"}');

function scratch(text) {
  const dir = mkdtempSync(join(tmpdir(), 'facetsieve-proxy-'));
  const cleanup = () => rmSync(dir, {recursive:true, force:true});
  const file = join(dir, 'policy.json'), log = join(dir, 'calls.jsonl');
  writeFileSync(file, text);
  // The child may have opened the file but not finished appending a record.
  const audit = () => existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(0,-1).map(JSON.parse) : [];
  return {file, log, audit, cleanup};
}

test('proxy policy is a closed, bounded offline allowlist', () => {
  assert.deepEqual(inspectProxyPolicy(JSON.stringify(policy)), policy.tools);
  for (const bad of [
    {...policy, command:'SECRET_SENTINEL'}, {...policy, env:{}}, {...policy, protocolVersion:null},
    {...policy, protocolVersion:'2099-01-01'}, {...policy, proxyVersion:'2'},
    {...policy, tools:[]}, {...policy, tools:[lookup, lookup]},
    {...policy, tools:Array.from({length:65}, (_, i) => ({...lookup, name:'x'+i}))},
    ...[
      {name:'__proto__'}, {name:'bad name'}, {command:'SENTINEL'}, {request:{method:'GET'}},
      {description:null}, {view:{...lookup.view, maxBytes:1}},
      {inputSchema:{...lookup.inputSchema, additionalProperties:true}},
      {inputSchema:{...lookup.inputSchema, properties:{id:{type:'integer'}}}}
    ].map(change => ({...policy, tools:[search, {...lookup, ...change}]}))
  ]) assert.throws(() => inspectProxyPolicy(JSON.stringify(bad)), /^Error: INVALID_MANIFEST$/);
  assert.throws(() => inspectProxyPolicy(JSON.stringify(policy).replace('"lookup"', '"lookup","name":"hidden"')),
    /^Error: INVALID_MANIFEST$/);
});

test('CLI requires an explicit operator executable and rejects policy commands before launch', t => {
  const {file, log, audit, cleanup} = scratch(JSON.stringify({...policy, command:process.execPath}));
  t.after(cleanup);
  const run = (...args) => {
    const child = spawnSync(process.execPath, [main, 'proxy', file, ...args], {env:{}, encoding:'utf8', timeout:5000});
    assert.equal(child.error, undefined);
    assert.deepEqual([child.status, child.stdout, child.stderr], [1, '', 'STARTUP_ERROR\n']);
    assert.deepEqual(audit(), []);
  };
  run('--', process.execPath, upstream, log);
  writeFileSync(file, JSON.stringify(policy));
  run();
  run('--');
  run(process.execPath, upstream, log);
});

async function waitFor(predicate) {
  const until = performance.now() + 3000;
  while (!predicate()) {
    if (performance.now() >= until) assert.fail('Timed out waiting for child lifecycle event');
    await delay(10);
  }
}

async function connect(t, modern = false, executable = process.execPath, launcher = {}) {
  const version = modern ? '2026-07-28' : '2025-11-25';
  const text = JSON.stringify(modern ? {...policy, protocolVersion:version} : policy);
  const {file, log, audit, cleanup} = scratch(text);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args:[main, 'proxy', file, ...(launcher.flags ?? []), '--', executable, upstream, log, 'one literal ; argument'],
    env:{GITHUB_TOKEN:'ENV_SENTINEL', HOME:'ENV_SENTINEL', ...launcher.env}, stderr:'pipe'
  });
  const errors = [], stderr = [], wire = [];
  transport.stderr.on('data', chunk => stderr.push(chunk));
  transport.onmessage = message => wire.push(message);
  const client = new Client({name:'host', version:'1'}, {
    versionNegotiation:{mode:modern ? {pin:version} : 'legacy'}
  });
  client.onerror = e => errors.push(e);
  let closed;
  const close = () => closed ??= (async () => {
    await client.close();
    await transport.close();
    assert.equal(Buffer.concat(stderr).toString(), '');
    assert.deepEqual(errors, []);
    assert.ok(!JSON.stringify(wire).includes('SENTINEL'));
    assert.ok(!wire.some(m => m.method));
  })();
  t.after(async () => {
    try { await close(); } finally { cleanup(); }
  });
  await client.connect(transport);
  function call(id, options) {
    return client.callTool({name:'lookup', arguments:{id}}, options);
  }
  return {client, call, audit, close};
}

for (const modern of [false, true]) test(`proxy isolates ${modern ? 'modern' : 'legacy'} stdio metadata, arguments and results`,
  {timeout:10_000}, async t => {
    const {client, audit, close} = await connect(t, modern);
    const meta = modern ? {_meta:identity} : {};
    assert.deepEqual((await client.listTools()).tools, policy.tools.map(({view, ...descriptor}) => descriptor));
    await assert.rejects(client.callTool({name:'hidden', arguments:{id:1}}), e => e.code === -32602);
    for (const args of [{}, {id:0}, {id:'1'}, {id:1, q:'123456789'}, JSON.parse('{"id":1,"__proto__":"SENTINEL"}')]) {
      assert.deepEqual(await client.callTool({name:'lookup', arguments:args}), {...failure('INVALID_INPUT'), ...meta});
    }
    assert.deepEqual(audit(), []);
    const input = {id:1, q:'a/b ?'};
    const success = await client.callTool({name:'lookup', arguments:input, _meta:{secret:'HOST_SENTINEL'}});
    assert.deepEqual(success, {...projected, ...meta});
    assert.deepEqual(await client.callTool({name:'search'}), {...result('[{"name":"Ada"},{"name":"Ada"}]'), ...meta});
    const events = audit();
    assert.deepEqual(events.map(e => e.event), ['spawn','call','call']);
    assert.equal(events[0].arg, 'one literal ; argument');
    assert.equal(events[0].inherited, false);
    assert.equal(events[1].era, modern ? 'modern' : 'legacy');
    assert.deepEqual(events[1].args, input);
    assert.ok(!JSON.stringify(events).includes('SENTINEL'));
    await close();
    await waitFor(() => audit().at(-1)?.event === 'exit');
    assert.throws(() => process.kill(events[0].pid, 0), {code:'ESRCH'});
  });

test('proxy rejects upstream errors, duplicate JSON, drift, overflow and ambiguous sources', {timeout:10_000}, async t => {
  const {call, audit} = await connect(t);
  for (const [id, code] of [
    [2,'UPSTREAM_ERROR'], [3,'UPSTREAM_ERROR'], [4,'INVALID_RESPONSE'], [5,'INVALID_RESPONSE'],
    [6,'VIEW_MISMATCH'], [7,'OUTPUT_TOO_LARGE'], [8,'INVALID_RESPONSE'], [9,'INVALID_RESPONSE'],
    [10,'INVALID_RESPONSE'], [14,'INVALID_RESPONSE']
  ]) assert.deepEqual(await call(id), failure(code), 'id=' + id);
  assert.equal(audit().filter(e => e.event === 'call').length, 10);
  assert.deepEqual(await call(1), projected);
});

test('proxy cancellation reaches only the pending child call', {timeout:10_000}, async t => {
  const {call, audit} = await connect(t);
  const controller = new AbortController();
  const pending = call(11, {signal:controller.signal});
  await waitFor(() => audit().some(e => e.event === 'call'));
  assert.deepEqual(await call(1), projected);
  controller.abort();
  await assert.rejects(pending);
  await waitFor(() => audit().some(e => e.event === 'cancel'));
  assert.deepEqual(await call(1), projected);
});

test('the 10s proxy deadline cancels a hung call without breaking the session', {timeout:17_000}, async t => {
  const {call, audit} = await connect(t);
  const started = performance.now();
  assert.deepEqual(await call(11), failure('UPSTREAM_ERROR'));
  assert.ok(performance.now() - started >= 9_900);
  await waitFor(() => audit().some(e => e.event === 'cancel'));
  assert.deepEqual(await call(1), projected);
});

test('host EOF during a call closes the child and releases its PID', {timeout:8000}, async t => {
  const {call, audit, close} = await connect(t);
  const pending = assert.rejects(call(11));
  await waitFor(() => audit().some(e => e.event === 'call'));
  const pid = audit()[0].pid;
  await close();
  await pending;
  await waitFor(() => audit().at(-1)?.event === 'exit');
  assert.throws(() => process.kill(pid, 0), {code:'ESRCH'});
});

for (const id of [12, 13]) test(`proxy closes on ${id === 12 ? 'excess frame bytes' : 'child exit'} without a retry`,
  {timeout:15_000}, async t => {
    const {call, audit} = await connect(t);
    assert.deepEqual(await call(id), failure('UPSTREAM_ERROR'));
    assert.deepEqual(await call(1), failure('UPSTREAM_ERROR'));
    assert.equal(audit().filter(e => e.event === 'spawn').length, 1);
    assert.equal(audit().filter(e => e.event === 'call').length, 1);
  });

test('an unavailable executable fails with a fixed tool error', {timeout:5000}, async t => {
  const {call} = await connect(t, false, '/MISSING_EXECUTABLE_SENTINEL');
  assert.deepEqual(await call(1), failure('UPSTREAM_ERROR'));
});

test('the launcher can pass named variables to the child and nothing else', {timeout:10_000}, async t => {
  const {call, audit} = await connect(t, false, process.execPath, {
    flags:['--pass-env', 'ENV_PASSED', '--pass-env', 'ENV_ALSO'],
    env:{ENV_PASSED:'ENV_SENTINEL_ONE', ENV_ALSO:'ENV_SENTINEL_TWO', ENV_WITHHELD:'ENV_SENTINEL_THREE'}
  });
  assert.deepEqual(await call(1), {...projected});
  const [spawned] = audit();
  assert.equal(spawned.inherited, true);
  assert.deepEqual(spawned.names, ['ENV_ALSO', 'ENV_PASSED']);
});

test('launcher variable passthrough fails closed before any child starts', t => {
  const {file, log, audit, cleanup} = scratch(JSON.stringify(policy));
  t.after(cleanup);
  const names = Array.from({length:17}, (_, i) => 'VARIABLE_' + i);
  const full = Object.fromEntries(names.map(name => [name, 'value']));
  const attempts = [
    [{}, '--pass-env', 'MISSING', '--', process.execPath, upstream, log],
    [{ENV_A:''}, '--pass-env', 'ENV_A', '--', process.execPath, upstream, log],
    [{ENV_A:'x'}, '--pass-env', 'ENV_A', '--pass-env', 'ENV_A', '--', process.execPath, upstream, log],
    [{'BAD-NAME':'x'}, '--pass-env', 'BAD-NAME', '--', process.execPath, upstream, log],
    [{ENV_A:'x'}, '--pass-env', '--', process.execPath, upstream, log],
    [{ENV_A:'x'}, '--pass-env', 'ENV_A', '--other', 'ENV_A', '--', process.execPath, upstream, log],
    [{ENV_A:'x'}, '--pass-env', 'ENV_A', process.execPath, upstream, log],
    [full, ...names.flatMap(name => ['--pass-env', name]), '--', process.execPath, upstream, log]
  ];
  for (const [env, ...args] of attempts) {
    const child = spawnSync(process.execPath, [main, 'proxy', file, ...args], {env, encoding:'utf8', timeout:5000, input:''});
    assert.equal(child.error, undefined);
    assert.deepEqual([child.status, child.stdout, child.stderr], [1, '', 'STARTUP_ERROR\n'], args.join(' '));
  }
  assert.deepEqual(audit(), []);
});

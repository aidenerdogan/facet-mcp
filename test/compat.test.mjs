import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {loadTools} from '../dist/index.js';
import {createFacetServer} from '../dist/mcp.js';
import {serveFacetStdio} from '../dist/stdio.js';

const main = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const manifest = fileURLToPath(new URL('../examples/github.json', import.meta.url));
const tools = loadTools(readFileSync(manifest, 'utf8'));
const identity = {name:'facetsieve', version:'1.5.0'};

// Run the actual CLI. Only the test child gets the fetch replacement. Treat
// unexpected URLs, headers or duplicate requests as test failures on stderr.
const preload = `
  const root = 'https://api.github.com/repos/github/docs/';
  const record = {number:12, title:'Bug', state:'open', user:{login:'dev', email:'SENTINEL'},
                  html_url:'https://github.com/github/docs/issues/12', body:'BODY_SENTINEL'};
  const routes = new Map([
    [root + 'issues/12', record],
    [root + 'pulls?per_page=1', [record]],
    [root + 'pulls?page=3&per_page=1', []],
    [root + 'pulls?page=4&per_page=2', [record, {...record, number:'TYPE_SENTINEL'}]],
    [root + 'issues/13', undefined]
  ]);
  globalThis.fetch = async (url, init) => {
    if (!routes.has(url) || init.method !== 'GET' || init.redirect !== 'error' ||
        !(init.signal instanceof AbortSignal) || init.headers.Authorization !== undefined) {
      process.stderr.write('unexpected request');
      throw new Error();
    }
    const payload = routes.get(url);
    routes.delete(url);
    if (!payload) throw new Error('TRANSPORT_SENTINEL');
    return Response.json(payload);
  };
`;

function spawn(t, flags = []) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'data:text/javascript,' + encodeURIComponent(preload), main, 'serve', manifest, ...flags],
    env: {}, stderr: 'pipe'
  });
  const stderr = [];
  transport.stderr.on('data', chunk => stderr.push(chunk));
  t.after(async () => {
    await transport.close();
    assert.equal(Buffer.concat(stderr).toString(), '');
  });
  return transport;
}

for (const [era, version] of [['legacy', '2025-11-25'], ['modern', '2026-07-28']]) {
  test(`production stdio lists and executes a v1 bundle with the ${version} SDK client`,
    {timeout: 15_000}, async t => {
      const mode = era === 'modern' ? {pin:version} : 'legacy';
      const client = new Client({name:'facetsieve-compat', version:'1'}, {versionNegotiation:{mode}});
      const transport = spawn(t);
      const errors = [];
      client.onerror = e => errors.push(e);
      t.after(async () => {
        await client.close();
        assert.deepEqual(errors, []);
      });
      await client.connect(transport);
      assert.equal(client.getProtocolEra(), era);
      assert.equal(client.getNegotiatedProtocolVersion(), version);
      const meta = era === 'modern' ? {_meta:{'io.modelcontextprotocol/serverInfo':identity}} : {};
      const listed = await client.listTools();
      const cache = era === 'modern' ? {ttlMs:0, cacheScope:'private'} : {};
      assert.deepEqual(listed, {tools:tools.map(tool => tool.describeTool()), ...meta, ...cache});
      assert.deepEqual(client.getServerVersion(), identity);
      async function call(name, args, text, isError = false) {
        const result = await client.callTool({name, arguments:args});
        assert.deepEqual(result, {content:[{type:'text', text}], isError, ...meta});
      }
      await call('issue_summary', {number:12},
        '{"author":"dev","state":"open","title":"Bug","url":"https://github.com/github/docs/issues/12"}');
      await call('open_pulls', {count:1}, '[{"author":"dev","number":12,"title":"Bug"}]');
      await call('open_pulls', {count:1, page:3}, '[]');
      await call('open_pulls', {count:2, page:4}, '{"error":"VIEW_MISMATCH"}', true);
      await call('issue_summary', {number:13}, '{"error":"UPSTREAM_ERROR"}', true);
      await call('open_pulls', JSON.parse('{"count":1,"__proto__":"SENTINEL"}'), '{"error":"INVALID_INPUT"}', true);
      await assert.rejects(client.callTool({name:'NAME_SENTINEL', arguments:{}}),
        e => e.code === -32602 && !e.message.includes('SENTINEL'));
    });
}

test('dual-era stdio requires initialization before claimless calls', {timeout: 5000}, async t => {
  const transport = spawn(t);
  const reply = Promise.withResolvers();
  transport.onmessage = reply.resolve;
  transport.onerror = reply.reject;
  await transport.start();
  await transport.send({jsonrpc:'2.0', id:1, method:'tools/call', params:{
    name:'issue_summary', arguments:{number:999}
  }});
  const response = await reply.promise;
  assert.equal(response.error?.code, -32022);
  assert.equal(response.result, undefined);
});

test('legacy dispatch waits for notifications/initialized and rejects later era switches',
  {timeout: 5000}, async t => {
    const transport = spawn(t);
    await transport.start();
    let id = 0;
    async function request(method, params) {
      const reply = Promise.withResolvers();
      transport.onmessage = reply.resolve;
      transport.onerror = reply.reject;
      await transport.send({jsonrpc:'2.0', id:++id, method, params});
      const message = await reply.promise;
      assert.equal(message.id, id);
      assert.ok(!JSON.stringify(message).includes('SENTINEL'));
      return message;
    }
    const opened = await request('initialize', {
      protocolVersion:'2025-11-25', capabilities:{}, clientInfo:{name:'raw-stdio', version:'1'}
    });
    assert.equal(opened.result.protocolVersion, '2025-11-25');
    const call = {name:'issue_summary', arguments:{number:12}};
    for (const [method, params] of [['tools/list', {}], ['tools/call', call]]) {
      const premature = await request(method, params);
      assert.equal(premature.result, undefined);
      assert.equal(premature.error.code, -32600);
    }
    await transport.send({jsonrpc:'2.0', method:'notifications/initialized'});
    assert.deepEqual((await request('tools/list', {})).result.tools, tools.map(tool => tool.describeTool()));
    const _meta = {
      'io.modelcontextprotocol/protocolVersion':'2026-07-28',
      'io.modelcontextprotocol/clientCapabilities':{}
    };
    const mixed = await request('tools/call', {...call, _meta});
    assert.equal(mixed.result, undefined);
    assert.equal(mixed.error.code, -32022);
    assert.deepEqual(mixed.error.data, {supported:['2025-11-25'], requested:'2026-07-28'});
    // The fetch double permits this URL only once. No earlier call consumed it.
    assert.equal((await request('tools/call', call)).result.isError, false);
  });

test('explicit modern-only mode rejects the legacy handshake', {timeout: 5000}, async t => {
  const transport = spawn(t, ['--modern-only']);
  const client = new Client({name:'facetsieve-compat', version:'1'}, {versionNegotiation:{mode:'legacy'}});
  t.after(() => client.close());
  await assert.rejects(client.connect(transport), e => e.code === -32022);
});

test('server construction rejects empty and duplicate registries before attaching stdio', () => {
  for (const create of [createFacetServer, serveFacetStdio]) {
    for (const registry of [[], [tools[0], tools[0]]]) {
      assert.throws(() => create(registry, async () => assert.fail()), /^Error: INVALID_MANIFEST$/);
    }
  }
});

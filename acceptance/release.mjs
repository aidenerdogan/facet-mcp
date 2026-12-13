// Opt-in. Run from the checkout, optionally pointing at the installed package.
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const root = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('../', import.meta.url));
const python = process.env.FACETSIEVE_PYTHON_BIN;
const cases = [
  ['github', '2026-07-28', {issue_summary: {number:45334}, open_pulls: {count:3, page:1}}],
  ['gitlab', '2025-11-25', {project_summary: {id:278964}}],
  ['pypi', '2026-07-28', {package_version: {project:'httpx'}}]
];

async function check([example, version, inputs]) {
  const path = resolve(root, 'examples', example + '.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  const definitions = manifest.tools ?? [manifest];
  const mode = version === '2025-11-25' ? 'legacy' : {pin:version};
  const client = new Client({name:'facetsieve-release-test',version:'1.4.2'}, {versionNegotiation:{mode}});
  const transport = new StdioClientTransport({
    command:python || process.execPath,
    args:python ? ['serve',path] : [resolve(root,'dist/main.js'),'serve',path],
    env:{}, stderr:'pipe'
  });
  let diagnostics = false;
  transport.stderr.on('data', () => {diagnostics = true;});
  client.onerror = () => {diagnostics = true;};
  const summary = [];
  try {
    await client.connect(transport);
    assert.equal(client.getNegotiatedProtocolVersion(),version);
    assert.equal(client.getServerVersion().version, '1.4.2');
    const listed = await client.listTools();
    assert.deepEqual(listed.tools.map(t => t.name).sort(), Object.keys(inputs).sort());
    for (const {name, view} of definitions) {
      const result = await client.callTool({name, arguments:inputs[name]});
      assert.equal(result.isError,false);
      assert.equal(result.content.length,1);
      const [{text}] = result.content;
      assert.deepEqual(result.content,[{type:'text',text}]);
      assert.equal(result.structuredContent, undefined);
      const bytes = Buffer.byteLength(text);
      assert.ok(bytes <= view.maxBytes);
      const parsed = JSON.parse(text);
      const rows = view.list ? parsed : [parsed];
      assert.ok(Array.isArray(rows) && rows.length <= (view.list ? inputs[name].count : 1));
      for (const row of rows) assert.deepEqual(Object.keys(row), Object.keys(view.fields).sort());
      if (name === 'issue_summary') assert.equal(parsed.url,'https://github.com/github/docs/issues/45334');
      if (name === 'package_version') assert.equal(parsed.name,'httpx');
      if (name === 'project_summary') assert.equal(parsed.name,'GitLab');
      summary.push({name, rows:rows.length, bytes, maxBytes:view.maxBytes});
    }
  } finally {
    await client.close();
    await transport.close();
  }
  assert.equal(diagnostics,false);
  return {example,version,summary};
}

if (process.env.FACETSIEVE_LIVE_ACCEPT !== '1') {
  console.error('Live checks require FACETSIEVE_LIVE_ACCEPT=1');
  process.exitCode = 1;
} else {
  const checks = [];
  for (const session of cases) {
    try { checks.push(await check(session)); }
    catch {
      console.error(session[0] + ' LIVE_CHECK_FAILED');
      process.exitCode = 1;
    }
  }
  if (!process.exitCode) console.log(JSON.stringify({checkedAt:new Date().toISOString(), node:process.version, server:python ? "python" : "node", checks},null,2));
}

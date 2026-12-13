// Opt in to one public GET per catalog tool. No model, credentials or payload logs.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const codes = new Set(['INVALID_INPUT', 'INVALID_RESPONSE', 'VIEW_MISMATCH', 'OUTPUT_TOO_LARGE', 'UPSTREAM_ERROR']);

async function main() {
  const root = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('../', import.meta.url));
  const moduleAt = name => import(pathToFileURL(join(root, 'dist', name + '.js')).href);
  const { readPolicy } = await moduleAt('author');
  const { loadTools, executeHTTP } = await moduleAt('index');
  const runtime = await moduleAt('runtime');
  const transport = process.env.FACETSIEVE_PINNED === '1' ? runtime.pinnedFetchTransport() : runtime.nativeFetchTransport;
  const path = join(root, 'examples/catalog');
  const manifest = readPolicy(path);
  const { tools } = JSON.parse(manifest);
  const cores = loadTools(manifest);
  const cases = JSON.parse(readFileSync(join(path, 'fixtures/inputs.json'), 'utf8'));
  if (cores.length !== 20 || Object.keys(cases).length !== cores.length) throw new Error();

  // Validate the complete set before contacting any provider.
  const inputs = cores.map(core => {
    const { name } = core.describeTool();
    if (!Object.hasOwn(cases, name)) throw new Error();
    const input = JSON.stringify(cases[name]);
    const request = core.buildRequest(input);
    if (request.error || Object.keys(request.headers).some(key => key.toLowerCase() !== 'accept')) throw new Error();
    return input;
  });

  const checks = [];
  let passed = 0;
  for (const [i, core] of cores.entries()) {
    const { name, view } = tools[i];
    try {
      const result = await executeHTTP(core, inputs[i], transport);
      const text = result.content[0].text;
      const parsed = JSON.parse(text);
      if (result.isError) {
        if (!codes.has(parsed.error)) throw new Error();
        checks.push({ name, error: parsed.error });
        continue;
      }
      const rows = view.list ? parsed : [parsed];
      const fields = Object.keys(view.fields).sort().join(',');
      if (Buffer.byteLength(text) > view.maxBytes || !Array.isArray(rows) ||
          rows.length > (view.list?.maxItems ?? 1) ||
          rows.some(row => Object.keys(row).join(',') !== fields)) throw new Error();
      passed++;
      checks.push({ name, rows: rows.length });
    } catch {
      checks.push({ name, error: 'CHECK_FAILED' });
    }
  }
  console.log(JSON.stringify({ total: checks.length, passed, failed: checks.length - passed, checks }, null, 2));
  if (passed !== checks.length) process.exitCode = 1;
}

if (process.env.FACETSIEVE_LIVE_ACCEPT !== '1') {
  console.error('Live checks require FACETSIEVE_LIVE_ACCEPT=1');
  process.exitCode = 1;
} else {
  try { await main(); }
  catch { console.error('CATALOG_CHECK_FAILED'); process.exitCode = 1; }
}

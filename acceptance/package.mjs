// Exercise the installed package independently of source files or global tools.
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';

const root = resolve(process.argv[2]);
const pkg = JSON.parse(readFileSync(join(root, 'package.json')));
assert.equal(pkg.name, '@aidenerdogan/facetsieve');
assert.equal(pkg.version, '1.5.0');
const listing = JSON.parse(readFileSync(join(root, 'server.json')));
assert.equal(pkg.mcpName, 'io.github.aidenerdogan/facetsieve');
assert.equal(listing.name, pkg.mcpName);
assert.equal(listing.version, pkg.version);
assert.equal(listing.websiteUrl, pkg.homepage);
assert.deepEqual(listing.packages.map(p => [p.registryType, p.identifier, p.runtimeHint]),
  [['npm', pkg.name, 'npx'], ['pypi', 'facetsieve', 'uvx']]);
for (const item of listing.packages) {
  assert.equal(item.version, pkg.version);
  assert.equal(item.transport.type, 'stdio');
  assert.deepEqual(item.packageArguments.map(a => a.type), ['positional','positional','named']);
  const [serve, manifest, pin] = item.packageArguments;
  assert.equal(pin.name, '--policy-sha256');
  assert.equal(pin.isRequired, false);
  assert.equal(pin.value, undefined);
  assert.equal(serve.value, 'serve');
  assert.equal(manifest.format, 'filepath');
  assert.equal(manifest.isRequired, true);
  assert.equal(manifest.value, undefined);
}
assert.equal(pkg.repository.url, 'git+https://github.com/aidenerdogan/facetsieve.git');
assert.deepEqual(pkg.bin, {facetsieve: 'dist/main.js'});
assert.notEqual(pkg.private,true);
assert.equal(pkg.publishConfig.access,'public');
assert.equal(pkg.publishConfig.registry,'https://registry.npmjs.org/');
const cli = join(root, '../../.bin/facetsieve');
function run(...args) {
  const child = spawnSync(cli,args,{cwd:root,encoding:'utf8',timeout:8000});
  assert.ifError(child.error);
  assert.equal(child.status,0);
  assert.equal(child.stderr,'');
  return child.stdout.trim();
}
assert.equal(run('--version'),pkg.version);
const example = 'examples/github.json';
assert.deepEqual(JSON.parse(run('validate',example)),{tools:['issue_summary','open_pulls']});
const output = run('preview',example,'open_pulls','{"count":2}','examples/pulls.json');
const {loadTools} = await import(pathToFileURL(join(root, pkg.exports['.'].import)));
const [, list] = loadTools(readFileSync(join(root,example),'utf8'));
const result = list.execute('{"count":2}',readFileSync(join(root,'examples/pulls.json'),'utf8'));
assert.equal(result.isError,false);
assert.equal(output,result.content[0].text);
assert.deepEqual(JSON.parse(output),[
  {author:'ada',number:11,title:'Fix link'}, {author:'lin',number:12,title:'Update guide'}
]);
console.log('Installed package passed CLI and core checks.');
const api = name => import(pathToFileURL(join(root,pkg.exports['./'+name].import)));
const {inspectPolicy,diffPolicies} = await api('review');
const {importOpenAPI} = await api('openapi');
const {inspectProxyPolicy} = await api('proxy');
const {loadLimits} = await api('server');
const read = file => readFileSync(join(root,file),'utf8');
const imported = importOpenAPI(read('examples/openapi/spec.json'),read('examples/openapi/selection.json'));
assert.equal(inspectPolicy(imported).tools[0].name,'issues');
assert.equal(diffPolicies(imported,imported).reviewRequired,false);
assert.equal(inspectProxyPolicy(read('examples/issue-proxy.json'))[0].name,'issue_summary');
assert.equal(loadLimits(read('examples/limits.json')).maxConcurrent,2);
assert.equal(JSON.parse(run('validate','examples/catalog','--offline')).tools.length,20);
assert.ok(JSON.parse(read('schema/manifest.schema.json')).$schema);
console.log('Verified review, import, proxy, limits, catalog and editor schema.');
const probe = spawnSync(process.execPath,['--input-type=module','-e',`
  import {createFacetHttpHandler} from '@aidenerdogan/facetsieve/server';
  import {inspectPolicy} from '@aidenerdogan/facetsieve/review';
  import schema from '@aidenerdogan/facetsieve/manifest.schema.json' with {type:'json'};
  if (!schema.$schema || typeof createFacetHttpHandler !== 'function' || typeof inspectPolicy !== 'function') process.exit(1);
`],{cwd:root,encoding:'utf8',timeout:8000});
assert.ifError(probe.error);
assert.equal(probe.status,0,probe.stderr);
console.log('Verified public subpath imports.');
const advanced = 'examples/advanced/';
const policy = advanced+'orders.json';
const pages = [advanced+'page-1.json',advanced+'page-2.json'];
const input = '{"region":"eu"}';
const [orders] = loadTools(read(policy));
const projected = orders.executePages(input,pages.map(read));
assert.equal(projected.isError,false);
assert.equal(run('preview',policy,'orders',input,...pages),projected.content[0].text);
assert.deepEqual(projected.structuredContent.items.map(row=>row.lines[0].price),
  ['19.9900','0.123456789012345678901']);
assert.doesNotMatch(JSON.stringify(projected),/Excluded/);
const {createFacetMetrics} = await api('server');
assert.equal(createFacetMetrics().snapshot().durationMs.count,0);
console.log('Verified installed two-page 1.1 projection and metrics.');

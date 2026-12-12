// Exercise the installed package independently of source files or global tools.
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';

const root = resolve(process.argv[2]);
const pkg = JSON.parse(readFileSync(join(root, 'package.json')));
assert.equal(pkg.name, '@aidenerdogan/facet-mcp');
assert.equal(pkg.version, '1.0.0');
const cli = join(root, '../../.bin/facet-mcp');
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

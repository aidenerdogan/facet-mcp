import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const path = p => fileURLToPath(new URL(p, import.meta.url));
const github = path('../examples/github.json');
const pulls = path('../examples/pulls.json');
function cli(...args) {
  const child = spawnSync(process.execPath, [
    '--import', new URL('./fixtures/forbid-fetch.mjs', import.meta.url).href, path('../dist/main.js'), ...args
  ], {encoding:'utf8', env:{}, timeout:5000});
  assert.equal(child.error, undefined);
  assert.equal(child.signal, null);
  return [child.status, child.stdout, child.stderr];
}
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'facetsieve-cli-'));
  t.after(() => rmSync(dir,{recursive:true, force:true}));
  return join(dir, 'FILE_SENTINEL.json');
}
test('version matches package, help and validation require no network', () => {
  const pkg = JSON.parse(readFileSync(path('../package.json')));
  assert.deepEqual(cli('--version'), [0, pkg.version+'\n', '']);
  assert.match(cli('--help')[1], /preview/);
  for (const [file, tools] of [
    ['github', ['issue_summary','open_pulls']], ['gitlab', ['project_summary']], ['pypi', ['package_version']]
  ]) {
    assert.deepEqual(cli('validate', path('../examples/'+file+'.json')), [0, JSON.stringify({tools})+'\n','']);
  }
});
test('init is exclusive and leaves local edits intact', t => {
  const file = scratch(t);
  assert.deepEqual(cli('init',file), [0,'','']);
  assert.equal(readFileSync(file,'utf8'), readFileSync(github,'utf8'));
  writeFileSync(file,'LOCAL_EDIT');
  assert.deepEqual(cli('init',file), [1,'','STARTUP_ERROR\n']);
  assert.equal(readFileSync(file,'utf8'), 'LOCAL_EDIT');
});
test('preview emits only the complete view or a closed error and does no I/O over HTTP', t => {
  const file = scratch(t);
  const preview = (input, body=pulls) => cli('preview',github,'open_pulls',input,body);
  const output = '[{"author":"ada","number":11,"title":"Fix link"},{"author":"lin","number":12,"title":"Update guide"}]';
  assert.deepEqual(preview('{"count":2}'), [0,output+'\n','']);
  writeFileSync(file, '\ufeff' + readFileSync(pulls,'utf8'));
  assert.deepEqual(preview('{"count":2}',file), [0,output+'\n','']);
  writeFileSync(file, '[]' + ' '.repeat(2 * 1024 * 1024 - 1));
  assert.deepEqual(preview('{"count":2}',file), [2,'{"error":"UPSTREAM_ERROR"}\n','']);
  assert.deepEqual(preview('{}',file+'.missing'), [2,'{"error":"INVALID_INPUT"}\n','']);
  assert.deepEqual(preview('{"count":2,"page":3}'), [0,output+'\n','']);
  for (const input of ['{}','{"count":2,"count":1}','{"count":11}', '{"count":2,"secret":"SENTINEL"}']) {
    assert.deepEqual(preview(input), [2,'{"error":"INVALID_INPUT"}\n','']);
  }
  writeFileSync(file,'[{"secret":"SENTINEL"}]');
  assert.deepEqual(preview('{"count":2}',file), [2,'{"error":"VIEW_MISMATCH"}\n','']);
  assert.deepEqual(cli('preview',github,'UNKNOWN','{}',file), [1,'','STARTUP_ERROR\n']);
});

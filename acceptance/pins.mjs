// Exercise installed entry points from outside the repository. No live GETs.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const dir = mkdtempSync(join(tmpdir(),'facetsieve-pins-'));
const path = join(dir,'orders.json');
const original = readFileSync(new URL('../examples/advanced/orders.json',import.meta.url));
const expected = createHash('sha256').update(original).digest('hex');
const servers = [[process.execPath,resolve(process.argv[2])],[resolve(process.argv[3])]];
try {
  for (const [command,...prefix] of servers) {
    function run(...args) {
      const child = spawnSync(command,[...prefix,...args],{
        encoding:'utf8',input:'',timeout:15000,cwd:dir,env:{PATH:process.env.PATH}
      });
      assert.ifError(child.error);
      assert.equal(child.signal,null);
      return [child.status,child.stdout,child.stderr];
    }
    writeFileSync(path,original);
    assert.deepEqual(run('digest',path),[0,expected+'\n','']);
    const pinned = ['serve',path,'--policy-sha256',expected];
    assert.deepEqual(run(...pinned),[0,'','']);
    const inline = ['serve',path,'--policy-sha256='+expected];
    assert.deepEqual(run(...inline),[0,'','']);
    for(const extra of [['--policy-sha256='],[inline[2],inline[2]],['--policy-sha256='+expected+'=']]) {
      assert.deepEqual(run('serve',path,...extra),[1,'','STARTUP_ERROR\n']);
    }
    for(const invalid of [expected.toUpperCase(),'','CHANGED_SENTINEL',expected.slice(1)]) {
      assert.deepEqual(run(...pinned.slice(0,-1),invalid),[1,'','STARTUP_ERROR\n']);
    }
    writeFileSync(path,Buffer.concat([original,Buffer.from(' ')]));
    assert.deepEqual(run(...pinned),[1,'','STARTUP_ERROR\n']);
    assert.deepEqual(run(...inline),[1,'','STARTUP_ERROR\n']);
    assert.notEqual(run('digest',path)[1].trim(),expected);
  }
} finally {
  rmSync(dir,{recursive:true,force:true});
}
console.log('Installed Node and Python policy digests and startup checks passed.');

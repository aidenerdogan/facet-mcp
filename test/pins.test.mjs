import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const cli = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const policy = readFileSync(new URL('../examples/advanced/orders.json',import.meta.url));
const limits = fileURLToPath(new URL('../examples/limits.json',import.meta.url));
const hash = data=>createHash('sha256').update(data).digest('hex');
const failure = [1,'','STARTUP_ERROR\n'];

function run(...args) {
  const child = spawnSync(process.execPath,[cli,...args],{env:{},input:'',encoding:'utf8',timeout:6000});
  assert.ifError(child.error);
  assert.equal(child.signal,null);
  return [child.status,child.stdout,child.stderr];
}
function temporary(t){
  const dir=mkdtempSync(join(tmpdir(),'facetsieve-hash-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return join(dir,'policy.json');
}
test('digest uses exact file bytes and does not need credentials or parse a policy',t=>{
  const path=temporary(t);
  for(const bytes of [policy,Buffer.from([255,0,13,10]),Buffer.from('PRIVATE_SENTINEL\n')]){
    writeFileSync(path,bytes);
    assert.deepEqual(run('digest',path),[0,hash(bytes)+'\n','']);
  }
  assert.deepEqual(run('digest',path,'ignored'),failure);
});
test('pinned server rejects changed bytes, missing pins and duplicated flags before serving',t=>{
  const path=temporary(t);
  const pin=['--policy-sha256',hash(policy)];
  writeFileSync(path,policy);
  for(const flags of [[],['--modern-only'],['--modern-only','--limits',limits]]) {
    assert.deepEqual(run('serve',path,...flags,...pin),[0,'','']);
  }
  assert.deepEqual(run('serve',path,pin.join('=')),[0,'','']);
  for(const flags of [[pin[0]+'='],[pin.join('='),...pin],[pin[0]],['--policy-sha256',''],[...pin,...pin],[pin[0],pin[1].toUpperCase()]]){
    assert.deepEqual(run('serve',path,...flags),failure);
  }
  writeFileSync(path,Buffer.concat([policy,Buffer.from(' ')]));
  assert.deepEqual(run('serve',path,...pin),failure);
  const malformed=Buffer.concat([policy,Buffer.from([0xff])]);
  writeFileSync(path,malformed);
  assert.deepEqual(run('serve',path,'--policy-sha256',hash(malformed)),failure);
});
test('a policy directory is pinned as the compact bundle it loads as',t=>{
  const dir=mkdtempSync(join(tmpdir(),'facetsieve-dir-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const examples=['github','gitlab'].map(name=>JSON.parse(readFileSync(new URL(`../examples/${name}.json`,import.meta.url),'utf8')));
  const names=['a.json','b.json'];
  const write=(i,value,space)=>writeFileSync(join(dir,names[i]),JSON.stringify(value,null,space));
  write(0,examples[0]);write(1,examples[1]);
  const digest=run('digest',dir);
  assert.equal(digest[0],0);
  assert.match(digest[1],/^[a-f0-9]{64}\n$/);
  const pin=['--policy-sha256',digest[1].trim()];
  assert.deepEqual(run('serve',dir,...pin),[0,'','']);
  write(0,examples[0],4); // Whitespace is not content.
  assert.deepEqual(run('digest',dir),digest);
  assert.deepEqual(run('serve',dir,...pin),[0,'','']);
  const changed=structuredClone(examples[1]);
  (changed.tools?.[0] ?? changed).description+=' ';
  write(1,changed);
  assert.notEqual(run('digest',dir)[1],digest[1]);
  assert.deepEqual(run('serve',dir,...pin),failure);
  rmSync(join(dir,names[1]));
  assert.notEqual(run('digest',dir)[1],digest[1]);
  assert.deepEqual(run('serve',dir,...pin),failure);
});
test('digest of an invalid or empty policy directory fails without printing a digest',t=>{
  const dir=mkdtempSync(join(tmpdir(),'facetsieve-dir-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  assert.deepEqual(run('digest',dir),failure);
  writeFileSync(join(dir,'bad.json'),'{"facetVersion":"1.0"}');
  assert.deepEqual(run('digest',dir),failure);
});

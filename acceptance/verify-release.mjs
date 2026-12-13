// Run from a trusted source checkout. Never import or execute the release assets.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';

const [dir, commit] = process.argv.slice(2);
assert.ok(dir && /^[0-9a-f]{40}$/.test(commit), 'Usage: node acceptance/verify-release.mjs DIRECTORY COMMIT_SHA');
const {version} = JSON.parse(readFileSync(new URL('../package.json',import.meta.url)));
assert.match(version,/^\d+\.\d+\.\d+$/);
const repo = 'aidenerdogan/facetsieve';
const assets = ['aidenerdogan-facetsieve-'+version+'.tgz', 'facetsieve-'+version+'-py3-none-any.whl','facetsieve-node.cdx.json'];
const checksums = new Map();
for (const name of [...assets,'SHA256SUMS']) {
  const path = resolve(dir,name);
  assert.ok(lstatSync(path).isFile(), 'Expected a regular release file');
  const bytes = readFileSync(path);
  execFileSync('gh',['attestation','verify',path,'--repo',repo,'--source-ref','refs/tags/v'+version,
    '--source-digest',commit,'--signer-workflow',repo+'/.github/workflows/ci.yml','--deny-self-hosted-runners'],
    {stdio:'inherit',timeout:60000});
  assert.deepEqual(readFileSync(path),bytes, 'Changed during verification');
  if (name === 'SHA256SUMS') {
    const lines=bytes.toString('utf8').trimEnd().split('\n');
    assert.equal(lines.length,assets.length);
    assert.deepEqual(lines.sort(),[...checksums].map(([asset,hash])=>hash+'  '+asset).sort());
  } else {
    checksums.set(name,createHash('sha256').update(bytes).digest('hex'));
  }
}
console.log('Verified signed provenance and checksums for FacetSieve v'+version);

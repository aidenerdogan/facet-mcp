// Pipe npm's CycloneDX JSON through this check before making it a release asset.
// npm may put the working directory's basename in the root component name.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const bom = JSON.parse(readFileSync(0, 'utf8'));
const {packages} = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url)));
const root = packages[''];
const component = bom.metadata.component;
assert.equal(bom.bomFormat, 'CycloneDX');
assert.equal(component['bom-ref'], root.name + '@' + root.version);
assert.equal(component.version, root.version);
component.name = root.name;
const production = Object.entries(packages)
  .filter(([path, dependency]) => path && !dependency.dev)
  .map(([path, dependency]) => path.split('node_modules/').at(-1) + '@' + dependency.version);
const inventory = bom.components.map(dep => dep.name + '@' + dep.version);
assert.deepEqual([...new Set(inventory)].sort(), [...new Set(production)].sort());
console.log(JSON.stringify(bom, null, 2));

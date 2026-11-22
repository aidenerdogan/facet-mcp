#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { loadManifest, type OfflineCore } from './index.js';
import { nativeFetchTransport } from './runtime.js';
import { serveFacetStdio } from './stdio.js';

let core: OfflineCore;
try {
  const args = process.argv.slice(2);
  const path = args[0];
  if (args.length !== 1 || !path || path.startsWith('-')) throw new Error();
  core = loadManifest(readFileSync(path, 'utf8'), process.env);
} catch {
  process.stderr.write('STARTUP_ERROR\n');
  process.exit(1);
}
serveFacetStdio(core, nativeFetchTransport);

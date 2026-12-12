#!/usr/bin/env node
import { closeSync, constants, copyFileSync, openSync, readFileSync, readSync } from 'node:fs';
import { error, loadTools, type CoreResult, type OfflineCore } from './index.js';
import { MAX_BODY_BYTES } from './limits.js';
import { nativeFetchTransport } from './runtime.js';
import { serveFacetStdio } from './stdio.js';

const help = `FacetMCP 1.0.0
  facet-mcp init <new-file>
  facet-mcp validate <manifest>
  facet-mcp preview <manifest> <tool> <input-json> <response-file>
  facet-mcp serve <manifest> [--modern-only]
  facet-mcp <manifest>

Preview runs offline. Only the selected result is written to stdout.
Use absolute paths when launching from an MCP desktop host.
`;

function previewFile(core: OfflineCore, input: string, path: string): CoreResult {
  if ('error' in core.buildRequest(input)) return error('INVALID_INPUT');
  // Match the HTTP reader's raw and decoded limits, including UTF-8 BOM handling.
  const bytes = Buffer.alloc(MAX_BODY_BYTES + 1);
  const file = openSync(path, 'r');
  let length = 0;
  try {
    while (length < bytes.length) {
      const read = readSync(file, bytes, length, bytes.length - length, null);
      if (!read) break;
      length += read;
    }
  } finally {
    closeSync(file);
  }
  if (length > MAX_BODY_BYTES) return error('UPSTREAM_ERROR');
  const body = new TextDecoder().decode(bytes.subarray(0, length));
  if (Buffer.byteLength(body) > MAX_BODY_BYTES) return error('UPSTREAM_ERROR');
  return core.execute(input, body);
}

function main(args: string[]): void {
  const [command, path, tool, input, response] = args;
  if (args.length === 1 && command === '--help') return void process.stdout.write(help);
  if (args.length === 1 && command === '--version') return void process.stdout.write('1.0.0\n');
  if (!command || command.startsWith('-')) throw new Error();
  if (command === 'init' && path && args.length === 2) {
    copyFileSync(new URL('../examples/github.json', import.meta.url), path, constants.COPYFILE_EXCL);
    return;
  }

  const shorthand = args.length === 1;
  const serve = command === 'serve' && (args.length === 2 || (args.length === 3 && tool === '--modern-only'));
  const validate = command === 'validate' && args.length === 2;
  const preview = command === 'preview' && args.length === 5;
  if (!shorthand && !(path && (serve || validate || preview))) throw new Error();
  const manifest = readFileSync(shorthand ? command : path!, 'utf8');
  const tools = loadTools(manifest, process.env);
  if (validate) {
    process.stdout.write(JSON.stringify({tools: tools.map(t => t.describeTool().name)}) + '\n');
    return;
  }
  if (preview) {
    const core = tools.find(t => t.describeTool().name === tool);
    if (!core || !response || input === undefined) throw new Error();
    const result = previewFile(core, input, response);
    process.stdout.write(result.content[0].text + '\n');
    if (result.isError) process.exitCode = 2;
    return;
  }
  // Only explicit v1 manifests opt in to SDK legacy negotiation by default.
  const legacy = JSON.parse(manifest).facetVersion === '1.0' && tool !== '--modern-only';
  serveFacetStdio(tools, nativeFetchTransport, {legacy});
}

try {
  main(process.argv.slice(2));
} catch {
  process.stderr.write('STARTUP_ERROR\n');
  process.exitCode = 1;
}

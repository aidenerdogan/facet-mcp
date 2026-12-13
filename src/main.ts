#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { closeSync, constants, copyFileSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { reasonOf } from './diagnostic.js';
import { error, loadTools, type CoreResult, type LoadedCore } from './index.js';
import { MAX_BODY_BYTES } from './limits.js';
import { nativeFetchTransport, pinnedFetchTransport } from './runtime.js';
import { serveFacetStdio } from './stdio.js';
import { serveProxy } from './proxy.js';
import { importOpenAPI } from './openapi.js';
import { diagnosePolicy, inspectPolicy, diffPolicies } from './review.js';
import { promptManifest, readPolicy } from './author.js';

const help = `FacetSieve 1.5.0
  facetsieve init <new-file> [--interactive]
  facetsieve digest <file-or-directory>
  facetsieve doctor <policy>
  facetsieve inspect <policy> [--destinations]
  facetsieve diff <before> <after> [--fail-on-risk]
  facetsieve import-openapi <spec.json> <selection.json> <new-file>
  facetsieve proxy <policy> [--pass-env NAME ...] -- <executable> [args...]
  facetsieve validate <policy> [--offline]
  facetsieve preview <manifest> <tool> <input-json> <response-file> [page-file ...]
  facetsieve serve <manifest> [--modern-only] [--deny-private-addresses] [--limits <limits.json>]
                        [--policy-sha256 <digest>]
  facetsieve <manifest>

Add --explain as the last argument (not for proxy) to print the location and rule of a rejection.
Preview runs offline. Only the selected result is written to stdout.
Use absolute paths when launching from an MCP desktop host.
`;

function previewFile(path: string, remaining: number) {
  // Match the HTTP reader's raw and decoded limits, including UTF-8 BOM handling.
  const bytes = Buffer.alloc(remaining + 1);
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
  if (length > remaining) return;
  const body = new TextDecoder().decode(bytes.subarray(0, length));
  const size = Math.max(length, Buffer.byteLength(body));
  if (size <= remaining) return {body,size};
}

function previewPages(core: LoadedCore, input: string, paths: string[]): CoreResult {
  if ('error' in core.buildRequest(input)) return error('INVALID_INPUT');
  let remaining = MAX_BODY_BYTES;
  const pages: string[] = [];
  for (const path of paths) {
    const page = previewFile(path, remaining);
    if (!page) return error('UPSTREAM_ERROR');
    pages.push(page.body);
    remaining -= page.size;
  }
  return core.executePages(input, pages);
}

function digest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

// A directory is pinned as the compact bundle it loads as: whitespace is not content, file order is.
function policyBytes(path:string): Buffer {
  return statSync(path).isDirectory() ? Buffer.from(readPolicy(path), 'utf8') : readFileSync(path);
}

// Verify the exact buffer used for startup. Never reopen a checked pathname.
function pinnedPolicy(path:string, expected:string): string {
  if (!/^[a-f0-9]{64}$/.test(expected)) throw new Error();
  const bytes = policyBytes(path);
  if (digest(bytes) !== expected) throw new Error();
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
}

function print(report:unknown) {
  process.stdout.write(JSON.stringify(report,null,2) + '\n');
}

async function main(args: string[], explain: boolean): Promise<void> {
  const [command, path, tool, input, response] = args;
  if (args.length === 1 && command === '--help') return void process.stdout.write(help);
  if (args.length === 1 && command === '--version') return void process.stdout.write('1.5.0\n');
  if (!command || command.startsWith('-')) throw new Error();
  if (args.length > 1 && !path) throw new Error();
  if (command === 'init' && path) {
    if (args.length === 2) copyFileSync(new URL('../examples/github.json', import.meta.url), path, constants.COPYFILE_EXCL);
    else if (args.length === 3 && tool === '--interactive') {
      writeFileSync(path, await promptManifest(), {flag:'wx',mode:0o600});
    } else throw new Error();
    return;
  }
  if (command === 'digest' && path && args.length === 2) {
    process.stdout.write(digest(policyBytes(path)) + '\n');
    return;
  }
  if (command === 'inspect' && path) {
    if (args.length !== 2 && !(args.length === 3 && tool === '--destinations')) throw new Error();
    return print(inspectPolicy(readPolicy(path), {destinations:tool === '--destinations'}));
  }
  if (command === 'doctor' && path && args.length === 2) {
    let report;
    try { report = diagnosePolicy(readPolicy(path), process.env, explain); }
    catch (cause) {
      const detail = explain ? reasonOf(cause) : undefined;
      report = {ready:false,code:'POLICY_UNAVAILABLE', ...(detail === undefined ? {} : {detail})};
    }
    print(report);
    if (!report.ready) process.exitCode = 1;
    return;
  }
  if (command === 'diff' && path && tool && (args.length === 3 || (args.length === 4 && input === '--fail-on-risk'))) {
    const report = diffPolicies(readPolicy(path), readPolicy(tool));
    print(report);
    if (input && report.reviewRequired) process.exitCode = 3;
    return;
  }
  if (command === 'import-openapi' && path && tool && input && args.length === 4) {
    const generated = importOpenAPI(readFileSync(path,'utf8'),readFileSync(tool,'utf8'));
    writeFileSync(input, generated, {flag:'wx', mode:0o600});
    return;
  }
  if (command === 'proxy' && path) {
    const rest = args.slice(2);
    const separator = rest.indexOf('--');
    const flags = separator < 0 ? [] : rest.slice(0, separator);
    const executable = separator < 0 ? undefined : rest[separator + 1];
    if (executable !== undefined) {
      const passEnv: string[] = [];
      for (let i = 0; i < flags.length; i += 2) {
        if (flags[i] !== '--pass-env' || !flags[i + 1]) throw new Error();
        passEnv.push(flags[i + 1]!);
      }
      await serveProxy(readFileSync(path, 'utf8'), executable, rest.slice(separator + 2), passEnv);
      return;
    }
  }
  const shorthand = args.length === 1;
  const serve = command === 'serve' && !shorthand;
  const flags = serve ? args.slice(2) : [];
  const modernOnly = flags[0] === '--modern-only';
  if (modernOnly) flags.shift();
  const guarded = flags[0] === '--deny-private-addresses';
  if (guarded) flags.shift();
  let limitsJSON = '{}';
  if (flags[0] === '--limits') {
    if (!flags[1]) throw new Error();
    limitsJSON = readFileSync(flags[1],'utf8');
    flags.splice(0,2);
  }
  let expected: string | undefined;
  if (flags.length === 1 && flags[0]!.startsWith('--policy-sha256=')) {
    expected = flags[0]!.slice('--policy-sha256='.length);
  } else if (flags.length) {
    if (flags.length !== 2 || flags[0] !== '--policy-sha256' || !flags[1]) throw new Error();
    expected = flags[1];
  }
  const validate = command === 'validate' && (args.length === 2 || (args.length === 3 && tool === '--offline'));
  const preview = command === 'preview' && args.length >= 5 && args.length <= 14;
  if (!shorthand && !(path && (serve || validate || preview))) throw new Error();
  const manifest = expected === undefined
    ? readPolicy(shorthand ? command : path!)
    : pinnedPolicy(path!, expected);
  if (validate) {
    const report = inspectPolicy(manifest);
    if (tool !== '--offline' && report.kind === 'http') loadTools(manifest,process.env);
    process.stdout.write(JSON.stringify({tools:report.tools.map(t => t.name)}) + '\n');
    return;
  }
  const tools = loadTools(manifest, process.env);
  if (preview) {
    const core = tools.find(t => t.describeTool().name === tool);
    if (!core || !response || input === undefined) throw new Error();
    if (args.length > 5 && !inspectPolicy(manifest).tools.find(t => t.name === tool)?.pagination) throw new Error();
    const result = previewPages(core, input, args.slice(4));
    process.stdout.write(result.content[0].text + '\n');
    if (result.isError) process.exitCode = 2;
    return;
  }
  // Only explicit v1 manifests opt in to SDK legacy negotiation by default.
  const legacy = JSON.parse(manifest).facetVersion !== '0.1' && !modernOnly;
  serveFacetStdio(tools, guarded ? pinnedFetchTransport() : nativeFetchTransport, {legacy,limitsJSON});
}

// The flag is accepted last, and never for proxy where trailing arguments belong to the child.
const argv = process.argv.slice(2);
const explain = argv.length > 1 && argv.at(-1) === '--explain' && argv[0] !== 'proxy';
if (explain) argv.pop();
try {
  await main(argv, explain);
} catch (cause) {
  process.stderr.write('STARTUP_ERROR\n');
  const detail = explain ? reasonOf(cause) : undefined;
  if (detail !== undefined) process.stderr.write('reason: ' + detail + '\n');
  process.exitCode = 1;
}

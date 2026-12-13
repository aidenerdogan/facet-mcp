import { Client } from '@modelcontextprotocol/client';
import { DEFAULT_INHERITED_ENV_VARS, StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { carryDetail, within } from './diagnostic.js';
import { error, validToolName, type CoreResult, type ToolDescriptor } from './index.js';
import { parseJSON, V1_MAX_DEPTH } from './json.js';
import { MAX_BODY_BYTES } from './limits.js';
import { LEGACY, MODERN, SERVER_INFO, type ServedTool } from './mcp.js';
import { compileInput, identifier, isObject, keys, requireValue } from './policy.js';
import { compileView } from './projection.js';
import { serveUntilClosed } from './stdio.js';

const TIMEOUT_MS = 10_000;

export interface ProxyTool extends ToolDescriptor {
  view: Record<string, unknown>;
}

function compilePolicy(text: string) {
  try {
    const policy = parseJSON(text, V1_MAX_DEPTH);
    keys(policy, ['proxyVersion', 'tools'], ['protocolVersion']);
    const { tools } = policy;
    const protocol = Object.hasOwn(policy, 'protocolVersion') ? policy.protocolVersion : LEGACY;
    requireValue(policy.proxyVersion === '1.0', 'proxyVersion must be 1.0');
    requireValue(protocol === LEGACY || protocol === MODERN, 'protocolVersion must be 2025-11-25 or 2026-07-28');
    requireValue(Array.isArray(tools) && tools.length >= 1 && tools.length <= 64, 'tools must hold 1 to 64 entries');
    const names = new Set<string>();
    const entries = tools.map((tool: unknown, i: number) => within('tools[' + i + ']', () => {
      keys(tool, ['name', 'description', 'inputSchema', 'view']);
      const { name, description, view } = tool;
      requireValue(validToolName(name) && !names.has(name), 'name must be a unique tool name');
      requireValue(typeof description === 'string' && isObject(view), 'description must be a string and view an object');
      names.add(name);
      const { schema, parseInput } = within('.inputSchema', () => compileInput(tool.inputSchema, true));
      const descriptor = {name, description, inputSchema: schema};
      return {descriptor, view, parseInput, project: within('.view', () => compileView(view, true))};
    }));
    return {protocol, entries};
  } catch (cause) {
    throw carryDetail(new Error('INVALID_MANIFEST'), cause);
  }
}

/** Offline review always runs the same closed grammar used at startup. */
export function inspectProxyPolicy(text: string): ProxyTool[] {
  return compilePolicy(text).entries.map(({descriptor, view}) => ({...descriptor, view}));
}

// The SDK probes subclasses in place. Even a modern handshake must launch the
// operator's executable only once, without a second disposable probe child.
class UpstreamTransport extends StdioClientTransport {}

export const MAX_PASSED_ENV = 16;

// Only the launcher can pass variables, by name, so a policy file never reaches the environment.
function passedEnvironment(names: readonly string[], source: NodeJS.ProcessEnv): Record<string, string> {
  if (names.length > MAX_PASSED_ENV || new Set(names).size !== names.length) throw new Error('STARTUP_ERROR');
  const passed: Record<string, string> = {};
  for (const name of names) {
    const value = source[name];
    if (!identifier.test(name) || typeof value !== 'string' || value === '' || value.includes('\0')) {
      throw new Error('STARTUP_ERROR');
    }
    passed[name] = value;
  }
  return passed;
}

export async function serveProxy(
  policyText: string, command: string, args: string[], passEnv: readonly string[] = []
): Promise<void> {
  const {protocol, entries} = compilePolicy(policyText);
  if (!command || command.startsWith('-')) throw new Error('STARTUP_ERROR');
  // The SDK merges env with its platform defaults. Clear user-specific defaults
  // and retain only the OS variables required for executable lookup.
  const keep = new Set(['PATH', 'SYSTEMROOT', 'WINDIR', 'PATHEXT', 'COMSPEC']);
  const env = {
    ...Object.fromEntries(DEFAULT_INHERITED_ENV_VARS.filter(k => !keep.has(k)).map(k => [k, ''])),
    ...passedEnvironment(passEnv, process.env)
  };
  const transport = new UpstreamTransport({
    command, args: [...args], env, stderr: 'ignore', maxBufferSize: MAX_BODY_BYTES
  });
  const client = new Client(SERVER_INFO, {
    supportedProtocolVersions: [protocol],
    versionNegotiation: {mode: protocol === LEGACY ? 'legacy' : {pin: MODERN}},
    enforceStrictCapabilities: true,
    inputRequired: {autoFulfill: false}
  });
  let connection: Promise<void> | undefined;

  // Share one lazy handshake. A failed or dead child stays failed until the
  // operator restarts the proxy. A cancelled caller cannot tear down other calls.
  async function call(name: string, input: Record<string, unknown>, parent: AbortSignal) {
    parent.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort(); // Never forward a host-provided reason.
    const {signal} = controller;
    const timer = setTimeout(abort, TIMEOUT_MS);
    const expired = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error('UPSTREAM_ERROR')), {once:true});
    });
    parent.addEventListener('abort', abort, {once:true});
    try {
      connection ??= client.connect(transport, {timeout: TIMEOUT_MS});
      await Promise.race([connection, expired]);
      signal.throwIfAborted();
      // The SDK's high-level callTool convenience can retry header mismatches.
      // Use the public single-request path with no cache, retries or elicitation.
      return await client.request({method:'tools/call', params:{name, arguments:input}}, {
        signal, timeout: TIMEOUT_MS
      });
    } finally {
      clearTimeout(timer);
      parent.removeEventListener('abort', abort);
    }
  }

  const tools: ServedTool[] = entries.map(({descriptor, parseInput, project}) => ({
    describeTool: () => structuredClone(descriptor),
    async invoke(inputJSON, signal): Promise<CoreResult> {
      const input = parseInput(inputJSON);
      if (!input) return error('INVALID_INPUT');
      try {
        const upstream = await call(descriptor.name, input, signal);
        if (upstream.isError) return error('UPSTREAM_ERROR');
        const block = upstream.content[0];
        if (upstream.structuredContent !== undefined || upstream.content.length !== 1 ||
            block?.type !== 'text') return error('INVALID_RESPONSE');
        if (Buffer.byteLength(block.text) > MAX_BODY_BYTES) return error('UPSTREAM_ERROR');
        const output = project(block.text);
        if (typeof output !== 'string') return error(output.error);
        return {resultType:'complete', isError:false, content:[{type:'text', text:output}]};
      } catch {
        return error('UPSTREAM_ERROR');
      }
    }
  }));
  try {
    await serveUntilClosed(tools);
  } finally {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
  }
}

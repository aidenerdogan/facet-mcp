import { AsyncLocalStorage } from 'node:async_hooks';
import { McpServer, type StandardSchemaV1, type BaseContext, type Tool, ProtocolError, UnsupportedProtocolVersionError } from '@modelcontextprotocol/server';
import { loadLimits, type Limits, type ServerOptions, type CallMetric } from './options.js';
import { contentBytes, error, executeHTTP, type OfflineCore, type FetchTransport, type CoreResult, type ToolDescriptor } from './index.js';

export const SERVER_INFO = {name:'facetsieve', version:'1.4.2'} as const;
export const MODERN = '2026-07-28';
export const LEGACY = '2025-11-25';


function sessionGuard(server: McpServer, legacy: boolean) {
  // Negotiation happens during initialize. Only the subsequent client
  // notification finishes the legacy handshake.
  let initialized = false;
  server.server.oninitialized = () => {
    initialized = legacy && server.server.getNegotiatedProtocolVersion() === LEGACY;
  };
  return (ctx: BaseContext): void => {
    const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
    const requested = envelope?.['io.modelcontextprotocol/protocolVersion'];
    const negotiated = server.server.getNegotiatedProtocolVersion();
    const pinnedLegacy = legacy && negotiated === LEGACY;
    if (pinnedLegacy && requested === undefined) {
      if (!initialized) throw new ProtocolError(-32600, 'Session not initialized');
      return;
    }
    // SDK 2.4.0 pins stdio's era but can dispatch a later unsupported revision.
    if (negotiated !== MODERN || requested !== MODERN) {
      throw new UnsupportedProtocolVersionError({
        supported: [pinnedLegacy ? LEGACY : MODERN],
        requested: typeof requested === 'string' ? requested : 'unknown'
      });
    }
  };
}

type CallParams = { name: string; arguments?: Record<string, unknown> };
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const callParams: StandardSchemaV1<unknown, CallParams> = {
  '~standard': {
    version: 1, vendor: 'facetsieve',
    validate(value) {
      if (!object(value) || !Object.hasOwn(value, 'name') || typeof value.name !== 'string' ||
          (Object.hasOwn(value, 'arguments') && !object(value.arguments))) {
        return {issues:[{message:'Invalid tool call parameters'}]};
      }
      // Preserve the original parsed object; record-schema normalization can drop __proto__.
      return {value: value as CallParams};
    }
  }
};

export interface ServedTool {
  describeTool(): ToolDescriptor;
  invoke(inputJSON: string, signal: AbortSignal): Promise<CoreResult>;
}

interface Admission {
  starts: number[];
  active: number;
  remaining: number;
}

const MAX_CALLERS = 1024;

/** Run work so every server created inside it charges one named caller's own admission bucket. */
export const callerScope = new AsyncLocalStorage<string>();

export function facetServerFactory(
  core: OfflineCore | readonly OfflineCore[], transport: FetchTransport, options: ServerOptions = {}
): () => McpServer {
  const cores: readonly OfflineCore[] = Array.isArray(core) ? core : [core];
  const limits = loadLimits(options.limitsJSON);
  return toolServerFactory(cores.map(tool => ({
    describeTool: () => tool.describeTool(),
    invoke: (input, signal) => executeHTTP(tool, input, transport, signal, limits)
  })), options.legacy === true, limits, options.onMetric);
}

/** Snapshot the registry before stdio starts, including duplicate-name checks. */
export function toolServerFactory(registry: readonly ServedTool[], legacy: boolean,
  limits: Limits = loadLimits(), onMetric?: ServerOptions['onMetric']): () => McpServer {
  const tools = new Map<string, ServedTool>();
  for (const tool of registry) {
    const {name} = tool.describeTool();
    if (tools.has(name)) throw new Error('INVALID_MANIFEST');
    tools.set(name, tool);
  }
  if (!tools.size) throw new Error('INVALID_MANIFEST');
  // HTTP constructs a new SDK instance for every exchange. The factory owns
  // admission so new requests, tools and clients all spend the same budget.
  const admission: Admission = {starts: [], active: 0, remaining: limits.maxSessionBytes};
  const callerFor = callerBuckets();
  return () => {
    const key = callerScope.getStore();
    return serverForTools(tools, legacy, limits, admission, () => callerFor(key), onMetric);
  };
}

// undefined means no partition. null means a partition was required but admission is full.
export function callerBuckets(cap = MAX_CALLERS): (key: string | undefined) => Admission | null | undefined {
  const callers = new Map<string, Admission>();
  return key => {
    if (key === undefined) return undefined;
    let bucket = callers.get(key);
    if (bucket) return bucket;
    if (callers.size >= cap) {
      const now = performance.now();
      for (const [name, idle] of callers) {
        if (idle.active === 0 && (idle.starts.length === 0 || now - idle.starts.at(-1)! >= 60_000)) callers.delete(name);
      }
      if (callers.size >= cap) return null;
    }
    bucket = {starts: [], active: 0, remaining: Number.MAX_SAFE_INTEGER};
    callers.set(key, bucket);
    return bucket;
  };
}

/** The caller owns transport attachment and server lifecycle. */
export function createFacetServer(
  core: OfflineCore | readonly OfflineCore[], transport: FetchTransport, options: ServerOptions = {}
): McpServer {
  return facetServerFactory(core, transport, options)();
}

function serverForTools(tools: ReadonlyMap<string, ServedTool>, legacy: boolean,
  limits:Limits, admission:Admission, callerFor: () => Admission | null | undefined, onMetric?: ServerOptions['onMetric']): McpServer {
  const server = new McpServer(SERVER_INFO, {
    capabilities: {tools: {}}, supportedProtocolVersions: legacy ? [MODERN, LEGACY] : [MODERN]
  });
  const {starts} = admission;
  const requireSession = sessionGuard(server, legacy);
  // Advertise each policy's actual schema, leaving semantic validation and
  // fixed INVALID_INPUT results to the core. The SDK owns framing and metadata.
  server.server.setRequestHandler('tools/list', (_params, ctx) => {
    requireSession(ctx);
    return {tools: Array.from(tools.values(), core => core.describeTool() as Tool)};
  });
  server.server.setRequestHandler('tools/call', {params:callParams}, async (params, ctx) => {
    requireSession(ctx);
    const core = tools.get(params.name);
    if (!core) throw new ProtocolError(-32602, 'Unknown tool');
    // All known-tool calls share the same rolling window, even invalid input.
    // Never queue excess work or let a rejected attempt extend the window.
    const now = performance.now();
    while (starts.length && now - starts[0]! >= 60_000) starts.shift();
    function emit(result:CoreResult, outcome:CallMetric['outcome']) {
      if (onMetric) {
        const metric = {outcome, durationMs:Math.round(performance.now()-now),
          outputBytes:contentBytes(result)};
        // Telemetry failures must never alter an MCP reply.
        try { void Promise.resolve(onMetric(metric)).catch(() => {}); } catch {}
      }
      return {...result};
    }
    if (admission.active >= limits.maxConcurrent || starts.length >= limits.callsPerMinute) {
      return emit(error('BUSY'),'busy');
    }
    if (admission.remaining < 2) return emit(error('BUSY'),'budget');
    // Do not allocate identities for calls already refused by shared limits.
    const caller = callerFor();
    if (caller === null) return emit(error('BUSY'),'busy');
    if (caller) {
      while (caller.starts.length && now - caller.starts[0]! >= 60_000) caller.starts.shift();
      if (caller.active >= limits.callerMaxConcurrent || caller.starts.length >= limits.callerCallsPerMinute) {
        return emit(error('BUSY'),'busy');
      }
    }
    starts.push(now);
    caller?.starts.push(now);
    admission.active++;
    if (caller) caller.active++;
    try {
      let input: string;
      try { input = JSON.stringify(params.arguments ?? {}); }
      catch { return emit(error('INVALID_INPUT'),'error'); }
      const result = await core.invoke(input, ctx.mcpReq.signal);
      if (result.isError) return emit(result,'error');
      // Commit in completion order without yielding between the check and debit.
      const bytes = contentBytes(result);
      if (bytes > admission.remaining) return emit(error('OUTPUT_TOO_LARGE'),'budget');
      admission.remaining -= bytes;
      return emit(result,'success');
    } finally {
      admission.active--;
      if (caller) caller.active--;
    }
  });
  return server;
}

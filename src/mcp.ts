import { McpServer, type StandardSchemaV1, type BaseContext, type Tool, ProtocolError, UnsupportedProtocolVersionError } from '@modelcontextprotocol/server';
import { error, executeHTTP, type OfflineCore, type FetchTransport } from './index.js';

const MODERN = '2026-07-28';
const LEGACY = '2025-11-25';
const MAX_CONCURRENT = 4;
const MAX_PER_MINUTE = 60;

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
    version: 1, vendor: 'facet-mcp',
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

/** Snapshot the registry before stdio starts, including duplicate-name checks. */
export function facetServerFactory(
  core: OfflineCore | readonly OfflineCore[], transport: FetchTransport, options: {legacy?: boolean} = {}
): () => McpServer {
  const tools = new Map<string, OfflineCore>();
  const cores: readonly OfflineCore[] = Array.isArray(core) ? core : [core];
  for (const tool of cores) {
    const {name} = tool.describeTool();
    if (tools.has(name)) throw new Error('INVALID_MANIFEST');
    tools.set(name, tool);
  }
  if (!tools.size) throw new Error('INVALID_MANIFEST');
  const legacy = options.legacy === true;
  return () => serverForTools(tools, transport, legacy);
}

/** The caller owns transport attachment and server lifecycle. */
export function createFacetServer(
  core: OfflineCore | readonly OfflineCore[], transport: FetchTransport, options: {legacy?: boolean} = {}
): McpServer {
  return facetServerFactory(core, transport, options)();
}

function serverForTools(tools: ReadonlyMap<string, OfflineCore>, transport: FetchTransport, legacy: boolean): McpServer {
  const server = new McpServer({name:'facet-mcp', version:'1.0.0'}, {
    capabilities: {tools: {}}, supportedProtocolVersions: legacy ? [MODERN, LEGACY] : [MODERN]
  });
  const starts: number[] = [];
  let active = 0;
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
    if (active >= MAX_CONCURRENT || starts.length >= MAX_PER_MINUTE) return {...error('BUSY')};
    starts.push(now);
    active++;
    try {
      let input: string;
      try { input = JSON.stringify(params.arguments ?? {}); }
      catch { return {...error('INVALID_INPUT')}; }
      return {...await executeHTTP(core, input, transport, ctx.mcpReq.signal)};
    } finally {
      active--;
    }
  });
  return server;
}

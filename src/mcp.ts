import { McpServer, fromJsonSchema, type JsonSchemaValidator, type StandardSchemaV1, type BaseContext, type Tool, ProtocolError, UnsupportedProtocolVersionError } from '@modelcontextprotocol/server';
import { executeHTTP, type OfflineCore, type FetchTransport } from './index.js';

function requireSupportedVersion(ctx: BaseContext): void {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const requested = envelope?.['io.modelcontextprotocol/protocolVersion'];
  // SDK 2.4.0 pins stdio's era but can dispatch a later unsupported revision.
  // Missing/malformed metadata remains the SDK's earlier validation boundary.
  if (typeof requested === 'string' && requested !== '2026-07-28') {
    throw new UnsupportedProtocolVersionError({supported: ['2026-07-28'], requested});
  }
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

/** Creates one tool; the caller owns transport attachment and server lifecycle. */
export function createFacetServer(core: OfflineCore, transport: FetchTransport): McpServer {
  const descriptor = core.describeTool();
  const server = new McpServer({name:'facet-mcp',version:'0.1.0'});
  // Advertise the real schema but let the core validate semantics: SDK validation
  // messages would otherwise bypass FacetMCP's fixed INVALID_INPUT result.
  const inputSchema = fromJsonSchema<Record<string, unknown>>(descriptor.inputSchema, {
    getValidator<T>(): JsonSchemaValidator<T> { return (input: unknown) => ({valid:true as const,data:input as T,errorMessage:undefined}); }
  });
  server.registerTool(descriptor.name, {description:descriptor.description,inputSchema},
    async args => ({...await executeHTTP(core, JSON.stringify(args), transport)}));
  // Public three-argument overload bypasses only spec params normalization, not MCP framing.
  server.server.setRequestHandler('tools/list', (_params, ctx) => {
    requireSupportedVersion(ctx);
    const tool = core.describeTool();
    return {tools: [{...tool, inputSchema: tool.inputSchema as Tool['inputSchema']}]};
  });
  server.server.setRequestHandler('tools/call', {params:callParams}, async (params, ctx) => {
    requireSupportedVersion(ctx);
    if (params.name !== descriptor.name) throw new ProtocolError(-32602, 'Unknown tool');
    return {...await executeHTTP(core, JSON.stringify(params.arguments ?? {}), transport)};
  });
  return server;
}

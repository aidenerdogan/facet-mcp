import { serveStdio, type StdioServerHandle } from '@modelcontextprotocol/server/stdio';
import type { OfflineCore, FetchTransport } from './index.js';
import { facetServerFactory } from './mcp.js';

/** The SDK owns framing, era negotiation, transport and connection lifecycle. */
export function serveFacetStdio(
  core: OfflineCore | readonly OfflineCore[], transport: FetchTransport, options: {legacy?: boolean} = {}
): StdioServerHandle {
  return serveStdio(facetServerFactory(core, transport, options), {legacy: options.legacy ? 'serve' : 'reject'});
}

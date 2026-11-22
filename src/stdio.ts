import { serveStdio, type StdioServerHandle } from '@modelcontextprotocol/server/stdio';
import type { OfflineCore, FetchTransport } from './index.js';
import { createFacetServer } from './mcp.js';

/** Serve modern MCP; the SDK owns framing, transport and connection lifecycle. */
export function serveFacetStdio(core: OfflineCore, transport: FetchTransport): StdioServerHandle {
  return serveStdio(() => createFacetServer(core, transport), {legacy: 'reject'});
}

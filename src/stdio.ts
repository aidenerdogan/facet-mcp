import type { ServerOptions } from './options.js';
import { serveStdio, StdioServerTransport, type StdioServerHandle } from '@modelcontextprotocol/server/stdio';
import type { OfflineCore, FetchTransport } from './index.js';
import { facetServerFactory, toolServerFactory, type ServedTool } from './mcp.js';

/** The SDK owns framing, era negotiation, transport and connection lifecycle. */
export function serveFacetStdio(
  core: OfflineCore | readonly OfflineCore[], transport: FetchTransport, options: ServerOptions = {}
): StdioServerHandle {
  return serveStdio(facetServerFactory(core, transport, options), {legacy: options.legacy ? 'serve' : 'reject'});
}

/** Tie shared child resources to the actual host pipe, not a disposable SDK probe. */
export async function serveUntilClosed(tools: readonly ServedTool[]): Promise<void> {
  const transport = new StdioServerTransport();
  const server = serveStdio(toolServerFactory(tools, true), {transport, legacy: 'serve'});
  const close = transport.onclose;
  let stop!: () => void;
  const closed = new Promise<void>(resolve => { stop = resolve; });
  transport.onclose = () => { stop(); close?.(); };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  try {
    await closed;
    await server.close();
  } finally {
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
  }
}

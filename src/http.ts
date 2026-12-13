import { createMcpHandler } from '@modelcontextprotocol/server';
import type { FetchTransport, OfflineCore } from './index.js';
import { MAX_BODY_BYTES } from './limits.js';
import { callerScope, facetServerFactory } from './mcp.js';
import type { ServerOptions } from './options.js';

export interface HttpHandlerOptions extends Omit<ServerOptions, 'legacy'> {
  /** Canonical absolute HTTPS URL including the exact MCP path. */
  endpoint: string;
  /** Check a snapshot of the inbound headers. Only a literal true authorizes. */
  authorize: (headers: Headers) => boolean | Promise<boolean>;
  /** Name the caller of an authorized request so each caller also has its own rate and concurrency bucket. */
  partition?: (headers: Headers) => string | Promise<string>;
}

export interface FacetHttpHandler {
  fetch(request: Request): Promise<Response>;
  close(): Promise<void>;
}

function validateOptions(options: HttpHandlerOptions): URL {
  try {
    if (!Object.hasOwn(options, 'endpoint') || !Object.hasOwn(options, 'authorize') ||
        typeof options.endpoint !== 'string' || typeof options.authorize !== 'function' ||
        (Object.hasOwn(options, 'partition') && typeof options.partition !== 'function') ||
        Object.keys(options).some(k => !['endpoint', 'authorize', 'partition', 'limitsJSON', 'onMetric'].includes(k))) {
      throw new Error();
    }
    const url = new URL(options.endpoint);
    // Exact comparison rules out credentials, query, fragment and normalization
    // surprises. Neither Host nor forwarded headers may choose the endpoint.
    if (url.protocol !== 'https:' || options.endpoint !== url.origin + url.pathname ||
        (!url.hostname.startsWith('[') && !url.hostname.split('.').every(label =>
          /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))) throw new Error();
    return url;
  } catch {
    throw new Error('INVALID_HTTP_OPTIONS');
  }
}

function reject(status: number): Response {
  const headers = new Headers({'Cache-Control':'no-store'});
  if (status === 405) headers.set('Allow', 'POST');
  return new Response(null, {status, headers});
}

/** A modern-only Fetch handler. The operator owns TLS, routing and identity. */
export function createFacetHttpHandler(
  core: OfflineCore | readonly OfflineCore[], transport: FetchTransport, options: HttpHandlerOptions
): FacetHttpHandler {
  const endpoint = validateOptions(options);
  const {authorize, partition} = options;
  const factory = facetServerFactory(core, transport, {...options, legacy:false});
  let closed = false;
  const sdk = createMcpHandler(() => {
    if (closed) throw new Error('CLOSED');
    return factory();
  }, {legacy:'reject', maxRequestBodySize:MAX_BODY_BYTES, maxSubscriptions:0});

  return {
    async fetch(request) {
      if (closed) return reject(503);
      if (request.url !== endpoint.href || request.headers.get('host')?.toLowerCase() !== endpoint.host) {
        return reject(403);
      }
      const origin = request.headers.get('origin');
      if (origin !== null && origin !== endpoint.origin) return reject(403);
      if (request.method !== 'POST') return reject(405);
      try {
        if (await authorize(new Headers(request.headers)) !== true) return reject(403);
      } catch {
        return reject(403);
      }
      if (closed) return reject(503);
      if (request.signal.aborted) return reject(499);
      let caller: string | undefined;
      if (partition) {
        try { caller = await partition(new Headers(request.headers)); } catch { return reject(403); }
        if (closed) return reject(503);
        if (request.signal.aborted) return reject(499);
        if (typeof caller !== 'string' || caller.length < 1 || caller.length > 256) return reject(403);
      }
      // Deliberately expose no parsedBody or authInfo bypass to callers.
      const response = await (caller === undefined ? sdk.fetch(request) : callerScope.run(caller, () => sdk.fetch(request)));
      response.headers.set('Cache-Control', 'no-store');
      return response;
    },
    async close() {
      closed = true;
      await sdk.close();
    }
  };
}

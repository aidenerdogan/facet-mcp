import type { FetchTransport, RequestDefinition } from './index.js';

export const MAX_BODY_BYTES = 2 * 1024 * 1024;
export const HTTP_TIMEOUT_MS = 10_000;

type FetchResponse = Awaited<ReturnType<FetchTransport>>;

// Never let cleanup delay the result or expose a second transport failure.
function discard(response: FetchResponse | undefined): void {
  try {
    void Promise.resolve(response?.cancel?.()).catch(() => {});
  } catch { /* A custom transport can throw synchronously, even on property access. */ }
}

/** One deadline covers both response headers and the entire body. */
export async function readHTTP(
  request: RequestDefinition, transport: FetchTransport, parent?: AbortSignal
): Promise<string> {
  const timeout = new AbortController();
  const signal = parent ? AbortSignal.any([parent, timeout.signal]) : timeout.signal;
  signal.throwIfAborted();
  const deadline = performance.now() + HTTP_TIMEOUT_MS;
  const timer = setTimeout(() => timeout.abort(), HTTP_TIMEOUT_MS);
  // Injected transports may ignore the signal. Stop waiting for them anyway.
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error('UPSTREAM_ERROR'));
    signal.addEventListener('abort', onAbort, {once: true});
  });
  let response: FetchResponse | undefined;
  async function read(): Promise<string> {
    const current = await transport(request.url, {
      method: request.method, headers: request.headers, redirect: 'error', signal
    });
    if (signal.aborted) {
      // The race may already be over when a late response arrives.
      discard(current);
      throw new Error('UPSTREAM_ERROR');
    }
    response = current;
    if (performance.now() >= deadline) throw new Error('UPSTREAM_ERROR');
    const status = current.status;
    if (!Number.isInteger(status) || status < 200 || status >= 300) throw new Error('UPSTREAM_ERROR');
    const redirected = current.redirected;
    if (redirected !== undefined && redirected !== false) throw new Error('UPSTREAM_ERROR');
    const body = await current.text();
    // Also bound text-only transports and any UTF-8 replacement expansion.
    if (typeof body !== 'string' || Buffer.byteLength(body) > MAX_BODY_BYTES ||
        performance.now() >= deadline) throw new Error('UPSTREAM_ERROR');
    return body;
  }
  try {
    return await Promise.race([aborted, read()]);
  } catch {
    discard(response);
    throw new Error('UPSTREAM_ERROR');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

import type { FetchTransport } from './index.js';
import { HTTP_TIMEOUT_MS, MAX_BODY_BYTES } from './limits.js';

/** Native transport data stays behind the executor's sanitized result boundary. */
export const nativeFetchTransport: FetchTransport = async (url, options) => {
  const {timeoutMs = HTTP_TIMEOUT_MS, maxResponseBytes = MAX_BODY_BYTES, ...init} = options;
  const signal = options.signal ?? AbortSignal.timeout(timeoutMs);
  const deadline = performance.now() + timeoutMs;
  const response = await globalThis.fetch(url, {...init, signal});
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let length = 0;
  return {
    get bodyBytes() { return length; },
    get status() { return response.status; },
    get redirected() { return response.redirected; },
    cancel() { return reader ? reader.cancel() : response.body?.cancel(); },
    async text() {
      if (!response.body) return '';
      reader = response.body.getReader();
      // Fetch has already decoded Content-Encoding. Count actual bytes, even
      // when Content-Length is absent, compressed or inaccurate.
      const bytes = new Uint8Array(maxResponseBytes);
      try {
        for (;;) {
          signal.throwIfAborted();
          // A continuously ready stream can delay the event-loop timer.
          if (performance.now() >= deadline) throw new Error('UPSTREAM_ERROR');
          const {done, value} = await reader.read();
          if (done) break;
          if (value.byteLength > bytes.length - length) throw new Error('UPSTREAM_ERROR');
          bytes.set(value, length);
          length += value.byteLength;
        }
        return new TextDecoder().decode(bytes.subarray(0, length));
      } finally {
        reader.releaseLock();
        reader = undefined;
      }
    }
  };
};

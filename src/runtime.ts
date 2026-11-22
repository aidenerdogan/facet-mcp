import type { FetchTransport } from './index.js';

/** Native transport data stays behind the executor's sanitized result boundary. */
export const nativeFetchTransport: FetchTransport = async (url, options) => {
  const response = await globalThis.fetch(url, options);
  return {
    status: response.status,
    redirected: response.redirected,
    text: () => response.text()
  };
};

import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { pipeline, type Readable, type Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { BlockList, isIP, isIPv6, type LookupFunction } from 'node:net';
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
      const chunks: Uint8Array[] = [];
      try {
        for (;;) {
          signal.throwIfAborted();
          // A continuously ready stream can delay the event-loop timer.
          if (performance.now() >= deadline) throw new Error('UPSTREAM_ERROR');
          const {done, value} = await reader.read();
          if (done) break;
          if (value.byteLength > maxResponseBytes - length) throw new Error('UPSTREAM_ERROR');
          chunks.push(value);
          length += value.byteLength;
        }
        return new TextDecoder().decode(Buffer.concat(chunks, length));
      } finally {
        reader.releaseLock();
        reader = undefined;
      }
    }
  };
};

const reserved = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]
] as const) reserved.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  ['::', 96], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8], ['2001::', 32], ['64:ff9b:1::', 48]
] as const) {
  reserved.addSubnet(network, prefix, 'ipv6');
}

export type Resolver = (hostname: string) => Promise<readonly {address: string}[]>;

function ipv6Bytes(address: string): number[] | undefined {
  const text = address.split('%')[0]!;
  if (!isIPv6(text)) return undefined;
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  const body = dotted ? text.slice(0, dotted.index) + '0:0' : text;
  const groups = (part: string | undefined) => part ? part.split(':').map(group => parseInt(group, 16)) : [];
  const [left, right] = body.split('::');
  const head = groups(left), tail = body.includes('::') ? groups(right) : [];
  const words = [...head, ...Array<number>(8 - head.length - tail.length).fill(0), ...tail];
  const bytes = words.flatMap(word => [word >> 8, word & 255]);
  if (dotted) bytes.splice(12, 4, ...dotted.slice(1).map(Number));
  return bytes;
}

// The IPv4 address a translation prefix carries, so a private target cannot hide inside an IPv6 form.
function embeddedIPv4(bytes: number[]): string | undefined {
  const zeros = (from: number, to: number) => bytes.slice(from, to).every(byte => byte === 0);
  const tail = () => bytes.slice(12).join('.');
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && zeros(4, 12)) return tail();
  if (zeros(0, 8) && bytes[8] === 0xff && bytes[9] === 0xff && bytes[10] === 0 && bytes[11] === 0) return tail();
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return bytes.slice(2, 6).join('.');
  return undefined;
}

export function isReservedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  if (family === 4) return reserved.check(address, 'ipv4');
  const bytes = ipv6Bytes(address);
  if (!bytes || reserved.check(address.split('%')[0]!, 'ipv6')) return true;
  const inner = embeddedIPv4(bytes);
  return inner !== undefined && reserved.check(inner, 'ipv4');
}

// Literal addresses skip socket lookup. Keep direct transport calls subject to
// the same HTTPS and DNS requirements as requests built from a manifest.
function guardedURL(url: string): URL {
  const target = new URL(url);
  if (target.protocol !== 'https:' || target.username || target.password ||
      target.hostname.startsWith('[') || isIP(target.hostname)) {
    throw new Error('UPSTREAM_ERROR');
  }
  return target;
}

/** Refuse any host that resolves to a private, loopback, link-local or otherwise reserved address. */
export function denyPrivateAddresses(
  base: FetchTransport = nativeFetchTransport,
  resolve: Resolver = host => lookup(host, {all: true, verbatim: true})
): FetchTransport {
  return async (url, init) => {
    const addresses = await resolve(guardedURL(url).hostname);
    // The check precedes the connection, so a host that rebinds between the two needs an egress policy.
    if (addresses.length === 0 || addresses.some(({address}) => isReservedAddress(address))) {
      throw new Error('UPSTREAM_ERROR');
    }
    return base(url, init);
  };
}

const decoders = {gzip: createGunzip, deflate: createInflate, br: createBrotliDecompress} as const;

/** Connect only to addresses the guard approved, using the very lookup result that opens the socket. */
export function pinnedFetchTransport(
  requester: typeof httpsRequest = httpsRequest,
  resolve: Resolver = host => lookup(host, {all: true, verbatim: true})
): FetchTransport {
  const approved: LookupFunction = (host, options, callback) => {
    resolve(host).then(addresses => {
      if (addresses.length === 0 || addresses.some(({address}) => isReservedAddress(address))) {
        throw new Error('UPSTREAM_ERROR');
      }
      const list = addresses.map(({address}) => ({address, family: isIP(address)}));
      if (options.all) callback(null, list);
      else callback(null, list[0]!.address, list[0]!.family);
    }).catch(cause => callback(cause as NodeJS.ErrnoException, '', 0));
  };
  return (url, {headers, signal, maxResponseBytes = MAX_BODY_BYTES, timeoutMs = HTTP_TIMEOUT_MS}) =>
    new Promise((accept, reject) => {
      const request = requester(guardedURL(url), {
        // A shared agent could reuse a connection established outside this lookup policy.
        agent: false, method: 'GET', headers: {'User-Agent': 'facetsieve', ...headers, 'Accept-Encoding': 'gzip, deflate, br'}, lookup: approved,
        timeout: timeoutMs, ...(signal ? {signal} : {})
      });
      request.on('error', reject);
      request.on('timeout', () => request.destroy(new Error('UPSTREAM_ERROR')));
      request.on('response', response => {
        const encoding = String(response.headers['content-encoding'] ?? 'identity').trim().toLowerCase();
        let body: Readable = response;
        if (Object.hasOwn(decoders, encoding)) {
          const decoder: Transform = decoders[encoding as keyof typeof decoders]();
          pipeline(response, decoder, () => {});
          body = decoder;
        } else if (encoding !== 'identity') {
          response.destroy();
          reject(new Error('UPSTREAM_ERROR'));
          return;
        }
        let length = 0;
        const stop = () => { response.destroy(); body.destroy(); };
        accept({
          get status() { return response.statusCode ?? 0; },
          get bodyBytes() { return length; },
          redirected: false,
          cancel: stop,
          async text() {
            const chunks: Buffer[] = [];
            try {
              for await (const chunk of body as AsyncIterable<Buffer>) {
                length += chunk.length;
                if (length > maxResponseBytes) throw new Error('UPSTREAM_ERROR');
                chunks.push(chunk);
              }
            } catch (cause) {
              stop();
              throw cause;
            }
            return new TextDecoder().decode(Buffer.concat(chunks, length));
          }
        });
      });
      request.end();
    });
}

# Embed the Streamable HTTP handler

Review [untrusted selected text](review.md#untrusted-selected-text) before passing API results to an agent with other tools.

Use `createFacetHttpHandler` to serve a reviewed set of REST-backed tools from
an existing Node application. The library returns a Fetch-compatible
`{fetch, close}` object. It opens no socket. The application supplies TLS,
routing, authorization and a transport for approved upstream requests.
The handler uses the MCP SDK's modern `2026-07-28` protocol. Legacy clients
can use the separate stdio entry.

## Application integration

Create **one handler per shared policy and budget** at application startup.
This example expects an application-provided verification function. It must
check the caller's credentials and permission to use every tool in this
handler, and return a boolean.

```js
import {loadTools} from '@aidenerdogan/facetsieve';
import {
  createFacetHttpHandler, nativeFetchTransport
} from '@aidenerdogan/facetsieve/server';

export function configureMcp(policyText, upstreamCredentials, verifyAccess) {
  const tools = loadTools(policyText, upstreamCredentials);
  return createFacetHttpHandler(tools, nativeFetchTransport, {
    endpoint: 'https://mcp.example.org/mcp',
    async authorize(headers) {
      const authorization = headers.get('authorization');
      if (!authorization) return false;
      return verifyAccess(authorization);
    },
    limitsJSON: JSON.stringify({
      maxConcurrent: 2,
      callsPerMinute: 30,
      maxSessionBytes: 1048576
    })
  });
}
```

By default all callers share one rate and concurrency allowance. To keep one
caller from starving the others, pass `partition(headers)` returning a stable
caller name (at most 256 characters) for each authorized request. Derive the name from a verified identity. Never trust a caller-selected header or store a raw credential as the name. Lower
`callerMaxConcurrent` and `callerCallsPerMinute` in `limitsJSON`. Each name then
has its own buckets in addition to the server-wide limits, which still cap the
sum. A rejected or throwing `partition` returns HTTP 403 before any work.
Both caller limits default to the server-wide maxima, so lower them (for example `callerMaxConcurrent: 1`) or one caller can still take every slot.
The handler tracks up to 1,024 callers and forgets idle ones. If no slot can
be reclaimed, a new caller receives `BUSY` until capacity returns. Every authorized caller still shares the
upstream credential, so keep it narrowly scoped.

Route each matching HTTP request to `await handler.fetch(request)` and return
the resulting web `Response` unchanged. Pass the original unread body and
propagate disconnects through `request.signal`. Call `await handler.close()`
during shutdown. Closing aborts in-flight SDK exchanges and subsequent requests
receive HTTP 503.

## Request checks

1. Supply a canonical absolute HTTPS URL with an exact path. Credentials,
   query strings, fragments and wildcard hosts are invalid. The request URL
   must match. Its `Host` header must identify the same authority, including
   any non-default port. Preserve the actual incoming authority when adapting
   from HTTP/2 or a trusted reverse proxy. The handler ignores forwarded
   headers for routing.
2. Native MCP clients can omit `Origin`. When present, it must equal the
   endpoint's HTTPS origin, including its port. Empty, opaque and cross-origin
   values fail. The handler adds no cross-origin permissions.
3. Only POST is accepted. The required `authorize` callback receives a copy
   of the headers before the SDK reads the body. It runs on every exchange,
   including discovery and listing. Only a literal `true` or a promise
   resolving to `true` grants access. Exceptions and other values deny
   access. Rejected endpoint, authority, origin and authorization checks return
   an empty HTTP 403. The application should bound time spent verifying access.
4. The SDK limits incoming POST bodies to 2 MiB and rejects legacy handshakes.
   Subscription streams are disabled. Responses carry `Cache-Control: no-store`.
   Host credentials and request headers are never copied into REST requests.
   Upstream credentials come from the policy and explicit credential map.

## Scope of limits

The SDK constructs a new server instance for each request. Concurrency,
rolling invocation rate and successful content-byte consumption remain shared
across every client and tool using **the same handler**. The optional
`limitsJSON` string can lower the defaults. The optional `onMetric` callback
receives only outcome, elapsed milliseconds and output bytes.

`maxSessionBytes` counts successful compact UTF-8 content for the handler's
entire lifetime. Results spend the budget in completion order. A result
that no longer fits returns `OUTPUT_TOO_LARGE` without a partial view. Fewer
than two remaining bytes cause `BUSY` before upstream work. A fresh handler
starts a new budget. Use separate handlers for distinct access policies and
external coordination for quotas across processes or replicas.

Tool admission limits do not cover incoming connections, authorization work
or discovery traffic. Apply request deadlines and traffic controls at the
hosting layer. The module includes no identity provider, tenant routing or
HTTP listener. To exercise it with the official SDK and controlled Fetch
requests, run `npm run build && node --test test/http.test.mjs` in a checkout.

# Operate the Node server

Review [untrusted selected text](review.md#untrusted-selected-text) before passing API results to an agent with other tools.

## Choose runtime controls

| Control | Node | Python |
| --- | --- | --- |
| Manifest formats, typed views and 1.1 pagination | Yes | Yes |
| Startup SHA-256 pin | File or compact policy directory | File |
| Address-checked HTTPS connection | Opt in with `--deny-private-addresses` | Use network egress controls |
| Admission limits | Lower defaults with `--limits`. Partition authenticated callers in HTTP. | Built-in runtime limits |
| Command | Local npm binary or direct Node entry point | Virtual environment's `facetsieve-python` |

Both distributions install a `facetsieve` command. Use explicit executable paths in desktop hosts. Compare [deployment checks](deployment.md) before switching runtimes.

## Lower the limits

Use a separate [limits file](../examples/limits.json) to tune a deployment without changing the policy that reviewers approved.

```sh
node dist/main.js serve examples/github.json --limits examples/limits.json
node dist/main.js serve examples/catalog --modern-only --limits examples/limits.json
```

Each invocation starts a stdio server and waits for client input. Order the options `--modern-only`, `--deny-private-addresses`, `--limits`, `--policy-sha256`.

### Refuse private destinations

Run `facetsieve inspect policy.json --destinations` locally and verify every host and credential reference with the service owner. Check paths and query bindings in the original policy too. A syntactically valid hostname can resolve to an internal address. Even a public server can receive and misuse a credential. Restrict outbound connections at the network layer and give each service a narrowly scoped credential. Protect the process environment, including trust roots, proxy settings and Node startup options.

A policy names its host, but DNS decides where it points. `serve --deny-private-addresses` (or `pinnedFetchTransport()` in the Node API) connects through `node:https` with a lookup that validates the very address used for the socket, so a host that rebinds between a check and the connection cannot reach a private target. It refuses private, loopback, link-local, carrier-grade NAT, multicast, site-local, Teredo and otherwise reserved addresses, and looks inside IPv4-mapped, NAT64 (`64:ff9b::/96`), 6to4 and SIIT forms for a private IPv4 address. Redirects are never followed, gzip, deflate and brotli bodies are decoded under the same byte limit, and an unknown content encoding fails the call. Leave the flag off for internal APIs that legitimately live on private addresses. The Python server has no equivalent option.

`denyPrivateAddresses(transport)` wraps any custom transport with a check made before the connection. It cannot stop a rebinding host, so prefer `pinnedFetchTransport()` and keep an egress policy as defense in depth.

| Setting | Default and maximum | Scope |
| --- | ---: | --- |
| `maxConcurrent` | 4 | In-flight tool calls |
| `callsPerMinute` | 60 | Admitted calls in a rolling minute |
| `timeoutMs` | 10,000 | All upstream pages, headers and bodies |
| `maxResponseBytes` | 2,097,152 | Decompressed body and UTF-8 text |
| `maxSessionBytes` | 9,007,199,254,740,991 | Successful compact text and any structured copies across all tools |
| `callerMaxConcurrent` | 4 | In-flight calls per named caller, only with an [HTTP `partition`](http.md) |
| `callerCallsPerMinute` | 60 | Admitted calls per named caller in a rolling minute, only with an HTTP `partition` |

Supply any subset of the keys as positive safe integers. Unknown keys, duplicates, invalid types and attempts to raise the ceilings fail startup. Explicit limits apply to Node REST-backed tools. The Python server and stdio proxy have their own fixed limits.

[Profile 1.1](profile-1.1.md) charges the combined compact size of text and any structured copy. A successful result must fit the policy's per-call `maxBytes` and the remaining session budget. Concurrent calls spend the latter in completion order. A result too large for the remaining balance returns `OUTPUT_TOO_LARGE` and consumes no bytes. Below two remaining bytes the server returns `BUSY` before contacting an upstream. A budget of 1 disables upstream calls. An error still takes space on the wire. The session counter excludes errors, protocol framing, tool schemas and metadata.

The budget lasts for one server or [HTTP handler](http.md) instance, including all its clients. Restarting resets the counters. Use separate instances and external accounting where callers require separate quotas or multiple replicas share a deployment.

## Observe aggregate behavior

See [metrics](metrics.md) for the built-in collector and Prometheus format.

```js
import { readFileSync } from 'node:fs';
import { loadTools } from '@aidenerdogan/facetsieve';
import { serveFacetStdio, nativeFetchTransport } from '@aidenerdogan/facetsieve/server';

const tools = loadTools(readFileSync('github.json', 'utf8'));
const counts = { success: 0, error: 0, busy: 0, budget: 0 };
const server = serveFacetStdio(tools, nativeFetchTransport, {
  legacy: true,
  limitsJSON: '{"callsPerMinute":30}',
  onMetric({ outcome, durationMs, outputBytes }) {
    counts[outcome]++;
  }
});
```

The optional callback receives the outcome, elapsed milliseconds and content bytes including fixed errors. It receives no tool names, arguments, credentials or response text. Keep callbacks fast and send metrics only to a destination you control. Avoid stdout on a stdio server. No exporter is enabled by default.

## Build and run a container

From a source checkout, verify the included fixture without network access at runtime.

```sh
docker build -t facetsieve-local .
docker run --rm --network none --read-only facetsieve-local preview examples/github.json open_pulls '{"count":2}' examples/pulls.json
```

To serve a reviewed file over stdio, allow the container to reach its upstream and use a read-only mount. The image runs under the unprivileged Node account. Ensure the policy is readable by that account. Avoid allocating a terminal.

```sh
docker run --rm -i --read-only --cap-drop=ALL \
  --mount "type=bind,src=$PWD/examples/github.json,dst=/app/policy.json,readonly" \
  facetsieve-local serve /app/policy.json
```

This image starts the Node CLI. The separate Streamable HTTP handler runs inside your application, which must enforce TLS, caller access and inbound traffic limits.

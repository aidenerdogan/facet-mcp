# Operate the Node server

## Lower the limits

Use a separate [limits file](../examples/limits.json) to tune a deployment without changing the policy that reviewers approved.

```sh
node dist/main.js serve examples/github.json --limits examples/limits.json
node dist/main.js serve examples/catalog --modern-only --limits examples/limits.json
```

Each invocation starts a stdio server and waits for client input. If you use both options, put `--modern-only` first.

| Setting | Default and maximum | Scope |
| --- | ---: | --- |
| `maxConcurrent` | 4 | In-flight tool calls |
| `callsPerMinute` | 60 | Admitted calls in a rolling minute |
| `timeoutMs` | 10,000 | All upstream pages, headers and bodies |
| `maxResponseBytes` | 2,097,152 | Decompressed body and UTF-8 text |
| `maxSessionBytes` | 9,007,199,254,740,991 | Successful compact text and any structured copies across all tools |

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

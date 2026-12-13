# Collect Node tool metrics

Use `createFacetMetrics()` to count outcomes and output bytes and measure latency across a set of REST tools. The collector keeps fixed-size counters and a histogram in memory. It opens no listener, writes no files and sends no telemetry.

## Connect a collector

In an application with a local `github.json` policy, attach the callback at startup.

```js
import { readFileSync } from 'node:fs';
import { loadTools } from '@aidenerdogan/facetsieve';
import {
  createFacetMetrics, nativeFetchTransport, serveFacetStdio
} from '@aidenerdogan/facetsieve/server';

const metrics = createFacetMetrics();
const tools = loadTools(readFileSync('github.json', 'utf8'));
const server = serveFacetStdio(tools, nativeFetchTransport, {
  legacy: true,
  onMetric: metrics.onMetric
});

export function readCounters() {
  return metrics.snapshot();
}
```

The same callback works with `createFacetServer` and [`createFacetHttpHandler`](http.md). Reuse a collector across servers only if you want combined counts. Each collector starts at zero. Reading a snapshot returns an independent copy and leaves all counters intact. Keep stdout reserved for MCP messages when using stdio.

## Interpret the counts

`metrics.snapshot().calls` and `metrics.snapshot().outputBytes` each contain four counters.

| Outcome | Meaning |
| --- | --- |
| `success` | The complete approved result fit both call and session limits. |
| `error` | Execution failed, including invalid input, upstream failures, view mismatches and per-call or field byte limits. |
| `busy` | Concurrency or rolling rate limits prevented admission. |
| `budget` | The remaining session budget blocked a call or its complete result. |

A call that fetches several pages counts once. The byte counters include compact UTF-8 text, fixed error text and any approved structured copy. They exclude protocol framing, discovery and upstream download sizes. Only successes consume the [session budget](operations.md). For example, a `BUSY` response can appear under `budget` when fewer than two session bytes remain.

`durationMs` includes every measured outcome. Its `count` and `sum` give the number of observations and total elapsed milliseconds. Each entry in `buckets` has an inclusive millisecond upper bound `le` and a cumulative `count`. Calls over 10 seconds still contribute to the total count and sum. The server rounds each duration to the nearest millisecond. Discovery, unknown tool names, transport authorization and protocol failures before tool dispatch produce no measurement.

Each counter saturates at `Number.MAX_SAFE_INTEGER`. Measurements with unknown outcomes or negative, fractional or unsafe numeric values are ignored. Extra metadata never becomes a label. The collector retains no individual events, tool names, URLs, arguments, caller identities, credentials or content.

## Export Prometheus text

Call `metrics.prometheus()` from an existing, access-controlled monitoring route. This example assumes your application has already authorized the monitoring client. Keep it separate from the MCP route. Aggregate traffic volume and timing can still be sensitive.

```js
export function renderMetrics() {
  return new Response(metrics.prometheus(), {
    headers: {
      'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}
```

The output contains 23 time series, including idle counters. Both `facetsieve_calls_total` and `facetsieve_output_bytes_total` use the four fixed `outcome` values. The `facetsieve_call_duration_seconds` histogram uses seconds, with 12 finite buckets, a `+Inf` bucket, a sum and a count. Its only label is the bucket boundary `le`.

For example, this PromQL expression estimates the 95th percentile over five minutes across all observed outcomes.

```promql
histogram_quantile(0.95, sum by (le) (rate(facetsieve_call_duration_seconds_bucket[5m])))
```

# Benchmarks

## Public API results

On 14 December 2026 we tested the published **FacetSieve 1.5.0** packages with 54 fixed inputs across [20 catalog tools](catalog.md) and 15 public API hosts. We compared compact source JSON with the text the tool returned, using the `o200k_base` tokenizer. **53 requests succeeded** and yielded 52 distinct response bodies. One Open Library search returned `UPSTREAM_ERROR` at the 10-second deadline, with no HTTP status recorded. We kept it in the failure count and excluded it from size and timing comparisons.

| Successful requests | Count | Source tokens | Result tokens | Median reduction per request |
| --- | ---: | ---: | ---: | ---: |
| All | 53 | 282,120 | 4,740 | **94.2%** |
| Excluding the GitHub API | 41 | 71,506 | 3,536 | 90.8% |
| Source below 100 tokens | 8 | 399 | 194 | 56.7% |
| npm download counts | 3 | 87 | 87 | 0% |

The rows overlap. The median gives each request equal weight. Adding all tokens first gives a **98.3%** reduction, heavily influenced by GitHub responses. One GitHub Actions query alone went from 74,486 tokens to 353. These figures exclude tool descriptions, the MCP envelope, prompts and follow-up calls. The study measured neither billed costs nor answer quality.

### What does a handwritten selector change?

Both handwritten selectors and both FacetSieve runtimes returned byte-identical text on every successful response. If a wrapper already selects the same fields, replacing it saves no additional result tokens. The decision then depends on the value of portable policies, field validation and output limits.

On an Apple M1 Pro, the Node core added a median **4.5 µs** over handwritten selection using the same strict parser and **82.8 µs** over a selector using native JSON parsing. We calculated each difference on the same input after eight warm-ups and 45 timed runs per implementation. This comparison excludes network and process startup time.

### Runtime and load checks

In a separate live run, each published MCP server passed 20 of 20 calls over stdio. All 20 pairs matched on result text. Network timing varied between requests. A local Node HTTP test with a simulated upstream admitted four concurrent calls, returned `BUSY` for excess work and recovered after capacity became available. Two simulated clients shared the 60-start limit and both recovered after the one-minute window. We sent no load tests to public providers.

[Full study and limitations](https://github.com/aidenerdogan/facetsieve/tree/main/benchmark/public-1.5.0) · [Per-tool data](https://github.com/aidenerdogan/facetsieve/blob/main/benchmark/public-1.5.0/tools.csv) · [Reproduce the results](https://github.com/aidenerdogan/facetsieve/blob/main/benchmark/public-1.5.0/REPRODUCE.md)

## Offline performance and cross-language checks

Run these from a source checkout with the root development dependencies
installed. Both commands build the TypeScript project. The measurements and
tests use synthetic data and make no network calls.

```sh
npm run benchmark:offline
npm run test:differential
```

For JSON-only output after a build, use `node benchmark/offline.mjs` and
`node benchmark/differential.mjs`. Set `PYTHON` to the Python executable if
`python3` is unavailable. No tokenizer or Python packages are needed.

## Cost of projection

The [offline benchmark](https://github.com/aidenerdogan/facetsieve/blob/v1.2.0/benchmark/offline.mjs) generated **3,600 records**
for the [GitHub](../examples/github.json) and [GitLab](../examples/gitlab.json)
policies. Each workload includes 1,200 records. Issues and projects are read
one at a time. Pull requests are grouped into pages of five. The records
include nested users, labels, varied body lengths, multilingual text and
nullable project descriptions. They are synthetic fixtures with deterministic
values, so their distribution carries no claim about provider traffic.

The benchmark first checked exact equality of all three result envelopes,
including compact text, on 2,640 valid inputs. The checks passed. Each hash in
the command output covers the input JSON, response JSON and expected text in
order, each followed by a newline.

| One pass | Calls | Raw response bytes | View bytes |
| --- | ---: | ---: | ---: |
| Issues | 1,200 | 4,563,206 | 175,377 |
| Pull requests | 240 | 4,754,346 | 110,017 |
| Projects | 1,200 | 1,083,947 | 171,312 |

The table below records one run on 2026-12-12 with Node 24.22.3 on macOS arm64,
Apple M1 Pro. Times are in microseconds **per call**. A pull-request call
processes all five records.

| Workload | Implementation | p50 µs | p95 µs | CPU µs | Peak RSS MiB |
| --- | --- | ---: | ---: | ---: | ---: |
| Issues | Handwritten | 4.12 | 6.92 | 6.11 | 73.17 |
| Issues | Handwritten with strict parser | 20.21 | 31.83 | 22.70 | 79.92 |
| Issues | FacetSieve | 22.00 | 33.87 | 28.48 | 80.64 |
| Pull requests | Handwritten | 26.50 | 32.79 | 28.40 | 86.80 |
| Pull requests | Handwritten with strict parser | 122.67 | 143.58 | 125.37 | 99.30 |
| Pull requests | FacetSieve | 128.04 | 149.04 | 133.50 | 99.64 |
| Projects | Handwritten | 2.21 | 3.08 | 4.15 | 60.31 |
| Projects | Handwritten with strict parser | 12.83 | 15.21 | 15.62 | 66.25 |
| Projects | FacetSieve | 14.38 | 16.71 | 21.04 | 68.09 |

The fastest selector used native `JSON.parse`, fixed property access and
`JSON.stringify`. The second selector changed only the response parser to
FacetSieve's duplicate-aware parser with the 128-container limit. Both controls
assumed valid arguments and response shapes. FacetSieve used `execute` on a
preloaded policy, including argument validation, strict JSON parsing, field
checks, serialization and the output budget. The strict-parser control took
most of the time of the full policy on these inputs. The fixed selectors
provide no equivalent failure guarantees.

Each of the nine measurements ran sequentially in a fresh Node process with
one warm-up pass and five timed passes. This yielded 6,000 timed calls per
single-record workload and 1,200 per list workload for each implementation.
Percentiles use nearest ranks of elapsed `performance.now()` samples. CPU
combines user and system time from `process.cpuUsage()` over the timed loop,
including measurement overhead. Peak resident memory comes from
`process.resourceUsage().maxRSS` and includes process startup, the generated
dataset and warm-up. It cannot isolate allocations per call.

Scheduling, garbage collection, machine load and JIT compilation change the
timings. Rerun on the target machine before setting a performance threshold.
The experiment excludes networking, MCP transport, model work and failed
lookups. See the [public API measurements](https://github.com/aidenerdogan/facetsieve/blob/v1.2.0/EVALUATION.md) for separate
examples of token counts.

## TypeScript and Python differential test

The [generator](https://github.com/aidenerdogan/facetsieve/blob/v1.2.0/benchmark/differential.mjs) uses xorshift32 with four
hexadecimal seeds, `321fabcd`, `9e3779b9`, `deadbeef` and `c0decafe`. It
generates 512 cases per seed. The [Python runner](https://github.com/aidenerdogan/facetsieve/blob/v1.2.0/benchmark/differential.py)
reads exactly the same manifest, caller input and response strings as the
TypeScript implementation. The test compares tool descriptors, request
definitions, complete result envelopes, exact serialized view text and byte
counts. For malformed policies it compares the load failure. A separate
handwritten selector and expected errors check the outcomes, including
validation order, independently of agreement between the two implementations.

Inputs vary Unicode code points, combining marks, escaped control characters,
isolated surrogates, reserved URL characters, optional arguments, escaped
pointer segments, prototype-like aliases, typed and nullable fields, nested
and root lists. Cases include over-limit lists, invalid scalar types, malformed
and duplicate JSON, excessive nesting, a later mismatch after overflow and
views exactly one byte below, at and above the budget.

On 2026-12-12 all 2,048 cases passed on Node 24.22.3 with Python 3.9.6.
The corpus SHA-256 was
`fd1a48aece20366451323d4c986b5b5a0d1f9863730f02f8d3148b8a36aede6c`.

| Expected outcome | Cases |
| --- | ---: |
| Success | 896 |
| `INVALID_INPUT` | 256 |
| `INVALID_RESPONSE` | 128 |
| `VIEW_MISMATCH` | 512 |
| `OUTPUT_TOO_LARGE` | 128 |
| `INVALID_MANIFEST` | 128 |

A mismatch exits nonzero and prints the seed, case index and generated
fixture. The counts reflect deliberate case selection. They cannot estimate
production error rates. This check complements the [shared conformance
cases](https://github.com/aidenerdogan/facetsieve/blob/v1.2.0/conformance/V1.md) and covers only the offline v1 core. Both
implementations are maintained in this repository.

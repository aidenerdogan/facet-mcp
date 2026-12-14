# FacetSieve 1.5.0 · Public API benchmark

Project-run study · 14 December 2026 · macOS arm64 · Apple M1 Pro · Node 26.7.0 · CPython 3.14.7

**Across 53 successful public API responses, the median reduction in result-text tokens was 94.2% versus compact JSON.** The 54 planned inputs covered 20 catalog tools on 15 hosts. One Open Library request failed at the 10-second deadline. Both published servers subsequently passed all 20 standard MCP calls apiece.

Start with verbose APIs such as GitHub Actions and pull requests when the caller needs only the catalog fields. The largest Actions response fell from 74,486 tokens to 353. All three npm download-count responses stayed at 29 tokens each. For an existing integration that already returns the same fields, the measured incremental token saving was zero. The reason to adopt FacetSieve there would be shared policy, validation and output limits.

## How much did the workload matter?

Each input counts once in the primary median. Pooled savings give more weight to long responses. The GitHub API accounts for 74.7% of compact input tokens in this sample.

| Successful captures | Count | Compact tokens | Selected tokens | Median reduction | Pooled reduction |
|---|---:|---:|---:|---:|---:|
| All | 53 | 282,120 | 4,740 | 94.2% | 98.3% |
| Deduplicated by body hash | 52 | 279,930 | 4,719 | 94.0% | 98.3% |
| Excluding the largest response | 52 | 207,634 | 4,387 | 94.0% | 97.9% |
| Excluding api.github.com | 41 | 71,506 | 3,536 | 90.8% | 95.1% |
| Under 100 compact tokens | 8 | 399 | 194 | 56.7% | 51.4% |
| Shipped examples only | 19 | 71,042 | 1,301 | 94.2% | 98.2% |

The subsets overlap and are exploratory. Two different journal identifiers produced the same response. Of the 53 paired successes, 50 used fewer tokens and three tied. Individual reductions ranged from 0% to 99.69%. UTF-8 payloads fell from 924,769 to 16,321 bytes in total, with a median reduction of 94.0%. The views returned 170 records.

**Failure retained.** The standard `book_search` query for “pride and prejudice” returned `UPSTREAM_ERROR` at 10.004 s with no HTTP status recorded, consistent with the configured 10 s deadline. The exact cause is unknown. The two additional queries and both later MCP calls passed. The slower successful variant took 9.686 s. Monitor upstream timeouts separately from policy failures, particularly for search.

## What does projection cost?

The same decoded response was used for all four implementations. Every successful case produced identical UTF-8 result text, checked directly in Node and by SHA-256 across runtimes. Each arm had eight warm-ups and 45 timed repetitions per input. The three Node arms rotated order and the Python arm ran in a separate child process. Local times include input handling within the measured function and serialization, with policies preloaded. They exclude transport, tokenization, process startup and IPC.

| Implementation | p50 | p95 | Maximum |
|---|---:|---:|---:|
| Node native JSON parser + handwritten selector | 13.9 µs | 165.7 µs | 558.1 µs |
| FacetSieve parser + handwritten selector | 88.1 µs | 862.6 µs | 3,002.0 µs |
| FacetSieve Node core | 94.6 µs | 863.0 µs | 3,047.4 µs |
| FacetSieve Python core | 353.8 µs | 4,640.7 µs | 15,417.3 µs |

The table summarizes **per-input medians** across 53 inputs using nearest-rank percentiles. The median paired overhead for Node was 82.8 µs versus native parsing and 4.5 µs versus the same strict parser. Handwritten selectors assume valid shapes and omit policy checks. These timings suggest that parsing explains much of the difference on this sample. The measurements came from one shared laptop, with a separate offline startup check overlapping the last seconds of capture.

## End-to-end MCP calls

Both servers discovered exactly the same 20 tools over stdio using a pinned catalog and protocol `2026-07-28`. One standard query per tool per runtime was issued, alternating which runtime went first. All 20 pairs had matching result-text hashes and met the expected field sets, row bounds and byte limits.

| Runtime | Passed | Startup to discovery, one run | Live p50 | Live p95 | Slowest |
|---|---:|---:|---:|---:|---:|
| Node | 20/20 | 296 ms | 357 ms | 1,520 ms | 1,769 ms |
| Python | 20/20 | 1,188 ms | 429 ms | 1,107 ms | 3,771 ms |

Each live call includes its own network request. Provider latency, request order and caching can affect results. These small samples cannot establish a runtime ranking or an availability target. The separate Node capture pass had a 576 ms median and 1,908 ms p95 for successful guarded requests including projection.

## Local capacity and recovery

The published Node Streamable HTTP handler ran in memory with a simulated 20 ms upstream and the shipped GitHub repository fixture. Each row used a fresh handler, 48 calls in batches, then a successful recovery probe excluded from the table. No load was sent to public providers.

| Simultaneous calls | Accepted | BUSY | Peak upstream | Accepted p95 |
|---:|---:|---:|---:|---:|
| 1 | 48 | 0 | 1 | 28.2 ms |
| 4 | 48 | 0 | 4 | 34.1 ms |
| 8 | 24 | 24 | 4 | 29.9 ms |
| 16 | 12 | 36 | 4 | 26.4 ms |

With a per-caller cap of one, a second call from the occupied caller was rejected while another caller succeeded. A separate 61-call run accepted the first 60. A follow-up using two clients and all 20 fixture tools confirmed that the clients shared the limit. An injected HTTP 503 on call seven returned one upstream error and counted toward the limit. Calls 61 and 62 returned `BUSY` without upstream work. All 20 calls after a 61-second wait succeeded.

**Operational advice.** Bound concurrency at the client, coordinate across clients sharing one handler, and account for the rolling 60-start limit even when requests fail. Avoid immediate retry loops. The local checks exercise admission and recovery only. They cannot estimate production throughput, sustained memory use or WAN latency.

## Scope and reproducibility

The [measurement plan](plan.md) defines the primary metric. The 54 fixed public GETs comprised the 20 shipped inputs and two more for each of 17 parameterized tools. Calls were sequential and paced. The capture used a 2 MiB body limit and 10 s deadline. No customer data, credentials, paid model calls or preserved provider bodies were needed. Only public inputs, timing samples, counts, result status and hashes are included.

Token counts use `js-tiktoken` 1.0.21 with `o200k_base` over compact JSON and selected text. These numbers exclude the MCP envelope, schemas, model prompts, caching, retries and follow-up calls. The study did not measure full-session cost, downstream answer quality or a private production traffic mix. A useful next test would replay representative sanitized tasks and compare answer accuracy and total billed tokens, including any recovery calls when the selected fields prove insufficient.

[Reproduction guide](REPRODUCE.md) · [Inputs and timings](results.csv) · [Per-tool results](tools.csv) · [MCP calls](stdio.csv) · [Summary](summary.json)

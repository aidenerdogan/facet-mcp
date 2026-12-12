# FacetMCP 1.0 evaluation

The main benefit is a policy that different implementations can test against the same examples. Field selection itself is straightforward to reproduce. The [roadmap](ROADMAP.md) connects findings from three reviews of 0.1 to release decisions. The [original evaluation](EVALUATION-v0.1.md) and [acceptance evidence](acceptance/evidence.json) are historical.

## Public API measurements

On 2026-12-12 the benchmark issued one unauthenticated GET per row through the reference HTTP executor. It compared compact JSON for the full response to the complete projected content text, using the o200k_base tokenizer. A separate handwritten selector produced byte-identical output on every row. [Raw counts and hashes](benchmark/results.json) identify the public records without storing their contents.

| Workload | Raw bytes | View bytes | Raw tokens | View tokens |
| --- | ---: | ---: | ---: | ---: |
| GitHub issue 45334 | 5,195 | 167 | 1,413 | 38 |
| GitHub open pulls, 5 rows | 84,721 | 500 | 22,691 | 124 |
| GitLab project 278964 | 1,246 | 291 | 337 | 55 |
| PyPI httpx metadata | 121,454 | 35 | 52,032 | 14 |

These are four illustrative queries. PyPI includes a large file history, so aggregating all the results would overstate the benefit for smaller records. The model receives less information. The PyPI view can identify the version but cannot explain compatibility or list wheels. Network downloads still include the full response. Token counts exclude framing, schema discovery, retries and other context. The experiment measures neither task quality nor price, latency, maintenance effort or advantage over a configured gateway.

An earlier independent core replay on 100 public github/docs issue records including 67 pull requests went from 505,446 to 14,251 compact bytes. Adding the body rejected 51 results at 1,024 bytes, 17 at 2,048 and 5 at 4,096. That sample motivated explicit type checks and bounded lists. It was a single page of mutable records, not a production failure-rate estimate.

From a checkout with root dependencies installed, reproduce the four public queries with

```sh
npm ci --prefix benchmark --ignore-scripts
npm run benchmark
```

The isolated tokenizer uses no model API. Live responses change. Compare the response hashes before interpreting differences. The benchmark aborts on a failed call or a mismatch with the handwritten output.

## Release checks

The v1.0.0 candidate passed 250 Node tests and 114 shared core cases in each language (31 original and 83 additional). The release checks use the installed executable as well as the source build.

- `npm test` builds the TypeScript project and runs offline tests with injected responses, subprocess stdio, CLI previews, exact envelope comparisons, rate and byte boundaries and both portable corpora.
- `python3 implementations/python/run_conformance.py` runs the same [0.1](conformance/README.md) and [1.0](conformance/V1.md) core cases. Python uses a simulated transport. These two implementations share a specification and project maintainers.
- `FACET_LIVE_ACCEPT=1 npm run test:live` starts the production server against GitHub, GitLab and PyPI. It verifies tool discovery, names, versions, result shapes and budgets with the official SDK. Run `FACET_LIVE_ACCEPT=1 node acceptance/release.mjs /absolute/path/to/installed/package` to test an extracted installation. Only counts and versions are printed. To rerun the separate legacy-manifest compatibility exercise use `FACET_LIVE_ACCEPT=1 npm run test:live:compat`.

## Alternatives

[ContextForge](https://ibm.github.io/mcp-context-forge/latest/manage/securing/) supports programmable response filters. [Apollo MCP Server](https://www.apollographql.com/docs/apollo-mcp-server) can expose predefined typed GraphQL operations. [FastMCP](https://github.com/PrefectHQ/fastmcp/blob/main/docs/servers/middleware.mdx) offers middleware including response truncation. Choose an existing gateway when its policies, identity management and deployment model already fit. FacetMCP is suited to small, reviewable REST views where an incomplete answer must be rejected. No head-to-head platform benchmark or independent security audit was performed.

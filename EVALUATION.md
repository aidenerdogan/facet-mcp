# FacetSieve technical evaluation

The main benefit is a policy that different implementations can test against the same examples. Field selection itself is straightforward to reproduce. The [roadmap](ROADMAP.md) connects findings from three reviews of 0.1 to release decisions. The [original evaluation](EVALUATION-v0.1.md) and [acceptance evidence](acceptance/evidence.json) are historical.

## 1.5.0 public API study

The [project benchmark](benchmark/public-1.5.0/README.md) paired both published runtimes with two handwritten selectors on 53 successful responses from 15 hosts. All four produced identical result text. One of 54 requests failed at the 10-second deadline. The median reduction from compact JSON was 94.2% across successes and 90.8% after excluding the GitHub API. Three npm download-count responses saved no tokens.

For an integration already returning the selected fields, the measurable trade-off is execution time for policy enforcement. The Node core added a median 4.5 µs per input over handwritten selection with the same strict parser and 82.8 µs over native parsing. The [reproduction guide](benchmark/public-1.5.0/REPRODUCE.md) separates offline analysis from fresh public requests. A maintainer study and consented deployment measurements remain open.

## 1.4 assessment

The [SDK-independent client](interop/README.md) checks 276 replies from the installed server pair. It checks rejection paths without a live upstream, including malformed negotiation, typed arguments and admission. This narrows the risk of a shared SDK hiding a wire discrepancy. It does not replace desktop compatibility testing, independent review or a deployment audit.

The [deployment checks](docs/deployment.md) separate two decisions. Provenance identifies the workflow that produced each release asset. Startup pinning enforces the exact bytes of one previously reviewed REST policy. Neither mechanism establishes that selected text is safe for a model or that callers are authorized.

## 1.3 assessment

The portable contract now includes selected nested records, exact decimal text, optional fields, per-field budgets, page limits and explicitly accounted structured output. Two non-obvious consequences matter for adoption. A structured list consumes twice the compact array size plus ten bytes for the wrapper. A paginated call can issue up to ten upstream GETs, even though the admission counter charges one tool call.

The [advanced generator](benchmark/advanced.mjs) and [Python runner](benchmark/advanced.py) cover 1,024 cases in 32 scenarios against independently specified expected results. The 272 successful and 752 rejected cases reflect the designed test mix. They cannot estimate production success rates. The deterministic corpus hash was `c94c02532813b424ba1dd0b6bebef9946306c8089c3fc0a9a17df5d9622e8212` on both Node 24 and Node 26. Run `npm run test:differential` for these and the previous 2,048 cases.

The release passed 346 Node tests on each version, 30 installed Python tests and all 114 portable cases. The [installed live checks](acceptance/release-1.3.json) repeated the GitHub, GitLab and PyPI examples on both runtimes. The new paged order and API-key tests use controlled responses to avoid transmitting credentials or customer data. They do not establish behavior across arbitrary providers.

## 1.2 assessment

The most useful addition is the ability to review a disclosure change before deploying it. The diff catches changed selectors, changed request bindings and increased limits. It also flags field removals because they can turn a previously rejected record into a successful one. It cannot detect a provider changing the meaning of a field under the same name. Keep representative fixtures and review actual upstream changes.

The [synthetic benchmark](docs/benchmarks.md) compares 2,640 successful calls across three workloads. A direct handwritten selector with the native JSON parser was fastest. Much of the additional cost comes from checking for duplicate members. All three implementations returned identical text on these inputs. The useful comparison for a team is the maintenance cost of a policy and shared checks versus maintaining selectors in its own code.

The TypeScript and Python cores agreed on 2,048 generated cases and passed the 114 portable cases. This measures behavior on the covered inputs. The FastMCP host, Node handler and stdio proxy have different trust boundaries. Their tests use controlled clients and upstreams. No productivity, model accuracy or cost-saving claim follows from byte counts.

The live catalog exercise found that GitLab omitted the archive flag for an unauthenticated project lookup. The original example correctly failed with `VIEW_MISMATCH`. The revised example requests only namespace path, visibility and last activity. The core still rejects missing required fields.

### Installed release checks

The [1.2.0 live checks](acceptance/release-1.2.json) record four calls per installed runtime against GitHub, GitLab and PyPI using both protocol versions. The separate Node catalog check passed 20 public GETs. These are snapshots. Provider availability and response shapes can change. The checks store counts, versions and sizes without raw responses.

Reproduce after building the project and installing the archives in isolated directories. Set `NODE_PACKAGE` to the absolute path of the installed scoped package and `PYTHON_CLI` to the installed Python executable.

```sh
node acceptance/package.mjs "$NODE_PACKAGE"
FACETSIEVE_LIVE_ACCEPT=1 node acceptance/release.mjs "$NODE_PACKAGE"
FACETSIEVE_LIVE_ACCEPT=1 FACETSIEVE_PYTHON_BIN="$PYTHON_CLI" node acceptance/release.mjs "$NODE_PACKAGE"
FACETSIEVE_LIVE_ACCEPT=1 node acceptance/catalog.mjs "$NODE_PACKAGE"
```

The release includes a CycloneDX inventory of Node production dependencies in the tested lockfile. Generate it with `npm sbom --omit=dev --sbom-format cyclonedx | node acceptance/inventory.mjs`. A later install may resolve different transitive dependency versions. The wheel pins its direct dependencies. The Python implementation includes constraints for the tested macOS environment.

## 1.0 public API measurements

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

## 1.0 release checks

The v1.0.0 candidate passed 250 Node tests and 114 shared core cases in each language (31 original and 83 additional). The release checks use the installed executable as well as the source build.

- `npm test` builds the TypeScript project and runs offline tests with injected responses, subprocess stdio, CLI previews, exact envelope comparisons, rate and byte boundaries and both portable corpora.
- `python3 implementations/python/run_conformance.py` runs the same [0.1](conformance/README.md) and [1.0](conformance/V1.md) core cases. Python uses a simulated transport. These two implementations share a specification and project maintainers.
- `FACETSIEVE_LIVE_ACCEPT=1 npm run test:live` starts the production server against GitHub, GitLab and PyPI. It verifies tool discovery, names, versions, result shapes and budgets with the official SDK. Run `FACETSIEVE_LIVE_ACCEPT=1 node acceptance/release.mjs /absolute/path/to/installed/package` to test an extracted installation. Only counts and versions are printed. To rerun the separate legacy-manifest compatibility exercise use `FACETSIEVE_LIVE_ACCEPT=1 npm run test:live:compat`.

## Alternatives

[ContextForge](https://ibm.github.io/mcp-context-forge/latest/manage/securing/) supports programmable response filters. [Apollo MCP Server](https://www.apollographql.com/docs/apollo-mcp-server) can expose predefined typed GraphQL operations. [FastMCP](https://github.com/PrefectHQ/fastmcp/blob/main/docs/servers/middleware.mdx) offers middleware including response truncation. Choose an existing gateway when its policies, identity management and deployment model already fit. FacetSieve is suited to small, reviewable REST views where an incomplete answer must be rejected. No head-to-head platform benchmark or independent security audit was performed.

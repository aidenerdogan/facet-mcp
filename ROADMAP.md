# FacetMCP plan and roadmap

Ship a usable local REST-to-MCP tool whose disclosure rules also run independently of the server. The policy is the portable artifact. A successful lookup returns the complete approved view, and a failed lookup returns a fixed code. Keep those properties as the feature set grows.

## Decisions from the three reviews

| Finding | Decision for 1.0 | Release evidence |
| --- | --- | --- |
| Claude and Gemini found that one record per process excludes common searches. | Accept multiple named tools, optional query arguments and bounded lists of records. Keep fixed HTTPS origins and read-only requests. | Multi-tool discovery and calls, query encoding and list rejection tests |
| The independent replay found byte-identical handwritten output, frequent overflow with long bodies and unreported scalar type changes. | Support typed fields and nullable values. Keep atomic rejection. Compare a handwritten baseline and raw responses across providers. | Type drift and overflow cases, reproducible benchmark with token and byte counts |
| Claude and the independent review identified unbounded network work. | Bound elapsed time, decoded response bytes, concurrency and invocation rate. | Controlled transport and admission tests |
| Gemini flagged client compatibility, naming and install friction. Claude asked for a short demo. | Test both MCP eras, ship a scoped installable archive, include a desktop setup and offline preview. Verify distribution identity before any registry publication. | Installed CLI smoke test, client transcripts, package contents |
| All three valued reviewable policies and explicit failure behavior. | Keep v0.1 manifest compatibility and shared TypeScript and Python core checks. Separate history from onboarding. | Old and new corpus runs, migration guide and release notes |

The earlier profile already accepted static query strings. Dynamic values are new. The reviews describe design tradeoffs, not evidence of demand. No adoption, universal host compatibility or security certification is implied.

## Release sequence

1. Freeze versioned manifest semantics and failure behavior. Implement portable projection and request construction in both languages.
2. Integrate the bounded transport, server, CLI and examples. Verify the actual executable with the SDK and controlled responses.
3. Measure compact results on public APIs. Document workloads where size limits reject the result and distinguish local measurements from model performance.
4. Run clean builds, regression and conformance tests, verify the packaged executable, review the diff and publish the tested GitHub release with checksums.

## Acceptance record

| Gate | How to verify |
| --- | --- |
| Preserved disclosure rules | [Portable vectors](conformance/V1.md), [projection tests](test/policy.test.mjs) and [process transcripts](conformance/PROCESS.md) |
| Bounded execution and compatibility | [Resource tests](test/runtime.test.mjs), [dual-era clients](test/compat.test.mjs) and [live runner](acceptance/release.mjs) |
| Usable distribution | [Preview tests](test/cli.test.mjs), [installed archive smoke test](acceptance/package.mjs), [migration notes](CHANGELOG.md) |
| Honest baselines | [Results and limitations](EVALUATION.md) and [reproduction code](benchmark/run.mjs) |

## 1.2.0 delivery

The authoring and integration work planned for 1.1 and 1.2 ships together. The package version advances while REST policies remain on the 1.0 grammar.

| User need | Delivered | Evidence |
| --- | --- | --- |
| See which data changes in a policy update | [Offline inspection and CI gate](docs/review.md), doctor, editor schema and directory loading | [Diff tests](test/review.test.mjs) cover endpoint, input, credential, field, row and byte changes |
| Speed up authoring | Interactive setup, [selected OpenAPI import](docs/import.md) and [20 catalog tools](docs/catalog.md) | [Import](test/openapi.test.mjs) and [catalog](test/catalog.test.mjs) fixtures include rejection cases |
| Use existing applications | [Python wheel and FastMCP registration](implementations/python/README.md), [trusted stdio proxy](docs/proxy.md), [Streamable HTTP embedding](docs/http.md) | Installed-wheel tests, real child processes and controlled SDK sessions |
| Bound resource use across calls | [Deployment limits, aggregate metrics and Docker](docs/operations.md) | [Concurrent budget](test/options.test.mjs) and [HTTP lifecycle](test/http.test.mjs) checks |
| Measure portability and cost | [2,048 generated cases and 3,600 synthetic records](docs/benchmarks.md) | Reproducible seeds, handwritten controls and per-workload results |

## Next decisions

1. **Test with maintainers.** Compare the same tasks against a handwritten wrapper and a gateway. Record time to first valid policy, time to update after schema drift, rejected calls and task completion. Use consented aggregate observations. Publish workloads, sample sizes and failures. Collect no response bodies. Exercise named desktop client versions separately from SDK clients.
2. **Design a versioned policy extension.** Obtain fixtures that require exact decimals, optional selections, nested lists or per-field budgets. Specify missing versus null, escaping, overflows, ordering and total byte accounting. Require matching Node and Python vectors and a migration guide before enabling a new profile. Keep old manifests unchanged.
3. **Evaluate pagination, credentials and structured output independently.** Define page limits, cancellation, per-page failures, authorization boundaries and the byte cost of every result copy. Reject ambiguous behavior. Keep arbitrary headers, writes, runtime expressions, semantic filtering and silent truncation outside this profile.
4. **Improve distribution and independent evidence.** Verify namespace ownership and release identities before registry publication. Add signed build provenance, independent implementation checks, repeatable host tests and trend reporting once comparable runs exist. A third language implementation should have an independent maintainer and a demonstrated consumer.

The Node HTTP adapter needs a host application, and the proxy needs a trusted local upstream. The SDK tests do not establish compatibility with every desktop client. The project makes no claim of a production deployment, adoption or independent certification.

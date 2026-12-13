# FacetSieve plan and roadmap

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

## 1.3.0 delivery

The [1.1 REST profile](docs/profile-1.1.md) covers nested records, optional selections, field budgets, exact decimal strings, bounded page numbers, fixed API-key credentials and structured output. Node and Python share the same semantics on the advanced differential cases. [Metrics](docs/metrics.md) expose aggregate outcomes and durations. This release keeps 0.1 and 1.0 policies valid.

## 1.4.0 delivery

[Deployment verification](docs/deployment.md) covers approved manifest bytes and signed release provenance. A [Go host](interop/README.md) checks installed Node and Python servers over raw stdio. Its wire assertions are independent of both SDKs. It shares project ownership with both implementations. Separate platform and Python jobs remain required before release signing.

## 1.4.1 distribution

Use FacetSieve for both runtimes. Build each archive once, test the installed files, sign their provenance on a version tag and verify those same files before publishing. See [release verification](docs/deployment.md) and [migration](CHANGELOG.md#141).

## 1.5.0 integration checks

- Verify both implementations against the cursor corpus in addition to the original two differential suites. Preserve the explicit continuation indicator so an incomplete response cannot silently look successful.
- Require field-level text review, opt-in destination inspection, pinned startup and bounded HTTP caller accounting. Keep Node-specific controls visible in the [runtime comparison](docs/operations.md#choose-runtime-controls).
- Separate SDK, CLI and desktop evidence. For each desktop build, record discovery, tool traces, host validation, server rejection and restart behavior. Track blocked sessions separately.
- For comparison work, report both a native handwritten selector and a selector using the same strict parser. Distinguish the cost of parsing from selection and report correctness alongside size reduction.

## Next decisions

1. **Test with maintainers.** Compare the same tasks against a handwritten wrapper and a gateway. Record time to first valid policy, time to update after schema drift, rejected calls and task completion. Use consented aggregate observations. Publish workloads, sample sizes and failures. Collect no response bodies. Exercise named desktop client versions separately from SDK clients.
2. **Validate real deployments.** Track provider drift, timeouts and budget rejections at consented pilot sites. Measure latency and maintenance effort against a gateway under the same workload.
3. **Evaluate further extensions.** Measure cursor pagination against real providers. Require real workloads for arithmetic or new authentication schemes. Keep arbitrary headers, writes, semantic filtering and silent truncation outside this profile.
4. **Maintain release trust.** Verify the release commit independently of the download, review dependency updates and seek external implementation reviews. Track support for signed tags and independent approvals separately from build provenance.

The Node HTTP adapter needs a host application, and the proxy needs a trusted local upstream. The SDK tests do not establish compatibility with every desktop client. The project makes no claim of a production deployment, adoption or independent certification.

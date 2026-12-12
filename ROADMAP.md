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

## After 1.0

- **1.1 candidate** — Pilot with teams maintaining multiple tools. Measure authoring time, schema changes, rejection rates, latency and task success against a handwritten wrapper and a gateway. Collect consented feedback without retaining payloads. Publish a verified registry package when an owned namespace and release credentials are available.
- **1.2 candidate** — Integrate the policy with an existing gateway or FastMCP, run an independently maintained implementation against the shared corpus, and test interoperability across named desktop host versions. Evaluate a full Python server against demand.
- **Research** — Evaluate exact decimals, scoped credential providers, pagination and structured MCP output with explicit accounting for every copy. Require concrete use cases, portable encodings and disclosure tests before extending the contract. Keep writes, expression execution, automatic truncation, semantic redaction and general orchestration outside this profile.

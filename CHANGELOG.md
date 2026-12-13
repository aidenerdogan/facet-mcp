# Changelog

## Unreleased

- Label potentially textual fields during inspection. Use `inspect --destinations` for an offline host and credential reference check. The default report keeps both private.
- Tighten shipped examples with explicit string limits and enums. Existing policy files are untouched. Review and re-pin any example you replace.
- Refuse new callers if the HTTP partition table is full. Recheck cancellation and shutdown after asynchronous caller lookup.
- Offer an optional policy pin in registry metadata and accept either a separate digest argument or `--policy-sha256=DIGEST` in both CLIs.
- Check coverage, cursor parity and compatible SDK versions in CI. Require version tag ancestry on main for attestations and registry uploads.

- Add `request.pagination.cursor` to 1.1 policies for providers that return an opaque next-page token. Node and Python agree on 336 generated cursor cases (`node benchmark/cursor.mjs`). Numbered pagination is unchanged.
- Add `--explain` (last argument, not for `proxy`) to print the location and rule behind a rejected policy, import or startup. `doctor` adds a `detail` field. Without the flag, errors retain the fixed diagnostic format.
- Pin a policy directory with `digest` and `--policy-sha256` (Node CLI). The digest covers the compact bundle the directory loads as.
- Import OpenAPI documents that carry `x-` extensions or a `default` response.
- Add `proxy --pass-env NAME` so the launcher can give the trusted child named variables. Policy files still cannot reach the environment.
- Add `serve --deny-private-addresses`, `pinnedFetchTransport()` and `denyPrivateAddresses()` to refuse hosts that resolve to reserved addresses. The pinned transport validates the address actually used to connect, so DNS rebinding cannot bypass it.
- Add an HTTP `partition` option with `callerMaxConcurrent` and `callerCallsPerMinute` limits. Set them below the shared ceilings to reserve capacity for other callers.
- Declare compatible dependency ranges (`@modelcontextprotocol/*` ^2.4.0, FastMCP, `mcp` and `httpx2` below the next major). The Node suite passes on SDK 2.5.0. The Node lockfile keeps 2.4.0.
- Read response bodies into growing chunks instead of one 2 MiB buffer per call.
- Add a `test:coverage` script with a coverage floor, issue templates, SECURITY.md and CONTRIBUTING.md.

## 1.4.2

- Add MCP Registry metadata for both runtimes and a required local manifest path. Read the [client setup guide](https://aidenerdogan.github.io/facetsieve/clients.html).
- Add the Python console alias `facetsieve` for uvx. Existing `facetsieve-python` commands keep working. Prefer isolated environments when using both runtimes.
- Publish documentation from the repository and support verified registry releases through GitHub Actions. Manifest semantics and projection rules are unchanged.

## 1.4.1

FacetMCP is now **FacetSieve**. If you installed an earlier GitHub archive, update host configurations, imports and dashboards.

| Surface | Through 1.4.0 | 1.4.1 |
| --- | --- | --- |
| GitHub | `aidenerdogan/facet-mcp` | `aidenerdogan/facetsieve` |
| npm package | `@aidenerdogan/facet-mcp` | `@aidenerdogan/facetsieve` |
| Node command and MCP name | `facet-mcp` | `facetsieve` |
| Python distribution and import | `facetmcp` | `facetsieve` |
| Python core module | `facetmcp_core` | `facetsieve_core` |
| Python command | `facet-mcp-python` | `facetsieve-python` |
| Prometheus prefix | `facet_mcp_` | `facetsieve_` |

The PyPI project named `facet-mcp` belongs to a different project. Install `facetsieve` for this implementation. Existing manifests, `facetVersion`, policy digests and Node API function names are unchanged. The live test scripts now use `FACETSIEVE_LIVE_ACCEPT` and `FACETSIEVE_PYTHON_BIN`.

Earlier releases and their provenance retain the original repository identity. Use the corresponding tagged source for historical checks.

## 1.4.0

- Add optional `--policy-sha256` startup checks and a `digest` command to both CLIs. A mismatch prevents the server from starting. The manifest grammar stays unchanged.
- Run a Go standard-library host against installed Node and Python processes across both MCP versions. Check 276 replies, admission, wire shape and process shutdown.
- Build and install release files in CI. Attest version-tag artifacts in a separate job with no checkout or package execution. See [verification and deployment](docs/deployment.md).

## 1.3.0

- Opt in to [manifest 1.1](docs/profile-1.1.md) for nested objects and lists, optional fields, exact decimal strings and field byte budgets. Both cores accept the same policy.
- Fetch up to ten numbered pages under one response allowance and deadline. Replay fixtures using multiple `preview` arguments. Treat incomplete results as failed calls.
- Allow a fixed API-key header and opt-in structured MCP results. Charge both content copies. Update schema checks, inspection and policy diffs.
- Add [aggregate Node metrics](docs/metrics.md), Python callbacks and 1,024 advanced differential cases.

Existing 0.1 and 1.0 manifests keep their behavior. The Node native fetch adapter now reports a numeric `bodyBytes` count after reading a body. The optional property lets custom transports report decompressed sizes too.

## 1.2.0

This release combines the policy authoring and integration milestones. The package version is independent of the manifest version. Existing 0.1 and 1.0 REST policies require no edits.

- Review policies offline with `inspect`, `doctor`, `validate --offline` and `diff --fail-on-risk`. Start with the editor schema, interactive setup, a directory of bundles or a selected OpenAPI GET.
- Use the Python wheel as a standalone FastMCP stdio server or register tools on an existing host.
- Project a trusted local MCP server's JSON text through an explicit proxy allowlist. Embed a modern Streamable HTTP handler in a Node application with a required authorization callback.
- Set lower limits and a cumulative content budget for Node REST tools. Observe outcomes, durations and byte counts through an optional callback.
- Add a non-root container build, 20 fixture-backed tools, generated cross-language checks, synthetic performance measurements and cross-platform CI.

**Upgrade notes.** The server now identifies itself as 1.2.0. Update tests that pin the server version. The MCP client SDK is a production dependency of the Node proxy. The CLI still accepts the single-file shorthand. Directory loading, interactive setup, HTTP hosting and proxying are opt-in. Server budgets reset on restart. See [operations](docs/operations.md).

## 1.0.0

- Expose up to 64 named tools from a single local policy. Invalid entries prevent the entire bundle from loading.
- Bind required or optional arguments to fixed query keys. Select bounded lists of records and enforce scalar types, string choices, length and nullability.
- Bound HTTP time and response bytes. Share concurrency and rolling invocation limits across tools. Return the fixed `BUSY` result when admission fails.
- Add `init`, `validate`, offline `preview` and `serve`. Distribute the scoped Node package as an installable archive through GitHub Releases.
- Support modern and initialized legacy stdio clients on 1.0 manifests. Add portable TypeScript and Python conformance cases and a public three-provider benchmark.

### Migrating from 0.1

Existing 0.1 manifests retain their projection rules and modern-only negotiation. The old `node dist/main.js file.json` form still works. The HTTP and admission limits apply to both versions, so handle `BUSY` and expect `UPSTREAM_ERROR` for oversized downloads or timeouts. Injected transports receive an abort signal. The server identity is now version 1.0.0.

For a single tool, change `facetVersion` to `"1.0"` and ensure at least one field is selected. Add typed rules only where type drift should reject a response. For multiple tools put the five tool members inside each entry of `tools` and keep the version on the outer document. Use `--modern-only` with `serve` to retain the old client policy. Run `validate` and replay representative fixtures with `preview` before deploying.

## 0.1.0

Initial public release with one manifest per tool, object-member JSON Pointers, fixed execution errors, UTF-8 budgets and an experimental Python core. The early design removed configurable headers, standardized ASCII names and URL grammar, and limited selected numbers to safe integers.

[Historical specification](SPEC-v0.1.md) · [Evaluation](https://github.com/aidenerdogan/facetsieve/blob/v1.2.0/EVALUATION-v0.1.md) · [Acceptance audit](https://github.com/aidenerdogan/facetsieve/blob/v1.2.0/acceptance/AUDIT.md) · [Portability decisions](https://github.com/aidenerdogan/facetsieve/blob/v1.2.0/PORTABILITY_DECISION.md)

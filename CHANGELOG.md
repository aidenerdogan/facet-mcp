# Changelog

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

[Historical specification](SPEC-v0.1.md) · [Evaluation](EVALUATION-v0.1.md) · [Acceptance audit](acceptance/AUDIT.md) · [Portability decisions](PORTABILITY_DECISION.md)

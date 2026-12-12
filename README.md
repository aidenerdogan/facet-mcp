# FacetMCP v0.1 overview

This README is an overview. [SPEC.md](SPEC.md) is the canonical normative specification; [EVALUATION.md](EVALUATION.md) assesses the evidence and tradeoffs; [acceptance/AUDIT.md](acceptance/AUDIT.md) maps the acceptance criteria. [CORE.md](CORE.md) contains reference-implementation notes, not a competing contract.

Status: v0.1 includes the accepted 2026-12-01 pre-public-release portability revision and the earlier static-header correction. The offline core, pure request builder and minimal HTTP executor are implemented and tested with an injected transport. The transport-neutral MCP tools adapter is implemented and tested against MCP 2026-07-28 in process. An official `serveStdio` boundary is implemented and tested with a real spawned child process. The production bootstrap for one manifest is implemented and tested without network requests. The narrow FacetMCP v0.1 prototype acceptance gate passed on 2026-11-21 (Europe/Berlin) for GitHub github/docs#45334 and GitLab project 278964; the historical results are mapped in [the acceptance audit](acceptance/AUDIT.md). The clarified protocol criterion is now verified: adapter guards reject unsupported explicit revisions in both tool listing and invocation after modern pinning, using the standard MCP -32022 error.

## Problem and value

API responses often contain more data than a model needs. Handwritten MCP wrappers must repeatedly decide which fields to expose, handle unexpected response shapes, and limit output size. Passing through a raw response makes those decisions implicit.

**Value proposition:** FacetMCP turns a declarative API request and an explicit, size-bounded response view into a standard MCP tool.

v0.1 is limited to single-record scalar projection, such as a GitHub issue's title and state without its body or complete user object. Broader data handling is deferred until the core disclosure boundary is implemented and tested against at least two different APIs.

## Included in v0.1

| Capability | Deliberate limit and reason |
| --- | --- |
| Local JSON manifest | One file defines one tool; load at startup. Keeps configuration reviewable. |
| Standard MCP adapter | Use an existing SDK supporting MCP 2026-07-28 and standard stdio. Proves compatibility with ordinary clients supporting that revision. |
| Input validation | Flat, required string or integer arguments, with bounds and no extra properties. Keeps request construction predictable. |
| One API request per call | HTTPS GET to a fixed host, with path parameters and a JSON-object response. Tests the core idea without write operations or orchestration. |
| Optional API authentication | Resolve one bearer token from a named server environment variable. Keeps credentials out of manifests and model arguments. |
| Explicit projection | Copy only named scalar values into a new, flat object. Avoids accidentally exposing a whole subtree. |
| Bounded output | Enforce a required UTF-8 byte budget on the compact JSON text in the model-visible content block. Reject oversized views rather than silently changing their meaning. |
| Closed failure paths | Return fixed errors without upstream bodies or exception details. Errors must not become a second disclosure route. |

## Manifest example

The example uses GitHub's [Get an issue endpoint](https://docs.github.com/en/rest/issues/issues#get-an-issue). The repository is fixed by the operator; the caller supplies only an issue number. This endpoint can also return a pull request's issue representation.

```json
{
  "facetVersion": "0.1",
  "name": "github_issue_summary",
  "description": "Get an issue's title, state, author and URL in github/docs.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "issue_number": {
        "type": "integer",
        "minimum": 1,
        "maximum": 2147483647
      }
    },
    "required": ["issue_number"],
    "additionalProperties": false
  },
  "request": {
    "method": "GET",
    "url": "https://api.github.com/repos/github/docs/issues/{issue_number}",
    "bearerTokenEnv": "GITHUB_TOKEN"
  },
  "view": {
    "fields": {
      "title": "/title",
      "state": "/state",
      "author": "/user/login",
      "url": "/html_url"
    },
    "maxBytes": 2048
  }
}
```

Required structure: `facetVersion`, `name`, `description`, `inputSchema`, `request.method`, `request.url`, `view.fields` and `view.maxBytes`. Only `request.bearerTokenEnv` is optional within `request`; argument and output names vary by tool. Reject unknown manifest keys, unsupported versions and duplicate JSON keys. No implicit pass-through defaults.

- Tool `name` must be 1–128 ASCII characters using letters, digits, `_`, `-` and `.`; it cannot start or end with `-` or `.`. The portable reserved-name list in [SPEC.md §3.2](SPEC.md#32-tool-names-and-argument-names) is rejected as `INVALID_MANIFEST`; its origin is SDK registry collision avoidance. These tool-name restrictions do not apply to argument names.
- `inputSchema` supports only `type`, `properties`, `required`, `additionalProperties: false`, and applicable `minLength`/`maxLength` or `minimum`/`maximum` bounds. Every argument must be required and bounded. Every `inputSchema.properties` key and URL placeholder name must match `^[A-Za-z_][A-Za-z0-9_]*$`. Property names, unique `required` entries and placeholders must match exactly; repeated occurrences of a valid placeholder are allowed. This restricts names only: Unicode argument values remain supported.
- `request.url` has a literal HTTPS origin and path-only placeholders matching declared arguments. Each placeholder fills one percent-encoded path segment; reject `.` and `..` segments. No credentials in URLs, query templating, caller-supplied headers or redirects.
- `request.headers` is not supported: reject every manifest containing this field as `INVALID_MANIFEST`, regardless of its value. The pure request builder sets `Accept: application/json` for the HTTP executor; there is no configurable-header mechanism. Authentication uses only `bearerTokenEnv`: the request builder constructs the bearer Authorization header from that environment variable. Reject missing/invalid configured tokens, including values containing control characters (U+0000–U+001F or U+007F–U+009F). No ambient credentials or cookie handling are allowed.

Scope correction (2026-11-09): configurable static headers were removed after implementation exposed the ambiguity of recognizing arbitrary credential-bearing headers. This narrows v0.1 and eliminates header-name/value heuristics.
- `view.fields` maps output names to [JSON Pointers](https://www.rfc-editor.org/rfc/rfc6901). Support object-member traversal only, including pointer escaping; no arrays, wildcards or root selection. Selected values may be strings, booleans, null, or safe integers. Selected finite fractional or unsafe numeric values produce `VIEW_MISMATCH`. Missing paths and selected objects/arrays also produce `VIEW_MISMATCH` for the entire call. A present null is retained.
- `view.maxBytes` is a required integer of at least 256, leaving room for fixed errors. It measures only the UTF-8 byte length of the compact JSON text placed in the single model-visible text content block: `UTF8(content[0].text).length`. Count JSON escaping within that text, but not the additional escaping used to carry it inside an MCP message. Exclude MCP wrappers, `resultType`, JSON-RPC framing and SDK-added metadata. The same rule applies to success and error content. This is a per-call text budget, not a total-message, token or session budget.

For a successful call, construct a fresh object containing exactly `title`, `state`, `author` and `url`. The API's `body`, other user properties and newly added fields are never copied. There is no implicit summarization or redaction of the selected strings.

## Execution and MCP boundary

Flow: validate arguments → build request → fetch and parse JSON → project allowed fields → serialize the view as compact JSON text → check the text's UTF-8 byte length → wrap it in an MCP result and return it.

FacetMCP owns manifest validation, request construction, projection and output limits. MCP owns discovery, invocation, message framing and transport; the host owns model integration and user interaction. Normal MCP servers can implement the same filtering manually. FacetMCP makes that policy declarative and reusable.

Baseline: **MCP 2026-07-28**, verified against the official [current-version declaration](https://modelcontextprotocol.io/docs/2026-07-28/learn/versioning) on 2026-11-07. Reuse its [stdio binding](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio); no client extension is required. The implementation must account for these baseline requirements:

- Each request supplies `io.modelcontextprotocol/protocolVersion` and `io.modelcontextprotocol/clientCapabilities` in `params._meta`; `clientInfo` is optional. The SDK handles validation and version errors under the [per-request protocol rules](https://modelcontextprotocol.io/specification/2026-07-28/basic/index#_meta). No legacy `initialize` handshake is required for this baseline.
- Implement [server/discover](https://modelcontextprotocol.io/specification/2026-07-28/server/discover) and advertise the `tools` capability. Expose `name`, `description` and `inputSchema` through `tools/list`; execute through `tools/call`.
- Completed results include `resultType: "complete"`, including tool-execution failures. Successful [tool results](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) contain one text content block holding the projected compact JSON and `isError: false`. v0.1 emits no duplicate `structuredContent`, resource attachments or response-derived metadata. The SDK-owned static `_meta["io.modelcontextprotocol/serverInfo"]` is permitted on MCP wire results; the FacetMCP handler itself adds no metadata. Only the compact JSON text in that block counts toward `view.maxBytes`; protocol fields and metadata remain outside the budget.

The reference adapter uses verified SDK 2.4.0 support for this revision. Older-client compatibility and optional multi-round-trip or subscription features are not prototype requirements.

Failures return `resultType: "complete"` and `isError: true`, with one text block containing compact JSON of the form `{"error":"CODE"}`. Fixed codes are `INVALID_INPUT` for invalid arguments; `UPSTREAM_ERROR` for network failures or non-2xx responses; `INVALID_RESPONSE` for invalid JSON or a non-object root; `VIEW_MISMATCH` for invalid selections; `OUTPUT_TOO_LARGE` for oversized view text. The error JSON text obeys the same byte limit and contains no partial projection, echoed input, upstream text or stack trace. MCP protocol errors remain the SDK's responsibility, are outside this tool-content budget and must not echo tool arguments or upstream data.

The MCP adapter uses the SDK's public custom-params `server.setRequestHandler` overload for `tools/call`, preserving all own argument keys. Undeclared prototype-named keys therefore reach core validation and return fixed `INVALID_INPUT` without an upstream request. Legitimately declared arguments such as `__proto__` remain supported. Malformed parameter envelopes and unknown tool names remain protocol errors.

Duplicate-member boundary: FacetMCP rejects duplicate keys in manifest JSON and direct core `inputJSON`. MCP JSON-RPC is parsed by the SDK before the adapter receives arguments; duplicate wire members are already collapsed (the pinned parser retains the last value). The adapter cannot detect those duplicates and does not provide a custom JSON-RPC parser.

## Security contract

Assume a trusted operator, manifest, adapter process and MCP SDK; treat caller arguments and API responses as untrusted.

The promised guarantee is **field-level output minimization at this adapter's boundary**: a successful result's JSON view contains only explicitly selected scalar values, and the compact JSON text in every tool result's single content block fits its configured budget. The adapter must never attach raw bodies, headers, configured credentials or exception details to results, errors, logs, notifications, resources or metadata. Excluding metadata from the byte budget does not permit data disclosure through it. Runtime diagnostics contain fixed codes only; no raw-response debug mode. The host receives the bounded content and decides how to present it to the model.

This does **not** guarantee that allowed values are safe, truthful or non-sensitive. An upstream API can place secrets or prompt injection in an allowed title; that value passes through unchanged. The adapter is not a prompt-injection defense, semantic data-loss-prevention system, authorization service or sandbox. It does not prevent inferences from allowed fields or error outcomes. It cannot constrain a compromised process, host, dependencies, other tools or the upstream API. GET does not prove an upstream service is free of side effects.

The raw response still reaches server memory. The text limit does not bound the complete MCP message, SDK metadata, response download size, CPU, memory, latency, total session output or client-added context. These are explicitly outside this guarantee.

## Explicitly out of scope

Bounded lists, array selection/traversal, pagination, aggregation and expression syntax are out of scope. Unselected arrays may exist in a raw record but are never traversed or copied. Only object-member JSON Pointers are supported; they are selectors, not an expression language.

No new transport, WASM, custom client, registry, UI, streaming, cryptographic signatures, or CPU/memory quotas. No remote hosting layer, OAuth flows, multi-tenant permissions, write methods, retries, caching, tool chaining, OpenAPI import, custom scripts, LLM transformations or automatic truncation. Each would introduce a separate product or execution concern before the core contract is proven.

## First-prototype acceptance criteria

Offline validation, projection, result envelopes, byte limits, request construction and the HTTP executor are covered by automated tests using injected transports. Modern MCP discovery, listing and calls are tested in process and over official stdio in a real spawned child process, including prototype-key rejection and clean shutdown. The spawned tests are deterministic and perform no live HTTP requests; both public live records and per-request metadata checks passed on 2026-11-21; the original six prototype acceptance criteria below were recorded as passed, mapped in [the acceptance audit](acceptance/AUDIT.md). Run the applicable contract checks for at least two different single-record APIs with different response shapes, using the same runtime configured only through manifests.

1. An unmodified MCP 2026-07-28 client using stdio can call `server/discover`, list the configured tool and complete a call against each API, including the documented GitHub endpoint. Record both API identities, manifests, client/SDK versions, per-request version metadata, results and the UTF-8 byte length of each `content[0].text`; keep credentials out of evidence. Verify required-metadata rejection, unsupported-version errors and `resultType: "complete"` on completed results; protocol fields do not count toward the text budget.
2. Controlled fixtures for both APIs return exactly their declared scalar values (the four example fields for GitHub). Adding or changing undeclared fields leaves the successful result unchanged. Unique sentinel values in excluded fields, nested siblings and headers appear zero times across results, metadata, notifications, stdout and stderr.
3. Deterministic fixtures cover missing fields, selected objects/arrays, present null, malformed JSON, non-2xx responses and network failures. Every failure returns its specified fixed error JSON without partial data. Invalid arguments cause zero HTTP requests; invalid manifests register zero tools. Reject any `request.headers` field as `INVALID_MANIFEST`, including empty objects and null. Reject control characters in configured bearer values. Missing/invalid configured tokens also prevent registration; accepted authentication comes only from `bearerTokenEnv`.
4. ASCII, multibyte Unicode and JSON-escaping fixtures exercise compact view-text sizes of budget minus one, exactly budget and budget plus one UTF-8 bytes. The first two succeed; the last returns only `{"error":"OUTPUT_TOO_LARGE"}` in the text block. Every success or error JSON text fits the budget. Changing MCP wrappers, `resultType`, JSON-RPC framing or non-sensitive SDK metadata must not change the measured text length or size decision. Count escapes inside the view JSON, but exclude its outer-message escaping.
5. An injection string in an excluded field never appears in output; the same string in an allowed scalar appears unchanged when it fits. This verifies the stated boundary without claiming injection prevention.
6. Switching between the two APIs changes only the manifest: endpoint, inputs, authentication reference, selected fields and byte budget. No provider-specific adapter code, scripts, expressions or client changes are allowed. Both live calls and deterministic fixture checks must pass; two records from the same API do not satisfy this gate.

## Scope expansion gate

Keep v0.1 limited to single-record scalar projection. The implementation gate is demonstrated disclosure and size enforcement across at least two manifest-only API integrations, with all acceptance criteria above passing. Bounded lists, arrays, pagination, aggregation and expression syntax cannot be reconsidered before that evidence exists. Passing the gate does not add them to v0.1; any expansion needs a separate scope decision.

The [portable core conformance corpus](conformance/README.md) provides selected executable requirements; run it separately with `npm run test:conformance`.

## Next step: independent portability validation

Obtain independent review of [the specification](SPEC.md) and a clean-room
conformance implementation. [The evaluation](EVALUATION.md) recommends continuing
as a small proposed standard with a frozen reference implementation, without
expanding runtime features. Measure performance before making speed claims.
Deterministic security-contract tests and recorded live interoperability evidence
jointly establish the narrow prototype gate. This does not establish production
hardening, resource isolation, prompt-injection prevention or general-purpose API
support. No additional runtime features are planned in this slice.

## Production invocation

After building (`npm run build`) and installing/linking the npm executable, run:

```text
facet-mcp <manifest-path>
```

An MCP host can also launch `node /absolute/path/to/facet-mcp/dist/main.js /absolute/path/to/manifest.json`.
One process reads exactly one UTF-8 manifest and exposes exactly one tool.
`request.bearerTokenEnv` selects the only credential read and snapshotted by the
core from the explicitly supplied `process.env`. Supply that variable through the
host environment when the manifest requires authentication.

Startup failures emit only `STARTUP_ERROR` followed by a newline on stderr, exit
non-zero, and leave stdout empty. Successful operation has protocol-only stdout
and empty stderr. The runtime uses Node's native fetch with redirects rejected;
the existing executor sanitizes upstream failures. SDK stdio owns EOF shutdown.

Flags, dotenv files, config directories, multiple manifests, stdin manifests,
live reload and credential providers are unsupported. Deterministic bootstrap
tests block native fetch and perform zero network requests. The narrow prototype acceptance gate passed on 2026-11-21 with both live records
and their sanitized per-request protocol metadata recorded in the evidence.

Live checks are opt-in only: `FACET_LIVE_ACCEPT=1 npm run test:live`. They are separate from `npm test`; see `acceptance/evidence.json` for sanitized projected results and byte counts.

## Portable profile adoption — 2026-12-01

The approved pre-public-release v0.1 revision supersedes baseline `ecffd27`;
[SPEC.md](SPEC.md) remains normative. Output aliases use
`^[A-Za-z_][A-Za-z0-9_]*$` and unsigned ASCII lexicographic order. Selected numbers
must be safe integers; finite fractional/unsafe selections return `VIEW_MISMATCH`.
Binary64 parsing and global non-finite rejection remain unchanged. URL validation
uses the explicit ASCII HTTPS grammar, without WHATWG acceptance or IDNA. Static
paths/queries and UTF-8 argument encoding remain supported. General ECMAScript
number formatting and UTF-16 output-name ordering are no longer requirements.

Both recorded GitHub/GitLab examples remain valid. Historical live evidence was
not rerun, is unchanged, and does not prove the new rejection boundaries. Offline
verification covers the adopted restrictions: 31/31 corpus cases in each language
and 115/115 TypeScript tests. The original 20 corpus expectations are unchanged.
This does not establish full Python MCP conformance or production hardening.

Informative: the [portable MCP process transcript corpus](conformance/PROCESS.md)
checks selected stdio boundary and lifecycle behavior separately from core conformance.

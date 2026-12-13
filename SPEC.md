# FacetSieve 1.0

For `facetVersion: "1.1"`, use this base contract with the [normative 1.1 extensions](docs/profile-1.1.md). The extensions take precedence for 1.1 manifests.

This is the normative contract for `facetVersion: "1.0"`. The [0.1 specification](SPEC-v0.1.md) remains the reference for 0.1 manifests. Where this document incorporates specific sections of 0.1, the changes here take precedence. A manifest version is independent of the package and MCP protocol versions.

## 1. Boundary and loading

Operators control manifests and environment credentials. The host, runtime, SDK and transport are trusted. Treat arguments and upstream responses as untrusted. All operator-provided descriptions and schemas are discoverable. Do not put secrets there or in URLs.

Parse JSON per [0.1 §3.1](SPEC-v0.1.md#31-json-and-object-shapes), including duplicate rejection at every depth, binary64 parsing and rejection of non-finite numbers. Reject unknown keys in fixed-shape objects. Reject an invalid manifest as a whole before exposing any tool. The core returns only `INVALID_MANIFEST` on load failure. All comparisons are case sensitive.

In 1.0, manifests, direct argument objects and response documents may contain at most 128 nested JSON containers along any path. Count the root object or array as one. Scalars add no depth. The limit applies to unselected subtrees. Exceeding it is a parse failure at the corresponding boundary.

A document has one of two exact shapes.

- A single tool has `facetVersion`, `name`, `description`, `inputSchema`, `request` and `view`.
- A bundle has only `facetVersion` and `tools`. The latter is an ordered array of 1–64 tools with unique names. Entries have the same five tool members as above and omit `facetVersion`. Discovery preserves declaration order.

Names, reserved tool names and identifiers follow [0.1 §3.2](SPEC-v0.1.md#32-tool-names-and-argument-names). Description is a string. A tool name identifies exactly one policy. Never merge credentials, requests or views across entries.

## 2. Requests

Use the closed schema and bounded string and integer rules of [0.1 §3.3](SPEC-v0.1.md#33-input-schema-and-caller-input). The required array must contain a unique subset of declared names. Missing optional inputs are omitted, with no implicit defaults. Reject extras, invalid types, out-of-range values and unpaired input surrogates. Every declared argument must occur in a path or query binding. Every binding must reference a declared argument.

Use the HTTPS grammar, encoding and bearer rules from [0.1 §§3.4–3.5](SPEC-v0.1.md). Only GET is supported. Every path placeholder fills a complete segment and must be required. Reject dot and double-dot arguments used as path segments. Preserve literal path and query bytes in the request definition. No caller-selected origins, redirects, user headers or ambient credentials. Resolve optional `bearerTokenEnv` at load time from the explicit environment. Never send a token to another tool's origin.

An optional `request.query` object maps fixed ASCII identifier keys to strings containing exactly one placeholder, for example `{"per_page":"{count}","page":"{page}"}`. A nonempty map is incompatible with a literal question mark in the URL. Sort keys in ascending ASCII order, skip absent arguments, and encode present values like path arguments using UTF-8 and uppercase percent escapes. Only letters, digits, hyphen, period, underscore and tilde pass through. For query-only arguments the strings `.` and `..` are allowed. Join key-value pairs with `&`, using one `=` per pair. Add a leading question mark only when emitting at least one pair. A present empty string emits `key=`.

## 3. Views

A view contains `fields`, `maxBytes` and optionally `list`. The nonempty fields map uses ASCII identifier aliases. Each value is either an object-member JSON Pointer string or a typed rule.

| Typed member | Requirement |
| --- | --- |
| `pointer` | Required non-root pointer |
| `type` | Required, one of `string`, `integer`, `boolean` |
| `nullable` | Optional boolean, defaults to false |
| `enum` | Only for strings, optional nonempty array of unique strings |
| `maxLength` | Only for strings, optional nonnegative safe integer counted in Unicode code points |

Use [0.1 §4](SPEC-v0.1.md) pointer escaping and own object members only. No wildcard, intermediate array traversal or root field selection. A missing field always fails, including nullable fields. Untyped pointers accept strings, safe integers, booleans and null. Typed fields accept exactly the named type, with all supplied constraints applied. Null bypasses string constraints only when explicitly allowed. No type coercion. Safe integers are defined after binary64 conversion, so the lexemes `1.0`, `1e2` and `-0` are accepted as integers and serialized as `1`, `100` and `0`.

Without `list`, the root must be an object. Return one flat object. With `list`, the value must be an object containing exactly `pointer` and `maxItems`. An empty pointer selects the root array. Other pointers select one array through object members. The item limit is a safe integer from 1 to 1000. Return an array in source order, applying the same field rules to every item relative to its object root. Empty arrays return `[]`. A wrong list shape, non-object item, excess item, invalid selection or failed typed check rejects the whole result with `VIEW_MISMATCH`.

Serialize each object as in [0.1 §4.1](SPEC-v0.1.md), sorting output keys by ASCII order. Array brackets and commas are included, with no extra whitespace. Apply [0.1 §5](SPEC-v0.1.md) to the **entire** compact JSON text. `maxBytes` is a safe integer of at least 256. Exactly the limit succeeds. A single byte over fails. Validate all selections before reporting overflow. Never truncate, omit a row, substitute a summary or return a partial projection.

## 4. Execution and failures

A call produces one text content block. Success sets `isError` to false. Failures set it to true and contain exactly `{"error":"CODE"}` with the code below. Modern wire results include `resultType: "complete"`. The SDK owns the negotiated wire framing. No second copy as structured content, resource, notification, log or metadata is permitted. Static server identity is allowed. Protocol errors remain separate from execution failures. Never echo arguments, upstream data, exceptions or credentials into diagnostics.

Apply these checks in order after protocol dispatch and tool lookup.

| Code | Condition |
| --- | --- |
| `BUSY` | Server admission limit reached. No upstream work. |
| `INVALID_INPUT` | Invalid arguments. No upstream work. |
| `UPSTREAM_ERROR` | Transport error, timeout, redirect, non-2xx status or body limit exceeded |
| `INVALID_RESPONSE` | Malformed or duplicate JSON, non-finite parsed number or non-object root in single-record mode |
| `VIEW_MISMATCH` | List or field contract failed |
| `OUTPUT_TOO_LARGE` | Complete view exceeds its UTF-8 budget |

For admitted valid requests, perform one GET with no retries. Decode the response as UTF-8 with BOM removal and replacement as in [0.1 §6.1](SPEC-v0.1.md). The byte budget covers the decoded compact content text, including JSON escaping, excluding outer JSON-RPC framing, metadata and CLI newline. It applies equally to fixed errors. Host processing, token counts and cumulative output are outside this boundary.

## 5. Reference server and interoperability

The Node executable serves stdio. Version 1.0 manifests default to SDK negotiation with MCP 2026-07-28 or MCP 2025-11-25. Legacy clients must send both `initialize` and `notifications/initialized` before listing or calling tools. Use `serve file.json --modern-only` to reject legacy openings. Old 0.1 manifests keep modern-only negotiation. The SDK parses wire messages before core validation, so duplicate wire members can collapse before the core sees them. The server lists names, descriptions and input schemas. Bad tool names or protocol envelopes are protocol errors.

By default the reference server admits four active calls and 60 admitted calls per rolling minute across all tools in a process. Admission precedes semantic validation. A busy rejection does not consume a slot. The HTTP deadline of 10 seconds covers headers and body. Both the streamed body after HTTP decompression and the UTF-8 representation of decoded text are limited to 2,097,152 bytes. Cancellation stops waiting for upstream work. These operational limits also apply when the current runtime serves old manifests. Offline projection and the Python core do not provide network enforcement.

Startup failure exits nonzero with only `STARTUP_ERROR` on stderr. In serve mode stdout carries only protocol messages. A host must restrict access to the process and its environment and supply least-privilege credentials. GET can have side effects. An allowed string can carry sensitive or misleading data, including instructions. This contract provides no semantic filtering, end-user authorization, inference protection, memory isolation or guarantee about other tools. The SDK, host and upstream still need their own controls.

## 6. Additional runtime profiles in package 1.2.0

The manifest grammar and per-call result rules above are unchanged. The Node REST server can lower the operational limits and apply an additional lifetime allowance to successful UTF-8 content. Insufficient remaining capacity rejects a complete view with `OUTPUT_TOO_LARGE`. Fewer than two remaining bytes cause `BUSY` before invocation. Concurrent completions are accounted in completion order. See [limits and scope](docs/operations.md).

The [Python FastMCP server](https://github.com/aidenerdogan/facetsieve/blob/v1.4.2/implementations/python/README.md) uses its own bounded HTTP transport and SDK negotiation. The [Node HTTP handler](docs/http.md) accepts only the modern protocol. The [local stdio proxy](docs/proxy.md) has a separate policy grammar and a trusted operator-selected upstream. None of these integrations extends the REST manifest with arbitrary commands or headers.

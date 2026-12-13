# FacetMCP v0.1 Specification

First-public-release profile revision adopted 2026-12-01; pre-adoption baseline
`ecffd27`. See [the accepted portability decision](https://github.com/aidenerdogan/facetsieve/blob/v1.2.0/PORTABILITY_DECISION.md).

## 1. Status and scope

FacetMCP is a restricted declarative profile for producing standard MCP tools with explicit scalar disclosure rules and a fixed model-visible UTF-8 byte boundary.

This is the accepted first-public-release v0.1 normative specification, revised before public release on 2026-12-01 from the 2026-11-22 frozen draft. It describes the accepted reference behavior, not an externally ratified standard. In case of wording differences, this document is canonical; README is an overview and CORE contains implementation notes. The uppercase terms MUST, MUST NOT, SHOULD, SHOULD NOT and MAY have the requirement meanings defined by [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119) and [RFC 8174](https://www.rfc-editor.org/rfc/rfc8174); lowercase uses are ordinary prose.

A v0.1 process MUST load exactly one manifest and expose exactly one tool. Each valid invocation MUST attempt one HTTPS GET for a single object record and produce a flat scalar view or a fixed failure. It MUST NOT add lists, array selection, pagination, aggregation, expressions, transformations, retries, caching, write methods or multiple-tool loading under this version.

FacetMCP is not a new transport, client protocol, API protocol or replacement for MCP. Implementations MUST use MCP 2026-07-28 for discovery, invocation, framing, transport and protocol metadata. FacetMCP standardizes the declarative API request, scalar projection, fixed execution failures and content-byte boundary. Independent implementations are not required to use Node.js, TypeScript or any particular SDK. Sections labeled informative do not impose requirements.

## 2. Terminology and trust boundary

| Term | Meaning |
| --- | --- |
| Manifest | Operator-supplied JSON defining one tool, request and selected view. |
| Caller input | The named argument object delivered by MCP, or JSON text supplied to a direct core interface. |
| Upstream API | The HTTPS endpoint fixed by the manifest. |
| Raw response | The complete response body before parsing or projection. |
| Selected view | A fresh flat object mapping declared output names to selected scalar values. |
| Model-visible content | The JSON text in the tool result's sole text content block, exposed to the host for model use. |
| Adapter | The component applying this profile between MCP invocation and the upstream API. |
| Host | The application connecting the MCP client, model and user; it controls model presentation. |
| Byte budget | The manifest's maximum UTF-8 size of that content text, per invocation. |
| Protocol error | An MCP-level error in message, method, tool identity or protocol metadata handling; not a FacetMCP tool result. |
| Tool execution error | One of the five closed failure results in section 8. |

The trusted computing base comprises the operator, manifest, adapter process, HTTP transport, MCP implementation and host. Caller input and upstream data are untrusted. Implementations MUST enforce selection and input validation independently of the host's validation or model behavior. The guarantee ends at the adapter's result boundary; a host can add other data to model context. Manifests themselves disclose operator-supplied names, descriptions and schemas through discovery and MUST NOT be used to embed credentials intended to remain private.

## 3. Manifest grammar

### 3.1 JSON and object shapes

A manifest MUST be a JSON object. Duplicate member names, including names equal after JSON escape decoding, MUST be rejected at every nesting level. Unknown members MUST be rejected in every fixed-shape object below. `properties` and `fields` are maps with variable member names, not extensible fixed-shape objects. No defaults supply missing required members.

Manifest, direct core input and response parsing MUST reject malformed JSON,
trailing non-whitespace data and numbers that convert to a non-finite IEEE 754
binary64 value. JSON numbers MUST be interpreted as binary64 values, rounded to
nearest with ties to even. A safe integer is an integral parsed value from
-9007199254740991 through 9007199254740991 inclusive. No exact decimal-token or
arbitrary-precision numeric preservation is promised. This parsing rule applies
to all numbers, including unselected response members. Section 4 further limits
which finite numeric values can be projected; section 4.1 defines their output
without requiring general binary64-to-decimal formatting.

The top level MUST have exactly these six members:

| Member | Requirement |
| --- | --- |
| `facetVersion` | Exactly the string `"0.1"`. |
| `name` | Tool name satisfying section 3.2. |
| `description` | A string; empty is permitted. Advertised unchanged. |
| `inputSchema` | Exactly the object subset in section 3.3. |
| `request` | Exactly the request object in section 3.4, with optional authentication reference. |
| `view` | Exactly `fields` and `maxBytes`, as defined in section 4 and section 5. |

Invalid configuration MUST prevent tool registration and upstream requests. A direct manifest-loading API MUST report only `INVALID_MANIFEST`, without input or exception details. This is a configuration failure, not a tool execution error. Section 11 describes the reference executable's distinct startup diagnostic.

### 3.2 Tool names and argument names

Tool names MUST contain 1–128 ASCII characters drawn from letters, digits, `_`, `-`, `.`. The first and last character MUST be a letter, digit or `_`. Equivalent full-string grammar:

```text
[A-Za-z0-9_](?:[A-Za-z0-9_.-]{0,126}[A-Za-z0-9_])?
```

These exact case-sensitive names MUST be rejected, regardless of implementation language:

```text
constructor
__defineGetter__
__defineSetter__
hasOwnProperty
__lookupGetter__
__lookupSetter__
isPrototypeOf
propertyIsEnumerable
toString
valueOf
__proto__
toLocaleString
```

Argument names and URL placeholder names MUST match the entire string `^[A-Za-z_][A-Za-z0-9_]*$`. Tool-name reserved words do not apply to arguments. Thus `ID`, `itemA2`, `_page` and `__proto__` are valid argument names; `café`, `a-b`, `1id`, `%2F` and whitespace are not. Implementations MUST preserve literal own member names rather than interpreting them as inherited properties or object operations.

### 3.3 Input schema and caller input

`inputSchema` MUST contain exactly `type`, `properties`, `required`, `additionalProperties`:

- `type` MUST be `"object"`; `additionalProperties` MUST be `false`.
- `properties` MUST be an object mapping argument names to rules.
- `required` MUST be an array containing each declared name exactly once and no other names. Its order is not significant for validation.
- A string rule MUST have exactly `type: "string"`, `minLength` and `maxLength`. Both bounds MUST be safe integers with `0 <= minLength <= maxLength`.
- An integer rule MUST have exactly `type: "integer"`, `minimum` and `maximum`. Both bounds MUST be safe integers with `minimum <= maximum`.

No optional arguments, nested schemas, enums, defaults, schema descriptions, patterns, references or other JSON Schema keywords are supported. Empty `properties` and `required` are valid for a zero-argument tool.

Caller input MUST be an object with exactly the declared own keys. String values MUST contain no unpaired Unicode surrogate code units, MUST have a Unicode code-point count within the inclusive bounds, and MUST NOT equal `.` or `..`. Empty strings are valid when `minLength` is zero. Integer values MUST be safe integers within the inclusive bounds; booleans and strings are not coerced. Numeric spelling such as `1.0` is validated by its parsed value. Extra or missing keys and wrong types MUST produce `INVALID_INPUT` with zero upstream requests. Direct JSON input additionally uses section 3.1's duplicate and syntax checks; MCP wire handling is specified in section 9.

### 3.4 Request and URL

`request` MUST contain exactly `method` and `url`, plus optional `bearerTokenEnv`.
`method` MUST equal `"GET"`. Every `request.headers` member MUST be rejected,
including an empty or null value. Caller-supplied headers are not supported.

The raw URL MUST consist of literal lowercase `https://`, a host defined below,
a path beginning with `/`, and optionally `?` followed by a static query. Every
literal character MUST be ASCII and MUST belong to its component's grammar.
There is no URL normalization step. Acceptance MUST NOT depend on WHATWG, IDNA,
DNS resolution, or a transport parser accepting additional forms.

The host MUST contain at least two dot-separated, nonempty labels and be at most
253 ASCII characters including dots. Each non-final label MUST match the entire
expression `[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?`. The final label MUST match
`[a-z]{2,63}`. No label may start with `xn--`. Matching is case-sensitive. A
trailing dot, uppercase letters, user information, a port (including `:443`),
percent escapes, Unicode, IDNA A-labels, IP literals and single-label hosts MUST
be rejected. No public-suffix lookup or registered-domain lookup is required.

For path and query syntax, the following character classes are exhaustive:

```text
unreserved = ASCII letters / ASCII digits / "-" / "." / "_" / "~"
subdelim   = "!" / "$" / "&" / "'" / "(" / ")" / "*" / "+" / "," / ";" / "="
pct        = "%" followed by exactly two ASCII hexadecimal digits
pchar      = unreserved / subdelim / ":" / "@" / pct
static-segment = zero or more pchar units
placeholder    = "{" name "}", where name matches [A-Za-z_][A-Za-z0-9_]* entirely
path       = one or more repetitions of "/" followed by a static-segment or placeholder
query      = zero or more pchar units or literal "/" or "?"
```

Percent-escape hexadecimal digits MAY use either case and MUST be preserved
exactly. A literal percent sign not forming a `pct` unit MUST be rejected. These
escapes denote opaque bytes; static components need not decode to UTF-8. A
literal fragment marker, backslash, space, control character, or non-ASCII
character MUST be rejected. Literal braces are allowed only in a whole-segment
placeholder; percent-encoded braces are static data, not placeholders.

Before substitution, each raw path segment MUST be checked by replacing every
case-insensitive `%2e` with `.` solely for this check. A resulting `.` or `..`
segment MUST be rejected, including mixed literal/encoded forms. Other static
text MUST NOT be decoded or normalized. Empty and repeated path segments are
permitted.

Every placeholder name MUST be declared in `inputSchema.properties`, and every
declared argument MUST occur in at least one placeholder. Repeated placeholders
are allowed. Zero arguments require zero placeholders. Authority and query
templates are forbidden. Placeholder names and required entries MUST match
property names exactly as specified in section 3.3.

Request construction MUST preserve the host, every static path segment and the
entire query suffix exactly, including a bare `?`, repeated query parameters,
empty names/values, ordering and percent-escape case. Each placeholder occurrence
MUST be replaced with its validated argument's encoding. Convert integers to
ordinary decimal text, with negative zero represented as `0`; encode strings as
UTF-8. Leave only ASCII letters, digits, `-`, `.`, `_`, `~` unescaped; encode all
other bytes as uppercase `%HH`. A literal `%` is encoded rather than interpreted
as an existing escape. Empty permitted strings create empty segments without
removing adjacent slashes. Existing rejection of `.` and `..` argument strings
and unpaired surrogates remains in force. No replacement is rescanned as a
placeholder. The constructed definition MUST NOT use host canonicalization,
path normalization or query parsing to change the supplied static text.

### 3.5 Authentication

If present, `bearerTokenEnv` MUST be a string matching the full portable identifier grammar `^[A-Za-z_][A-Za-z0-9_]*$`. It names the only credential to read from an explicitly supplied environment map. The named entry MUST be an own entry, MUST be a nonempty string, and MUST contain one or more ASCII letters, digits, `.`, `_`, `~`, `+`, `/`, `-`, followed by zero or more `=` characters. Controls U+0000–U+001F and U+007F–U+009F MUST be rejected. Missing or invalid configured credentials MUST fail manifest loading.

The validated token MUST be snapshotted at load time. Later changes to the supplied environment or a returned request definition MUST NOT alter future requests. The adapter MUST construct `Accept: application/json` and, only if configured, `Authorization: Bearer <token>`. It MUST NOT accept or generate any other configurable/application header, use ambient credentials, manage cookies or introduce another authentication mechanism. Ordinary headers supplied by the HTTP stack for transport operation are outside this application-header rule.

Request definitions are private transport data and MAY contain the token. Environment credentials MUST NOT be copied or injected into tool results, errors, notifications, resources, metadata or logs. Selected upstream scalar values are not semantically redacted, even if one happens to equal the token.

## 4. View and projection semantics

`view.fields` MUST be an object mapping output names to pointer strings. Every
output name MUST match the complete, case-sensitive portable ASCII identifier
grammar `^[A-Za-z_][A-Za-z0-9_]*$`. Empty, numeric-only, non-ASCII and punctuation-
bearing output names MUST be rejected as `INVALID_MANIFEST`. An empty fields map
is permitted. The tool-name reserved-name exclusions do not apply to output
names. Source object-member names selected by pointers remain unrestricted JSON
strings under the pointer rules below.

A pointer MUST start with `/`. The empty pointer (root selection) is forbidden. Split after the leading slash on `/`, then decode each member by replacing `~1` with `/` and `~0` with `~`, in that order. Any other use of `~` MUST fail manifest validation. Empty member tokens select empty object keys; `/` selects the root object's empty key, not the root. Implementations MUST traverse only explicitly present object members. An intermediate array, scalar or null, or a missing member, MUST cause `VIEW_MISMATCH`. Numeric tokens are literal object keys, never array indices. A literal `*` key can be selected; wildcard expansion and expression evaluation MUST NOT occur.

The final value MUST be a string, boolean, null, or a safe integer as defined in
section 3.1. A selected object, array, finite fractional number or finite unsafe
integer MUST cause `VIEW_MISMATCH` for the whole call. Null MUST be retained.
Unselected arrays/objects and finite numbers outside the selected numeric domain
may exist; the entire response still undergoes section 3.1 JSON validity checks.
Non-finite parsed values fail that earlier check with `INVALID_RESPONSE`.

The adapter MUST build a fresh flat object with exactly the declared output names and selected values. It MUST NOT pass through the raw response, implicitly add fields, summarize, semantically redact or truncate values. It MUST return no partial view on failure.

### 4.1 Deterministic compact serialization

Output names MUST be ordered lexicographically by unsigned ASCII character value.
Compare the first differing character; a name that is a prefix of another sorts
first. There is no numeric-key exception, locale-sensitive comparison, Unicode
normalization or UTF-16 ordering rule.

Serialization MUST produce `{`, the ordered comma-separated members, and `}`,
with each member encoded as a quoted name, `:`, and its scalar value. No whitespace
is inserted. An empty view serializes as `{}`.

Strings MUST escape `"` as `\"` and `\` as `\\`. U+0008, U+0009, U+000A,
U+000C and U+000D MUST use `\b`, `\t`, `\n`, `\f` and `\r` respectively.
Other U+0000–U+001F characters MUST use six-character `\u00xx` escapes with
lowercase hexadecimal digits. An unpaired surrogate MUST use a six-character
`\uxxxx` escape with lowercase hexadecimal digits. Valid surrogate pairs denote
their corresponding Unicode scalar value. All other Unicode scalar values MUST
be retained without normalization and encoded as UTF-8 when measuring content
bytes. `/` MUST NOT be escaped. These rules apply to names and string values.

Integers MUST use ordinary base-ten notation: an optional `-` for a negative
value, then digits with no leading zeros, decimal point, exponent or plus sign.
Zero, including negative zero, MUST serialize as `0`. Booleans and null MUST use
`true`, `false` and `null`. No conversion of unsupported values is permitted.

The exact resulting text is subject to section 5's unchanged UTF-8 byte budget.
Unpaired surrogates remain forbidden in path arguments but permitted as escaped
data in selected response strings.

## 5. Byte-budget semantics

`view.maxBytes` MUST be a safe integer at least 256. It limits exactly:

```text
UTF-8 byte length of the compact JSON text in content[0].text
```

Internal JSON escapes count: a backslash and `n` in the compact text occupy two bytes. Additional escaping used to embed that text in MCP/JSON-RPC does not count. Result envelopes, `resultType`, `isError`, JSON-RPC IDs/framing and allowed protocol identity metadata MUST NOT contribute to the budget. It is neither a token budget nor a whole-message or session limit.

Success text whose length is less than or equal to `maxBytes` MUST be returned unchanged. Oversized success text MUST be replaced entirely by the fixed `OUTPUT_TOO_LARGE` result. Every fixed-error text MUST also fit the budget; the minimum 256-byte budget accommodates all five fixed errors. No partial result, ellipsis, truncation or budget expansion is allowed.

## 6. Execution algorithm and precedence

MCP envelope validation precedes this algorithm; section 9 separates protocol errors from execution errors. For a syntactically valid call to the configured tool, implementations MUST apply this order:

1. **Load configuration before serving.** Parse and validate the entire manifest and named credential, then snapshot policy and credential. Failure prevents tool registration and requests. Discovery descriptors MUST NOT permit mutation of that policy.
2. **Validate input.** Treat absent MCP arguments as an empty object. Apply section 3.3. Failure returns only `INVALID_INPUT`, with no request construction side effects or upstream call.
3. **Construct the request.** Apply section 3.4 and section 3.5 to validated data only, preserving fixed URL parts and encoding arguments as individual segments.
4. **Make one request.** Send exactly one GET through the transport with redirect handling set to error. Do not retry, follow redirects, make auxiliary requests, or reuse a cached response. Transport exceptions/rejections return `UPSTREAM_ERROR`.
5. **Validate transport status and redirect state.** Snapshot status once. It MUST be an integer from 200 through 299; otherwise return `UPSTREAM_ERROR` without accessing redirect state or body. Then snapshot redirect state once; only false or an absent flag is valid. Every other value or access failure returns `UPSTREAM_ERROR` without reading the body. Read response text once; a read failure or a non-string result returns `UPSTREAM_ERROR` without coercion. All getter, call and asynchronous failures at this boundary are sanitized.
6. **Decode and parse JSON.** Decode HTTP response body bytes as specified below, then parse the resulting text unchanged, rejecting malformed JSON, duplicate keys at any depth and non-finite parsed numbers. Failure returns `INVALID_RESPONSE`. A successful HTTP status with an empty body is not a special case; it fails parsing.
7. **Check root.** The parsed root MUST be a non-null, non-array object; otherwise return `INVALID_RESPONSE`.
8. **Project.** Resolve every declared pointer as in section 4 into a fresh flat
   object. A missing or non-traversable selection, or a selected value outside
   section 4's permitted scalar domain, returns `VIEW_MISMATCH` for the entire
   call, even if earlier selected values would already exceed the budget.
9. **Serialize.** Produce the deterministic compact JSON text specified in section 4.1.
10. **Enforce budget.** Measure section 5's UTF-8 count. Exceeding it returns only `OUTPUT_TOO_LARGE`; otherwise retain the exact text.
11. **Construct the result.** Return the complete MCP tool result in section 8. Fixed errors use the same one-block structure, never partial projection or transport diagnostics.

### 6.1 HTTP response byte decoding

Before JSON parsing, implementations MUST decode the response body as UTF-8,
regardless of any `charset` parameter in Content-Type. Decoding MUST be non-fatal:
malformed UTF-8 sequences are replaced with U+FFFD using the standard UTF-8
replacement-decoding algorithm, not interpreted using a fallback encoding. A
leading UTF-8 BOM (EF BB BF) MUST be removed during decoding; embedded BOMs are
not removed. This is equivalent to Fetch `Response.text()` behavior.

The decoded text MUST then undergo the existing JSON parser checks. Malformed
bytes inside a JSON string can therefore yield a valid string containing U+FFFD;
malformed bytes whose decoded text is not valid JSON MUST produce
`INVALID_RESPONSE`, not `UPSTREAM_ERROR`. Body-read failures remain
`UPSTREAM_ERROR`. No raw-response byte limit is introduced: the model-visible
budget applies only after projection and deterministic compact serialization,
including the UTF-8 bytes of any retained replacement characters.

A direct offline core interface MAY omit the network step and accept supplied response JSON; it MUST retain input-before-response precedence and the same projection and error semantics. Implementations without JavaScript objects or injected transports MUST provide equivalent observable status, body and failure behavior, not JavaScript-specific APIs.

## 7. Configuration and execution separation

Invalid manifests and unavailable configured credentials are startup failures, not MCP tool results. Implementations MUST NOT register a partial tool or disclose configuration details in error diagnostics. Runtime protocol failures are owned by MCP; ordinary execution failures MUST NOT be reinterpreted as protocol exceptions. No exception stack, URL, status, raw response, headers, input echo or credential may be attached to a fixed execution error.

## 8. Results and errors

The successful wire tool result MUST contain exactly these fields, except the optional static identity metadata below:

```json
{"resultType":"complete","isError":false,"content":[{"type":"text","text":"<compact selected-view JSON>"}]}
```

The placeholder above denotes a JSON string containing the actual compact view text. Every fixed execution failure MUST have this shape, with CODE replaced by one of the five values below:

```json
{"resultType":"complete","isError":true,"content":[{"type":"text","text":"{\"error\":\"CODE\"}"}]}
```

| Code | First failing boundary |
| --- | --- |
| `INVALID_INPUT` | Caller argument validation. |
| `UPSTREAM_ERROR` | Transport invocation, status, redirect flag or text acquisition. |
| `INVALID_RESPONSE` | JSON syntax/duplicates/non-finite number or non-object root. |
| `VIEW_MISMATCH` | Missing/non-traversable selection or selected value outside the permitted scalar domain, including a finite fractional or unsafe number. |
| `OUTPUT_TOO_LARGE` | Fully serialized successful view exceeds its byte budget. |

Error text MUST be exactly `{"error":"CODE"}` with no additional keys or whitespace. Results MUST contain exactly one text block and MUST NOT add `structuredContent`, resources, content-block metadata, extra content blocks or response-derived metadata.

MCP-owned static `_meta["io.modelcontextprotocol/serverInfo"]` MAY accompany the result, containing the server's protocol identity, not upstream or credential data. No other additional FacetMCP result fields are permitted. The reference identity is `{"name":"facet-mcp","version":"0.1.0"}`; independent implementations need not impersonate it. Protocol transport wrappers are not result fields. MCP clients may present a decoded result without wire `resultType`; conformance checks MUST distinguish decoded API presentation from the wire requirement.

## 9. MCP boundary

A conforming v0.1 process MUST serve the modern MCP 2026-07-28 flow using the standard MCP stdio binding, without redefining framing or requiring client extensions. It MUST support `server/discover`, advertise tools capability, and return exactly one descriptor from `tools/list` containing the manifest's exact `name`, `description`, and validated `inputSchema`. It MUST NOT advertise credentials, request configuration or view selectors. SDK-standard discovery fields remain MCP's responsibility.

`tools/call` for that name MUST route through the execution algorithm. Its protocol parameters require a string name and absent or non-null, non-array object arguments. Malformed envelopes and unknown tools remain MCP protocol errors. Missing, extra, wrong-type and out-of-range argument members in an otherwise valid envelope MUST reach FacetMCP validation and return `INVALID_INPUT`, not detailed SDK schema diagnostics. Implementations MUST preserve own keys such as `__proto__` through this boundary: undeclared keys are errors, legitimately declared keys work.

MCP owns required per-request `params._meta` entries `io.modelcontextprotocol/protocolVersion` and `io.modelcontextprotocol/clientCapabilities`, and optional `io.modelcontextprotocol/clientInfo`. FacetMCP MUST NOT replace that mechanism. The stdio error classification MUST distinguish connection-era classification from validation of a modern request:

- A first request with no protocol-version envelope, and therefore no claim that permits modern classification, MUST be rejected as MCP UnsupportedProtocolVersion (-32022).
- A request claiming `2026-07-28` with missing or malformed `io.modelcontextprotocol/clientCapabilities` MUST be rejected with InvalidParams (-32602).
- After the connection is established as modern, missing or malformed required request metadata MUST be rejected with -32602. This includes absent metadata and invalid values of the required entries in an object envelope.
- An unsupported explicit protocol version MUST be rejected with -32022.

These are stdio rules, not inferences from an HTTP protocol-version header. A malformed JSON-RPC envelope itself remains subject to MCP framing validation. Implementations MUST NOT silently accept an unsupported explicit revision merely because a connection was previously pinned to a supported revision.

Informative reference note: the adapter checks the original public handler-context envelope in both `tools/list` and `tools/call`, before tool lookup, semantic argument validation or execution. It uses the SDK's public UnsupportedProtocolVersionError with the supported and requested versions. Spawned stdio regressions verify the clarified criterion before and after modern establishment.

 Protocol errors MUST NOT echo tool arguments, manifest internals, credentials or upstream data. Legacy protocol compatibility is outside this profile.

Manifest and direct core JSON input reject duplicates as specified above; upstream JSON also rejects them. MCP wire duplicate-member parsing occurs before the FacetMCP adapter and belongs to the MCP implementation. FacetMCP MUST validate the object actually delivered by that parser, preserve its own keys, and MUST NOT claim to detect duplicate wire members already lost during parsing. Independent implementations are not required to reproduce the reference SDK's last-member-wins wire parsing as a FacetMCP rule.

The [MCP 2026-07-28 stdio binding](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio), discovery, tools and per-request metadata rules remain the governing MCP definitions. Stdout MUST be reserved for protocol traffic. The adapter MUST NOT log raw responses, private requests, credentials or exceptions. Normal successful operation emits no diagnostic stderr.

## 10. Security contract and non-goals

A successful model-visible view contains only explicitly selected scalar fields, and every model-visible tool-result text fits its configured UTF-8 byte budget.

Implementations MUST maintain this boundary across success, failure, metadata, notifications, resources and diagnostics: no unselected upstream data or credential injection through an alternative output channel. This does not mean selected values are safe. Allowed values can contain secrets, misleading text or prompt injection and are preserved when within budget. There is no semantic DLP, authorization or prompt-injection prevention guarantee.

The raw response enters process memory. This profile imposes no response-download, CPU, memory, latency or total-session limit; the selected-text limit is not resource isolation. It does not protect against compromised hosts, manifests, processes, dependencies or upstream services. GET does not prove absence of upstream side effects. Passing conformance does not establish production hardening, general API coverage, or safety of a particular deployment.

## 11. Reference implementation notes (informative)

The frozen implementation uses strict TypeScript, Node native fetch and official MCP server/client SDK 2.4.0. The production command is `facet-mcp <manifest-path>`: one UTF-8 file, one tool, explicit `process.env` passed to the core. Invalid arguments, file reads, manifests or credentials produce only `STARTUP_ERROR\n` on stderr, empty stdout and a nonzero exit. `loadManifest` itself throws `Error('INVALID_MANIFEST')`. The SDK owns EOF shutdown.

The core exposes fresh descriptors and request definitions; the MCP adapter uses public SDK APIs to preserve argument keys while leaving semantic validation to the core. The SDK adds static server identity metadata and strips `resultType` from the client's decoded result. Those are reference choices, not a requirement to use that SDK. The fixed reserved tool-name list preserves the frozen portable behavior originally motivated by its registry. There is no dotenv loading, directory discovery, stdin manifest loading, flag framework or live reload.

## 12. Conformance and versioning

A conforming implementation MUST demonstrate, with observable tests:

1. Strict manifest versions, keys, duplicates, names, schema bounds, URL/placeholder constraints, forbidden headers and credential validation; invalid configurations register no tool. Changes to supplied environment or returned descriptors/requests do not change loaded policy.
2. Exact input validation and segment encoding, including Unicode, surrogate rejection, reserved punctuation, repeated placeholders, empty permitted strings, zero arguments, extra own keys and static query preservation. Invalid input makes zero requests; valid input makes one GET with redirects rejected.
3. Exact scalar values for at least two differently shaped object records configured solely by manifests; null retention, literal escaped pointers, missing/non-scalar failures and no excluded-field/sibling/header sentinels across result or diagnostic channels.
4. All fixed errors and precedence, including malformed and duplicate JSON, non-object roots, transport/status/redirect/body failures and oversized output; exact envelopes and no partial results, exception disclosure or retries.
5. Compact text byte counts for ASCII, multibyte Unicode and escaping at budget minus one, budget and budget plus one; wrapper changes do not change the text measurement. Selected injection text remains unchanged while excluded injection text is absent.
6. Standard modern stdio discovery/listing/calls, exact schema advertisement, preserved own argument keys, per-request metadata, missing-metadata and unsupported-version errors, complete wire results, allowed identity metadata, empty normal stderr and bounded clean shutdown in a spawned process. An end-to-end acceptance demonstration MUST use two distinct single-record APIs with manifest-only provider configuration; deterministic fixtures and live evidence serve different purposes.

Unknown manifest versions and keys MUST be rejected. Extensions MUST NOT be
silently accepted under `facetVersion: "0.1"`. This first-public-release v0.1
profile supersedes the earlier unpublished draft's general numeric projection,
output-name ordering and WHATWG URL acceptance rules. Historical draft evidence
does not establish conformance to this revision. After first public release,
expanded or incompatible behavior requires a later FacetMCP version.
Implementers SHOULD publish the tested revision and reproducible conformance
evidence, and SHOULD NOT characterize prototype conformance as production
hardening. An implementation MAY use a different language, library or internal
architecture if these observable contracts remain intact.

Repository [fixtures](https://github.com/aidenerdogan/facetsieve/tree/v1.2.0/fixtures/), [acceptance audit](https://github.com/aidenerdogan/facetsieve/blob/v1.2.0/acceptance/AUDIT.md) and [live evidence](https://github.com/aidenerdogan/facetsieve/blob/v1.2.0/acceptance/evidence.json) are informative examples of evidence, not substitutes for the requirements above. The six repository prototype criteria passed on 2026-11-21 (Europe/Berlin). The informative Python experiment covers the core only. The informative process corpus exercises the TypeScript server.

The [portable core corpus](https://github.com/aidenerdogan/facetsieve/blob/v1.2.0/conformance/README.md) is an informative executable interpretation of selected requirements; passing it alone does not establish full v0.1 conformance.

## 13. Complete manifest example (informative)

This credential-free manifest selects four scalar fields from one public issue. It contains all required members and does not require any provider-specific runtime code.

```json
{
  "facetVersion": "0.1",
  "name": "github_issue_summary",
  "description": "Get an issue's title, state, author and URL in github/docs.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "issue_number": {"type": "integer", "minimum": 1, "maximum": 2147483647}
    },
    "required": ["issue_number"],
    "additionalProperties": false
  },
  "request": {
    "method": "GET",
    "url": "https://api.github.com/repos/github/docs/issues/{issue_number}"
  },
  "view": {
    "fields": {
      "title": "/title",
      "state": "/state",
      "author": "/user/login",
      "url": "/html_url"
    },
    "maxBytes": 1024
  }
}
```

Informative: the [portable MCP process transcript corpus](https://github.com/aidenerdogan/facetsieve/blob/v1.2.0/conformance/PROCESS.md)
checks selected stdio boundary and lifecycle behavior separately from core conformance.

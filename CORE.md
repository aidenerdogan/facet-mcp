# Historical implementation notes for v0.1.0

For the current implementation see [the 1.0 reference](SPEC.md).

[SPEC-v0.1.md](SPEC-v0.1.md) is the canonical normative contract. This document describes the Node/TypeScript reference implementation and its SDK choices; it does not define an alternative specification. See [EVALUATION-v0.1.md](EVALUATION-v0.1.md) for the comparative assessment.

The README includes the authorized 2026-11-09 scope correction removing static
headers. The offline core, pure request builder and minimal HTTP executor are
implemented and tested with injected transports. The transport-neutral MCP adapter
is tested against MCP 2026-07-28 in process and through an official stdio serving
boundary in a real spawned child process. The single-manifest production bootstrap
is implemented and tested without network access. The narrow v0.1 prototype acceptance gate passed on 2026-11-21 (Europe/Berlin),
with all six criteria mapped in `acceptance/AUDIT.md`.

## API

`loadManifest(manifestJSON, environment?)` validates a JSON string and returns a
frozen `OfflineCore`. Invalid configuration throws only `Error('INVALID_MANIFEST')`.
The optional environment is an explicit map; the core never reads ambient secrets.
Tokens are validated and snapshotted at load time. No request is sent.

`core.buildRequest(inputJSON)` shares the exact input validator used by `execute`.
It returns a fresh plain `RequestDefinition` with `method: "GET"`, `url`, and
`headers`, or the safe fixed object `{error:"INVALID_INPUT"}`. There is no public
unchecked builder or separate validation bypass. Raw origin, static path segments
and static query bytes are preserved; arguments are percent-encoded once as single
segments. Only `Accept: application/json` and, when configured, validated bearer
`Authorization` are produced. Repeated calls are deterministic and independent.

Successful request definitions intentionally contain the bearer token for the
HTTP executor: they are private transport data, never model-visible tool results.
Do not log or forward them to the model. Environment credentials are never copied
or injected into model-visible results, errors or logs; the module emits no logs.
Selected upstream scalar values are not semantically redacted, even when a value
happens to equal the configured token.

`core.execute(inputJSON, responseJSON)` returns a fresh `CoreResult` containing
`resultType`, `isError`, and one text block. Failures contain only fixed JSON error
codes. The byte budget covers the UTF-8 content text, including its internal JSON
escapes, and excludes the result envelope. No logging or I/O occurs in execution.

`executeHTTP(core, inputJSON, transport)` returns `Promise<CoreResult>`. The small
local `FetchTransport` type accepts a URL and `{method, headers, redirect}` options
and returns a promise for `{status, text()}`, with optional `redirected`. There is
no default transport or SDK dependency in the HTTP executor. Use a core from `loadManifest`.

Before projection, the executor validates the injected response at runtime: it reads
`status` once and accepts only integers from 200 through 299, then reads `redirected`
once and accepts only `undefined` or `false`. Rejected values prevent any body
access. It calls and awaits `text()` once and accepts only a primitive string;
no string-like value is coerced. Getter, method, promise and thenable failures stay
inside the sanitized `UPSTREAM_ERROR` boundary.

Invalid input returns the exact `INVALID_INPUT` envelope without a transport call.
Valid input makes exactly one GET with the builder's URL and headers and
`redirect: "error"`. Non-2xx statuses, redirected responses, transport rejection
and text-read rejection return only the fixed `UPSTREAM_ERROR` envelope. Bodies of rejected responses are not read. Each 2xx body is read as text and passed to the existing
projector, preserving its JSON, selection and size error distinctions. The executor
adds no response headers, status, exception details or other upstream metadata to
results and performs no logging, retries, caching or additional requests. Injected
transports must honor fetch's redirect-error behavior; the executor also rejects
responses marked `redirected`. No timeout or response-size policy is introduced.

Manifest JSON, direct core `inputJSON`, and upstream response JSON are parsed with
duplicate-key rejection (including escaped aliases). MCP JSON-RPC framing is parsed
by the SDK before this boundary; duplicate wire members have already collapsed
(the pinned parser retains the last value). The adapter cannot reject duplicate
wire members and does not introduce a custom JSON-RPC parser.
Selected output names are portable ASCII identifiers, sorted in ASCII order before
native compact JSON serialization. Numeric-looking aliases are rejected; only safe
integers may be selected as numbers. No general float formatting is required.
JSON Pointers address literal object keys, including a literal `*`; they never
expand wildcards. Arrays may be parsed as unselected upstream data, never traversed
or returned. Null is a valid selected scalar.

Run `npm ci`, `npm run typecheck`, and `npm test`. The MCP adapter uses `@modelcontextprotocol/server` pinned to `2.4.0` at runtime.
`@modelcontextprotocol/client` is pinned to `2.4.0` for development-only contract
tests, alongside TypeScript and Node type definitions. Tests use Node's
built-in runner. Fixtures are synthetic GitHub issue and GitLab project records,
not live API captures; neither fixture requires network access.

Argument names (`inputSchema.properties` keys and URL placeholders) must match
`^[A-Za-z_][A-Za-z0-9_]*$`. Property names, unique `required` entries and placeholders
match exactly; a valid placeholder may repeat. This does not restrict Unicode
argument values. Zero-argument manifests have empty properties and required entries
and no placeholders. An empty string remains valid when `minLength` is zero.

## Contract interpretations and limitations

- “Bounded” is interpreted as both minimum and maximum, with safe-integer bounds;
  strings count Unicode code points and reject unpaired surrogate code units. Tokens use the bearer-token character grammar,
  and environment names use portable identifier syntax. These details were not
  fully specified in the scope.
- IEEE 754 binary64 semantics apply to parsed response numbers; non-finite numbers
  are rejected. Arbitrary-precision numeric preservation is not provided.
- HTTP success and failure paths are tested with controlled injected transports.
  Modern MCP protocol integration is tested in process and over official stdio
  with a spawned child process. Controlled live interoperability passed for the two dedicated public acceptance records; this is not production hardening.

## Offline validation repairs

Raw URLs must have literal `https://authority/path` syntax. Backslashes, whitespace,
fragments, and literal or percent-encoded dot segments are rejected before URL
normalization. Placeholder path positions are checked against the normalized path.
Every `request.headers` field is rejected as `INVALID_MANIFEST`. No credential
header denylist or static-value heuristics remain. The pure request builder sets
`Accept: application/json` for the HTTP executor; `bearerTokenEnv` is the only authentication
mechanism. These checks perform no HTTP operations.

Both fixtures include independently specified expected projections, including null.
Tests assert exact success and failure envelopes and text budgets and deliberately mutate
results to demonstrate that value loss and extra data-bearing fields are detected.

## Transport-neutral MCP adapter

`core.describeTool()` returns a fresh deep copy containing only the validated tool
name, description and input schema. Mutating it cannot alter core policy. Request
configuration, credentials and view selectors are not included.

`createFacetServer(core, transport)` from `src/mcp.ts` creates an official
`McpServer` with exactly one tool and no attached transport. Its `fromJsonSchema`
pass-through validator advertises the exact schema while leaving authoritative
semantic validation to the core. After registration, the adapter replaces only
`tools/call` via the public three-argument `server.setRequestHandler` overload with
a custom Standard Schema for parameters. It checks the protocol envelope (a string
tool name and absent or non-null, non-array object arguments) and returns the
original parsed object. This avoids default record-schema normalization dropping
own `__proto__` keys. Unknown tools return a fixed protocol error without echoing
the name. Calls route through `executeHTTP`; semantic validation remains exclusively
in the core. Framing, discovery, capabilities and result encoding stay with the SDK.

Undeclared `__proto__`, `constructor`, `toString` and `hasOwnProperty` arguments
produce fixed `INVALID_INPUT` with zero upstream calls. Legitimately declared
`__proto__` arguments advertise and execute correctly; no additional argument-name
restriction is necessary.

Tool names are 1–128 ASCII letters, digits, `_`, `-` or `.`, with no leading or
trailing `-` or `.`. The fixed reserved-name list in SPEC-v0.1.md §3.2 is forbidden as tool
names; it corresponds to the pinned runtime’s standard prototype names and avoids SDK 2.4.0 registry collisions. Invalid names fail only as
`Error("INVALID_MANIFEST")`, before SDK registration can warn or log.

Contract tests use public `createMcpHandler` with `legacy: 'reject'` and an official
client pinned to protocol 2026-07-28. Its injected fetch calls the handler directly;
no sockets or live APIs are used. No compatibility layer is implemented.

Approved SDK boundary: v2.4.0 automatically attaches static
`_meta["io.modelcontextprotocol/serverInfo"]` on wire results. This SDK-owned field
is permitted; the FacetMCP handler adds no metadata. The client decodes away
`resultType`, so tests separately assert the exact wire result (including
`resultType: "complete"`) and the decoded client result. No other extra result
fields, structured content or content blocks are permitted. Discovery/listing may
carry the SDK's standard protocol fields; they contain no upstream or credential data.

## Official stdio boundary

`serveFacetStdio(core, transport)` from `src/stdio.ts` returns the official
`StdioServerHandle`. It uses public `serveStdio` with `legacy: "reject"` and creates
each server through `createFacetServer`. The SDK owns framing, era negotiation,
transport ownership and shutdown. No logging or non-protocol stdout is added.

Spawned-process tests use official `Client` and `StdioClientTransport`, pinned to
MCP 2026-07-28, with `process.execPath` and no shell. They verify modern discovery,
exact tool listing and decoded projection, own `__proto__` rejection before a
throwing upstream transport, empty stderr and bounded shutdown with no remaining
child process. Existing in-process raw-wire tests remain authoritative for exact
wire envelopes. The test-only child uses synthetic fixtures and explicit synthetic
credentials with a deterministic injected transport; it performs no live HTTP.

## Production bootstrap

`facet-mcp <manifest-path>` runs `dist/main.js` through the npm bin entry; an MCP
host may equivalently run Node with that built file and one manifest path.
`src/main.ts` accepts exactly one positional path and no flags, reads one UTF-8
manifest, passes its text and `process.env` explicitly to `loadManifest`, then
starts exclusively through `serveFacetStdio`. One process exposes exactly one tool.
Only the credential selected by `request.bearerTokenEnv` is read and snapshotted
by the core; no environment or configuration discovery is added.

`nativeFetchTransport` from `src/runtime.ts` forwards the existing transport
arguments unchanged to Node's native `globalThis.fetch`, including `GET`, generated
headers and `redirect: "error"`. It returns only `status`, `redirected` and a bound
`text()` wrapper. The unchanged executor owns sanitized upstream error results.

Argument, file-read, manifest and credential startup failures write exactly
`STARTUP_ERROR\n` to stderr, nothing to stdout, and exit non-zero. Successful
operation has protocol-only stdout and empty stderr. Ordinary MCP results and
protocol errors remain with the existing adapter and SDK; EOF shutdown is SDK-owned.
There is no dotenv support, config directory, multiple-manifest loading, stdin
manifest loading, live reload, flag interface or additional credential provider.

Deterministic tests launch the built production entrypoint. A test-only Node
preload blocks and reports any native fetch invocation; discovery, listing and
invalid-input calls make zero network requests. No test switch is added to the
production executable. Tests verify bounded shutdown with no remaining child.

## Controlled live evidence

On 2026-11-21 (Europe/Berlin) the same executable successfully projected GitHub github/docs issue
45334 (167 bytes) and GitLab project 278964 (291 bytes), each within a 1024-byte
budget. `acceptance/live.mjs` requires `FACET_LIVE_ACCEPT=1`, uses credential-free
standalone manifests, invokes each tool once, checks exact decoded envelopes and
SDK identity metadata, and verifies empty stderr and bounded child shutdown.
It makes no direct API calls and writes sanitized `acceptance/evidence.json` only
after both providers pass. This check is separate from the deterministic suite.

All six numbered README criteria passed; see `acceptance/AUDIT.md`. Each live
provider's evidence records exactly `server/discover`, `tools/list`, `tools/call`,
all with protocol `2026-07-28` and valid client capabilities. The acceptance-only
observer delegates the public Transport API without changing messages or options;
it records no IDs, arguments, raw messages or capability payloads. Complete
replacement evidence is written through a temporary file and atomic rename only
after both providers, metadata and shutdown checks pass; failure preserves the
previous evidence.

Deterministic tests establish security contracts; live evidence demonstrates
interoperability. Prototype acceptance does not establish production hardening,
resource isolation, prompt-injection prevention or general-purpose API support.
The Python experiment covers the portable core. The TypeScript server also passes
the informative process corpus over stdio.

## Portable profile adoption — 2026-12-01

The approved pre-public-release v0.1 revision supersedes baseline `ecffd27`;
[SPEC-v0.1.md](SPEC-v0.1.md) remains normative. Output aliases use
`^[A-Za-z_][A-Za-z0-9_]*$` and unsigned ASCII lexicographic order. Selected numbers
must be safe integers; finite fractional/unsafe selections return `VIEW_MISMATCH`.
Binary64 parsing and global non-finite rejection remain unchanged. URL validation
uses the explicit ASCII HTTPS grammar, without WHATWG acceptance or IDNA. Static
paths/queries and UTF-8 argument encoding remain supported. General ECMAScript
number formatting and UTF-16 output-name ordering are no longer requirements.

Both recorded GitHub/GitLab examples remain valid. Historical live evidence was
not rerun, is unchanged, and does not prove the new rejection boundaries. The historical 2026-12-02 core checkpoint recorded 31/31 corpus cases in each language
and 115/115 TypeScript tests. The original 20 corpus expectations are unchanged.
This does not establish full Python MCP conformance or production hardening.

# v0.1 acceptance audit — 2026-11-21 (Europe/Berlin)

The canonical contract is [SPEC-v0.1.md](../SPEC-v0.1.md); [EVALUATION-v0.1.md](../EVALUATION-v0.1.md) interprets these results. This audit records evidence, not additional normative requirements.
The one-shot live run passed for GitHub `github/docs#45334` (167 content bytes)
and GitLab project `278964` (291 content bytes). See `evidence.json` and the two
standalone manifests. Both used the same built production executable and official
SDK 2.4.0 client, pinned to MCP 2026-07-28, with no credentials supplied. Each
provider received one valid tools/call; the frozen executor's one-request behavior
is independently verified by HTTP tests. No network tracing or raw responses were
captured. Child stderr was empty and both child processes exited.

The original six narrow v0.1 prototype acceptance criteria were recorded as passed on 2026-11-21
(Europe/Berlin; the evidence timestamp is UTC). The replacement live evidence
records exactly `server/discover`, `tools/list`, `tools/call` for each provider.
Every request carried protocol `2026-07-28`, a present non-null, non-array client
capabilities object, and clientInfo. Only presence booleans are retained for client
capabilities and clientInfo; no capability payload is retained.

`acceptance/observe.mjs` observes the SDK public Transport.send message objects and
delegates to official stdio without parsing bytes or changing messages/options.
`test/acceptance.test.mjs` verifies delegation by identity, callbacks, optional
properties/methods, unchanged returns/errors, and metadata-only recording.
Deterministic tests establish security contracts; the two live records establish
interoperability. Prototype acceptance does not establish production hardening,
resource isolation, prompt-injection prevention or general-purpose API support.

| README criterion | Concrete evidence | Status |
| --- | --- | --- |
| 1. Modern discovery, listing, live calls, versions, byte counts, protocol failures and complete results | `evidence.json`; `test/stdio.test.mjs`; `test/mcp.test.mjs` modern discovery/exact wire test and required-metadata/unsupported-version regression. Exact wire `resultType` is verified offline; the official client strips it on decoding. | Passed: live metadata evidence is unchanged; focused stdio regressions verify version rejection before and after pinning for tool calls and post-pinning tool listing. |
| 2. Exact scalar projection and excluded-field isolation across output channels | `test/core.test.mjs` both fixture projection tests; `test/http.test.mjs` both exact request/result tests; `test/mcp.test.mjs` both-API changed-excluded-fields regression checks exact wire results, one response/no notifications and no stdout/stderr writes. Spawned tests check empty stderr and SDK decoding errors. | Passed deterministically. |
| 3. Fixed failures, zero calls for invalid arguments, invalid configuration rejection, headers forbidden and bearer validation | `test/core.test.mjs` fixed failures, pointer scalars, manifest shape, bearer tokens, forbidden request.headers; `test/http.test.mjs` failure/status/body matrix and zero-call test; `test/bootstrap.test.mjs` startup failure and guarded-fetch tests; `test/mcp.test.mjs` prototype-key and semantic failures. | Passed deterministically. |
| 4. Exact UTF-8 text budget independent of envelope | `test/core.test.mjs` exact byte boundaries (ASCII, multibyte, escaping, 255/256/257 bytes), complete failure/success mutation tests; `test/http.test.mjs` oversized-output test; exact wire tests include SDK identity outside the budget; live evidence records 167/1024 and 291/1024. | Passed for content-byte enforcement; wrapper fields are not included by the core. |
| 5. Injection boundary, not semantic sanitization | `test/core.test.mjs` same-injection excluded/selected regression for both APIs and deterministic no-semantic-sanitization test. | Passed deterministically. |
| 6. Two APIs through one runtime with manifest-only provider configuration | `acceptance/live.mjs`, both manifests and `evidence.json`; both fixture and HTTP tests. Provider branches in the runner only assert acceptance expectations; production has no provider branches. | Passed live and deterministically. |

## Running the opt-in check

`FACETSIEVE_LIVE_ACCEPT=1 npm run test:live` builds and runs the production entrypoint.
Without the exact opt-in value, the runner refuses to start children or send calls.
It never calls either API itself. Each provider has one tools/call, no retries, and
no successful evidence is written until both providers pass all result and shutdown
checks. Previous evidence remains untouched on failure. The complete replacement is assembled in memory, written to a temporary file beside the evidence, and atomically renamed only after both providers and all checks pass; failure removes the temporary file. Evidence contains selected
results and allowed operational facts only: no raw API responses, headers,
credentials, environment dumps, arguments, JSON-RPC IDs, raw messages or exception stacks.

The specification and evaluation are complete. Next: independent specification
review and a clean-room conformance implementation. No additional runtime features
are part of this step. The recorded acceptance evidence is unchanged.

## Focused consistency regressions

`test/stdio.test.mjs` now exercises structured messages through the official
StdioClientTransport into a spawned server, without an HTTP version header or a
custom wire parser. An unclassifiable opening without version metadata returns
-32022; an opening modern claim with missing/malformed capabilities returns
-32602; missing/malformed required entries after modern establishment return
-32602. Unsupported explicit versions are rejected with -32022 on opening.
The adapter now checks `ctx.mcpReq.envelope` through the public SDK handler
context in both tools/list and tools/call, before tool lookup, semantic argument validation or
execution. Unsupported explicit versions produce the public SDK's -32022 error
with exactly `{"supported":["2026-07-28"],"requested":"2099-01-01"}` in the tested
case. The throwing-transport fixture verifies rejection before upstream execution;
valid listing and calling still succeed after rejected requests. Missing and
malformed metadata retain their prior SDK errors. All 80 current tests pass,
including the clarified criterion 1. Historical live evidence is unchanged;
these additional malformed sequences are verified offline, not by new live calls.

`test/bootstrap.test.mjs` now uses actual byte arrays in native Response objects:
leading UTF-8 BOM removal despite a conflicting charset, malformed UTF-8 replaced
inside selected strings, and decoded invalid JSON producing INVALID_RESPONSE.
Replacement-character output is checked at 255, 256 and 257 bytes against a
256-byte view budget. These are offline native-boundary checks, not new live calls.

## Portable profile adoption — 2026-12-01

The approved pre-public-release v0.1 revision supersedes baseline `ecffd27`;
[SPEC-v0.1.md](../SPEC-v0.1.md) remains normative. Output aliases use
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

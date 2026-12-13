# FacetSieve v0.1 process transcript corpus

[SPEC-v0.1.md](../SPEC-v0.1.md), especially §§8–9 and 12, and the governing
[MCP 2026-07-28 specification](https://modelcontextprotocol.io/specification/2026-07-28)
remain normative. This portable corpus is an executable interpretation of selected
FacetSieve stdio requirements, not a new protocol or a test of the whole MCP protocol.
The [core corpus](README.md) remains separate and unchanged.

## Data and coverage

`process-schema.json` describes format version `1` using JSON Schema 2020-12.
`process-v0.1.json` contains ten independent sessions, each starting a fresh process:

| Session | Steps | Boundary |
| --- | ---: | --- |
| `process.modern-success` | 3 | Modern discovery, exact descriptor, complete successful wire result |
| `process.semantic-input` | 5 | Missing, extra, wrong-type, out-of-range and own `__proto__` arguments |
| `process.call-envelope` | 2 | Unknown tool and array-valued arguments are protocol errors |
| `process.opening-no-version` | 1 | No opening version claim → -32022 |
| `process.opening-no-capabilities` | 1 | Modern opening claim without capabilities → -32602 |
| `process.opening-malformed-capabilities` | 1 | Modern opening claim with malformed capabilities → -32602 |
| `process.established-metadata` | 5 | Required metadata after modern establishment; recovery |
| `process.unsupported-opening` | 1 | Explicit unsupported opening version → -32022 |
| `process.unsupported-established` | 5 | Unsupported call/list after establishment, then successful recovery |
| `process.upstream-sanitized` | 2 | Non-2xx response and transport rejection stay fixed UPSTREAM_ERROR |

Total: **10 sessions, 26 ordered request/response steps**. The runner also has four harness checks, separate from the portable sessions:
a matcher mutation test, two real-child SDK-normalization regressions, and a
delayed-EOF cleanup regression.

Each session supplies manifest JSON text, explicit environment entries, an ordered
list of simulated upstream outcomes, raw JSON-RPC request texts, response matchers,
forbidden sentinel strings and lifecycle assertions. All destinations use the
reserved `.invalid` domain. Credentials and private fields are synthetic sentinels.
Outcome consumption occurs only on an upstream invocation, in list order; attempts
beyond the supplied list must fail the call-count assertion. No real network is used.
All upstream configurations and invocation counts belong to the candidate's test
adapter, not to an MCP extension or a production manifest feature.

Request texts preserve own-member spelling, notably `__proto__`. The reference
runner parses them into ordinary structured JSON messages and uses the public
`StdioClientTransport.send()` API. The official SDK owns serialization, framing and
message decoding. This corpus does not require byte-for-byte request whitespace,
duplicate wire-member behavior, or malformed JSON bytes; these cannot be preserved
by that structured-message API. Malformed *parameters and metadata* are represented
without the high-level client's automatic metadata repair.

## Closed response matching

Matchers recursively describe the entire JSON-RPC response, not a subset snapshot:

- `exact`: structural JSON equality, including types, array order and exact nested
  text strings; object-member ordering outside the selected JSON text is immaterial.
- `object`: requires every `required` member, validates any present `optional`
  member, and rejects every other member. Missing and null are distinct.
- `string`: primitive string with the declared minimum length (currently one).
- `boolean`: JSON boolean only.
- `integer`: integral JSON number at least the declared minimum.
- `enum`: exactly one of the listed strings.

IDs and `jsonrpc` are exact. A protocol error has `error` and no `result`; its code
is exact, and its nonempty message is implementation-specific but subject to the
sentinel prohibition. Unsupported explicit versions have exact `supported` and
`requested` data. A missing opening claim has only the supported-version list.
Metadata errors may omit data or include only the explicitly constrained
`envelope` object, with a known metadata key and a nonempty problem string. Unknown
fields, diagnostics containing sentinels and additional error/result channels fail.
This intentionally does not promise identical SDK diagnostic wording.

Tool execution failures instead have a complete `result`, `isError: true` and
exactly one text block containing `{"error":"INVALID_INPUT"}` or
`{"error":"UPSTREAM_ERROR"}`. Success contains the exact selected text. In either
case there is no structuredContent, resource, extra content block or content
metadata. These assertions compare the wire result, including `resultType`, not
an SDK client's decoded presentation.

Only `_meta["io.modelcontextprotocol/serverInfo"]` is optional on results. If
present it is a closed object containing nonempty `name` and `version`; values
need not identify `facetsieve` and must remain consistent within a session. No other
metadata is accepted. Discovery/listing may include the explicitly named modern
cache fields: nonnegative integer `ttlMs` and `cacheScope` of `public` or `private`.
They are required for listing and optional for discovery. Discovery advertises
exactly the supported revision and tools capability, whose optional `listChanged`
flag is a boolean. These MCP fields are not permitted on tool-call results.

The corpus deliberately constrains discovery to this minimal tool-only candidate
and server identity to name/version. It is not a universal matcher for all legal
MCP discovery fields or richer identity forms. Extending those alternatives would
require explicit corpus review, never an arbitrary-extra-fields matcher.

## Candidate adapter and lifecycle

Each language supplies its own adapter from fixture data to its process executable.
No executable command, module path, callback name, reference mode or implementation
language appears in the corpus. The TypeScript reference is initially the only
process candidate. The Python experiment remains **core-only**, not full FacetSieve
process conformance.

Run the reference checks with:

```sh
npm run test:process-conformance
```

The runner launches `test/fixtures/process-corpus-server.mjs` as a real child via
the official stdio client transport, using an executable and argument vector with
no shell. This new test-only fixture calls the production `serveFacetStdio` boundary
with a validated core and simulated transport. Production sources, existing fixtures
and both core runners are unchanged. A fetch guard makes accidental global fetch
usage fail; the injected transport has no network operations.

Configuration and lifecycle observations use temporary private adapter files, not
stdout/stderr or model-visible metadata. They are deleted after each session.
The test fixture passively copies stdout write chunks into a private audit report
as canonical base64. It forwards each original chunk and write arguments unchanged;
it does not rewrite, generate or replace MCP framing. The official client transport
continues to own actual framing and decoding. After real process closure, the runner
also audits the original bytes: fatal UTF-8 decoding, exactly one nonempty newline-
terminated JSON line per expected step, JSON parsing and the same closed matcher
for every raw object. Blank, diagnostic, extra and unterminated lines fail.

Both raw and SDK-decoded objects must pass, with exact IDs and ordered steps.
Forbidden sentinels are checked in decoded objects, raw objects and raw wire text.
Identity consistency is checked separately on both representations. This second
pass is necessary because SDK normalization can discard unknown fields. Real-child
regressions prove that extra secret fields inside protocol `error` and serverInfo
can disappear during SDK decoding yet remain visible and rejected in the raw audit.
The offline audit is not a replacement transport or framing implementation.

Normal stderr must be exactly empty. Every request has a bounded response wait;
all messages are counted through shutdown so unsolicited output is rejected. EOF
must produce exit code zero, with EOF actually observed and no termination signal,
within the session's 1,500 ms bound. This is shorter than the reference SDK's forced
termination fallback; a fallback signal or missing exit observation fails. The
process must remain alive until EOF. Session and step IDs identify matcher failures.

The runner captures the public child PID and calls `transport.close()` at most
once, retaining that original promise. If the short session deadline expires,
cleanup awaits that same operation, the public close callback and disappearance
of the captured PID within its separate cleanup bound. If necessary, cleanup kills
only that captured PID, waits again and reports a lifecycle failure. An incomplete
cleanup throws and retains audit files rather than silently abandoning a live child.
Temporary files are removed only after close settlement and actual process exit,
with the final audit read into memory or a cleanup failure recorded for reporting.

A real delayed-exit child outlives a 20 ms session bound but exits after a 350 ms
EOF delay, inside the cleanup bound. The regression checks timeout reporting,
exactly one close invocation, retained promise identity, configuration availability
until exit, final audit availability, actual closure and absence of a surviving PID.

The reference fixture's audit is test instrumentation, not a general external
process monitor. Independent candidates must supply equivalent lifecycle evidence,
ideally using their process supervisor's exit/signal observations. It does not
establish behavior of an uninstrumented binary in every host environment.

## Evidence and limits

Expected result text and protocol classifications are derived from SPEC §§8–9.
The public SDK package's modern schemas were consulted to represent MCP-owned
cache fields and optional metadata-error diagnostics accurately; no implementation
output is used to rewrite expected tool data. The runner never updates the corpus.
The JSON Schema is distributable for independent validation; the dependency-free
runner implements the declared matcher vocabulary, not a general JSON Schema engine.

Passing this corpus is not production hardening, host interoperability certification,
network security, exhaustive MCP compliance or an independent-author proof. No live
API, Python MCP implementation, performance measurement or historical live-evidence
update is part of this work. The core corpus's original expectations remain intact.

Verification on 2026-12-02: **10/10 sessions (26 steps)** and all four
harness regressions pass (**14/14 process checks**); full TypeScript suite **129/129**.
TypeScript and Python core corpora remain **31/31** each. Typecheck and whitespace
checks pass. No production source, Python code, core expected value, dependency
or historical live-evidence change was needed.

# Experimental Python FacetMCP core

A Python 3 standard-library-only portability experiment for the
[portable core corpus](../../conformance/README.md), derived from
[SPEC.md](../../SPEC.md). It does not replace the TypeScript implementation and is
not a production runtime or a complete MCP implementation.

## Run

From the repository root:

```text
python3 implementations/python/run_conformance.py
```

Tested with Python 3.9.6. No installation or third-party packages are required.
The runner locates `conformance/core-v0.1.json` relative to its own file, reads it
as external data, and executes every case by phase. It reports stable case IDs
and exits nonzero on failures. Expected descriptors, requests, complete result
objects, exact nested text, UTF-8 lengths and operation counts are compared;
expected values are never rewritten. No real network calls are made.

`run_conformance.py` is a local experiment harness, not a packaged FacetMCP CLI.
It suppresses bytecode-file generation for its own imports. The simulation records
request definitions and body acquisitions; it does not import an HTTP client.
The response content type is accepted as data but cannot override UTF-8 decoding.

## Core interfaces

`facetmcp_core.py` exposes:

- `load_manifest(manifest_json, environment=None)` validates JSON text and returns
  a loaded `Core`; invalid configuration raises `ManifestError` containing only
  `INVALID_MANIFEST`. It never consults the ambient environment.
- `core.describe_tool()` returns a fresh descriptor containing name, description
  and the validated input schema.
- `core.validate_input(input_json)` returns a validated argument object, or `None`
  for invalid input. A valid zero-argument tool returns an empty object.
- `core.build_request(input_json)` returns a fresh private GET definition, or
  `{"error":"INVALID_INPUT"}`. Configured bearer tokens are snapshotted and must
  not be logged; a request definition is not a model-visible result.
- `decode_response(body_bytes)` performs non-fatal UTF-8 decoding and removes one
  leading BOM; no charset-driven fallback is used.
- `core.execute(input_json, response_json)` validates input and projects supplied
  response text without I/O.
- `core.execute_http(input_json, transport)` invokes the supplied synchronous
  callback at most once. The callback receives a request definition and
  `redirect="error"`, and returns an object with `status`, optional `redirected`,
  and `read_body()` returning bytes. The simulation supplies this boundary; there
  is no built-in network transport. Rejected status/redirects prevent body reads.

Parsing rejects duplicates and non-finite numbers. Projection traverses literal
object members and creates a new flat scalar view. Serialization applies the
specified key order, escapes and number rendering; the budget is measured only
after projection. Errors use the exact fixed complete-result structures.

## Evidence and limits

[PORTABILITY.md](PORTABILITY.md) preserves the first complete run separately from
final verification, along with the source-access record and limitations. No
result-driven implementation fix was needed for the first 20 cases.

The author had prior reference-implementation exposure in the conversation.
Although no prohibited source files were inspected for this task, this is not
proof of independent-author clean-room isolation. It is evidence that a separately
authored Python core can consume the portable data without a JavaScript runtime.

The 2026-12-01 adopted profile replaces the former general number formatting and
WHATWG/IDNA requirements with safe-integer output, ASCII identifiers/order and an
explicit ASCII HTTPS grammar. Binary64 parsing and non-finite rejection remain.
The implementation no longer imports decimal or ipaddress, or uses a URL parser;
`urllib.parse.quote` remains solely for UTF-8 argument percent encoding.

The expanded corpus passes 31/31. Historical live evidence was not rerun and does
not prove the new rejection boundaries; both recorded API examples remain valid.
No MCP stdio, discovery, protocol metadata, live APIs, CLI packaging, benchmarks,
deployment or resource isolation is provided. Corpus success is not full v0.1
conformance, production readiness or certification. Original experiment evidence
and author-isolation limitations remain in PORTABILITY.md.

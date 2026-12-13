# FacetSieve v0.1 core conformance corpus

[SPEC-v0.1.md](../SPEC-v0.1.md) remains normative. This corpus is a portable executable
interpretation of selected core requirements, not a second implementation or a
new runtime feature. Its 31 cases deliberately sample high-value boundaries
rather than duplicate the full reference test suite.

Passing this core corpus alone is **not** full process/MCP conformance, production
hardening, or a security certification. The Python experiment covers the core. The TypeScript server also runs the separate process corpus. This corpus does not exercise
MCP framing, metadata, discovery, startup diagnostics, or process shutdown.

## Files and execution

- `schema.json`: JSON Schema draft 2020-12 describing corpus format version `1`.
  This is a schema for test data, not a FacetSieve manifest schema. It cannot replace
  the specification's manifest and execution validation.
- `core-v0.1.json`: self-contained cases for `facetVersion: "0.1"`.
- `../test/conformance.test.mjs`: the Node reference adapter for this data. Run
  `npm run test:conformance`; `npm test` also includes these cases.

The runner uses public `loadManifest`, `core.describeTool`, `core.buildRequest`,
`executeHTTP`, and `nativeFetchTransport` boundaries. It intercepts native fetch
for every case and constructs in-memory Response objects; no network request can
be made by the runner. A simulated redirected response is marked as such without
following a redirect. Test failures identify the stable case ID. No dependency
was added: the reference runner checks the fields it consumes directly, rather
than bundling a general JSON Schema validator. Other implementations may validate
the file against `schema.json` with their own draft 2020-12 validator.

## Portable format

The root contains `corpusVersion`, `facetVersion`, and `cases`. Each case contains:

| Field | Meaning |
| --- | --- |
| `id` | Stable unique case identifier, independent of order. |
| `specSections` | Numeric section references in SPEC-v0.1.md, e.g. `3.1` or `6.1`. |
| `phase` | `manifest`, `request`, or `execution`; the operation being checked. |
| `purpose` | Short rationale for this case. |
| `inputs` | All configuration, direct input and simulated response data needed. |
| `expected` | Exact expected observable outputs and operation counts. |

Case IDs must be unique across the file. Renaming an ID changes its identity;
case ordering has no semantic significance. Unknown corpus versions must not be
silently interpreted as this format. The schema checks structure; unique IDs,
count consistency, exact text bytes and semantics require runner checks.

Every case supplies `inputs.manifestJSON` and an explicit `inputs.environment`
map. These cases use empty environments and no real credentials. An absent named
entry means unavailable; runners must not fall back to ambient environment values.

For request and execution phases, `inputJSON` is the exact direct-input JSON text.
For execution, `response` supplies `status`, `redirected`, `contentType`, and `body`:

- `body.encoding: "json-text"` supplies `body.text`. Encode that exact string as
  UTF-8 when simulating HTTP bytes. The label identifies the intended media form,
  not a promise that the text is valid JSON. Do not parse/re-serialize it first.
- `body.encoding: "base64"` supplies canonical padded RFC 4648 base64 in
  `body.base64`. Decode it to exact HTTP body bytes, then apply SPEC §6.1. Do not
  treat the base64 spelling as the response text. The BOM/malformed-sequence case
  deliberately declares a conflicting charset to test that it is ignored.

Decode the outer corpus JSON once. Preserve embedded manifest/input/response text
verbatim until the implementation's designated parsing boundary. In particular,
duplicate members are represented inside JSON strings, never through a language's
object/map construction. There is no JavaScript/TypeScript object-model convention
in the data format. HTTP request definitions and result objects are ordinary JSON.

## Expected observables

A manifest case either produces the exact `descriptor` or reports only
`error: "INVALID_MANIFEST"`. The corpus does not prescribe a language's exception
class. A request case produces the exact `request` definition but sends nothing.
An execution case produces the exact tool `result` (complete result type, error
flag, one text block, no extra fields). MCP-owned wire metadata is not added at
this core boundary.

`requestCount` counts upstream transport invocations, not constructed definitions.
`requests` lists their exact method/URL/header definitions in order; the reference
runner additionally requires redirect handling to be `error`. `bodyReadCount`
counts acquisitions of response text, not internal stream reads or TCP packets.
The response is merely available as a simulated input until requested; invalid
input must not trigger a request or body read. A rejected redirect must not read
its body. These operation counts are portable assertions, not requirements for
particular language APIs.

`contentBytes` is the UTF-8 length of `result.content[0].text`. Compare JSON result
objects structurally, but compare this nested text **exactly**, without parsing
and normalizing it. This catches ordering, escaping, whitespace, value changes,
and extra data. Fail on unconsumed/unknown phase fields instead of quietly skipping
a case. No case should update expected data automatically.

## Coverage and expectation provenance

The original 20 cases comprise:

| Category | Cases | Focus |
| --- | ---: | --- |
| Manifest | 5 | Valid public descriptor; unknown member; forbidden headers; raw duplicate members; missing credential. |
| Request construction | 1 | Reserved characters and Unicode encoded into one path segment. |
| Invalid input | 3 | Missing, extra and wrong-type arguments; zero requests; invalid input precedes an unsuccessful response and malformed JSON. |
| Projection | 3 | All four scalar types, retained null, escaped literal pointer members, excluded sentinels; missing selection before size failure; selected object rejection. |
| Response handling | 5 | Malformed JSON, duplicate upstream members, array root, redirect rejected before body read, combined UTF-8 BOM removal and malformed-byte replacement. |
| Byte budget | 3 | Exact 255/256/257-byte selected texts at a 256-byte budget, with multibyte Unicode and JSON escaping. |

Expected descriptors, requests, projected texts and error codes were authored from
SPEC-v0.1.md, not generated by running the reference implementation. JSON encoding and
base64 encoding are storage operations; the reference implementation only verifies
the resulting fixed expectations. Byte counts are computed from those independently
authored expected strings. For the boundary cases, the compact `{"v":"..."}`
structure contributes 8 bytes, `é` contributes 2, the escaped quote contributes 2,
and 243/244/245 ASCII `a` characters yield 255/256/257 bytes. At 257 bytes the
expected observable content is only the fixed OUTPUT_TOO_LARGE error text, whose
own byte count is recorded. The combined byte-decoding case starts with EF BB BF,
then contains C3 28 inside a JSON string; its selected value is U+FFFD followed
by `(`.

This first selection uses redirect rejection as its representative upstream-error
case. Non-2xx status matrices, transport rejection, selected arrays, broader URL
validation, number serialization edge cases and MCP-specific cases remain covered
by the larger reference tests, not comprehensively by this corpus. The small
selection therefore does not replace the full normative conformance requirements.

If an independently derived expectation disagrees with an implementation, report
the case ID and the specification issue. Do not silently change the runtime or
bless its output as a replacement expectation.


## Adopted portable profile coverage

On 2026-12-01 the pre-public-release v0.1 profile was revised from `ecffd27`.
Eight cases were added: two manifest rejections (nonportable output alias and
explicit port), five execution cases (ASCII ordering, selected fraction, selected
unsafe integer, unselected finite numbers, safe-integer endpoints), and one exact
static URL/query construction case. Three integer-bearing byte-boundary execution cases were added on 2026-12-02.
Total: 31 cases (7 manifest, 2 request, 22 execution). Expected values were authored from SPEC-v0.1.md, not implementation
output. All original 20 expectations remain unchanged; schema and runners are
unchanged. Both languages pass 31/31. The recorded API examples remain compatible;
historical live evidence was untouched and does not verify the new boundaries.


The integer-bearing boundaries use `{"n":9007199254740991,"v":"<padding>"}`.
Under SPEC §§4.1 and 5, `{"n":` is 5 ASCII bytes, the integer is 16,
`,"v":"` is 6, and `"}` is 2: fixed overhead **29 bytes**. Padding of
226, 227 and 228 ASCII `a` characters therefore yields 255, 256 and 257 bytes.
The first two texts succeed unchanged. The third returns exactly
`{"error":"OUTPUT_TOO_LARGE"}`, **28 bytes** (10-byte prefix, 16-byte code,
2-byte suffix). These expected texts and counts come from the serialization
rules, not either implementation's output. Historical core checkpoint on 2026-12-02:
31/31 cases in each language and 115/115 full-suite tests.

The separate [MCP process transcript corpus](PROCESS.md) covers selected stdio
requests, wire responses and lifecycle behavior; this core corpus is unchanged.

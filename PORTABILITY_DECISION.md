# FacetMCP v0.1 portability decision proposal

Status: accepted on 2026-12-01 as an approved pre-public-release v0.1 revision.
Pre-adoption baseline: `ecffd27`. The analysis and historical limitations below
are preserved; SPEC.md is normative. Reviewed against the local specification, both implementations,
fixtures, acceptance manifests and portable corpus on 2026-11-28. No live API was
called. Historical verification comprised 100 reference tests and 20 corpus cases in each
language; those results do not verify the proposed profile.

## Recommendation

Adopt option 3 before the first public release: portable ASCII output names,
ASCII ordering, safe-integer numeric projection, and an explicit ASCII HTTPS
grammar. Preserve strings, booleans, null, literal object-member pointers, static
queries, UTF-8 argument encoding, fixed failures and the content-byte budget.

Neither demonstrated API requires general floating-point output formatting,
Unicode output aliases, IDNA, ports or browser URL normalization. These facilities
provide breadth for hypothetical integrations, but no demonstrated disclosure
benefit. A fraction-valued measurement or price would cease to be selectable as a
number; that is a real capability reduction, accepted for this micro standard.
Do not silently stringify or round it into the supported domain.

One deliberate qualification: retain §3.1's existing binary64 **parsing** semantics
and global rejection of non-finite parsed values. Remove general binary64
**formatting**, not IEEE 754 parsing. This avoids a new lossless decimal parser,
changes to MCP's already-decoded argument boundary, and changed error precedence.
The resulting profile is language-neutral, not number-representation-neutral.

| Option | Demonstrations | Portability obligation | Cost and decision |
| --- | --- | --- | --- |
| 1. Retain current requirements | Unchanged | Exact general ECMAScript number spelling, numeric-key exception, UTF-16 ordering and full WHATWG/IDNA acceptance | Lowest immediate TypeScript work; leaves the Python parity gaps open. Reject as the minimal standard. |
| 2. Substitute external standards | Can preserve them, depending on chosen profile | Another complete canonicalization/URI contract and migration proof | Standards reuse is useful, but a label change does not remove the difficult behavior. Reject for v0.1. |
| 3. Restrict the supported domain | Both remain valid, with identical selected bytes | Explicit ASCII grammar, safe-integer decimal output, existing string escaping and binary64 parsing | Small bounded changes; best fit for the demonstrated purpose. Recommend. |

For option 2, JSON Canonicalization Scheme is a concrete candidate, but JCS uses
ECMAScript primitive serialization and UTF-16 property ordering; adopting it
would retain the principal number-formatting dependency and change other details
such as treatment of lone surrogates. It is not a simplification here.
[RFC 8785 §§3.2.2–3.2.3](https://www.rfc-editor.org/rfc/rfc8785.html#section-3.2.2).
RFC 3986 provides useful character classes, but its generic URI grammar includes
more than the required HTTPS profile and does not itself select one exact
application acceptance/normalization policy. Use explicit character classes below,
not a new delegation to an unrestricted URI parser.
[RFC 3986 §§3, 6](https://www.rfc-editor.org/rfc/rfc3986.html#section-3).

## What is essential, and what remains compatible

FacetMCP's differentiators are manifest-only provider configuration, explicit
allowlisted projection, rejection of unexpected selected shapes, one-request
execution, closed errors, and a deterministic model-visible byte ceiling. None
requires arbitrary floating-point rendering or browser-style host interpretation.
Deterministic serialization is essential; the entire JavaScript serialization
domain is not. Fixed, reviewable destinations and segment isolation are essential;
normalizing international or unconventional host spellings is not.

Both `fixtures/github.json` and `acceptance/manifests/github.json` use
`api.github.com`, portable output names `title`, `state`, `author`, `url`, and
selected strings. The GitLab counterparts use `gitlab.com`, names `name`,
`visibility`, `namespace`, `description`, and strings or retained null. Their
argument schemas, paths and authentication choices remain valid. The recorded
live projections in `acceptance/evidence.json` also fit. Historical evidence stays
unchanged and does not become evidence of newly added restrictions.

All 20 current corpus cases fit the proposal without changing expected values:
their output names are identifiers, selected numeric data is integral, and hosts
use ordinary lowercase DNS names. In particular, `view.scalars-null-escaped-members`
retains its integer 7 and null, and `budget.255`, `budget.256`, `budget.257` retain
their exact outcomes. Restricting output aliases does not restrict source member
names: `/a~1b/~0key`, numeric object keys, empty member names and literal `*` remain
selectable. An empty fields map and an output alias `__proto__` remain valid.

The same disclosure guarantees survive: excluded data never enters results,
selected values are not semantically redacted, no partial view is returned, and
the byte limit applies after serialization. The host grammar is not an SSRF
defense: DNS can still resolve allowed names to private addresses. No new network
security, resource-isolation or production-hardening claim follows.

## Numeric policy and error classification

Use `VIEW_MISMATCH` for a selected finite parsed number that is fractional or
outside the safe-integer range. The JSON is valid; the selection cannot satisfy
the permitted view domain. This matches rejection of selected objects/arrays and
must win over output-size rejection. Never truncate, round after parsing, emit
null, stringify the value, or return a partial result.

Keep `INVALID_RESPONSE` for malformed JSON, duplicate members, non-object roots,
and any number that parses to a non-finite binary64 value, even in an unselected
field. Thus selected `1e999` is `INVALID_RESPONSE`, not `VIEW_MISMATCH`, because
parsing fails first. `NaN` and `Infinity` are invalid JSON tokens. Both use existing
fixed errors, with no numeric diagnostics. Finite unselected fractional/unsafe
numbers remain allowed. Manifest/input parse failures retain `INVALID_MANIFEST`
and `INVALID_INPUT` respectively.

“Safe integer” describes the parsed value, as today. `1.0` and `1e0` become 1;
`-0` becomes output `0`. Decimal `1.0000000000000001` rounds to 1 and remains
acceptable; `1e-400` rounds to zero. This proposal does not promise exact decimal
token preservation or financial arithmetic. Requiring mathematical integrality of
the original decimal token would be a separate design: it needs token-preserving
validation and reconciliation with MCP argument decoding. Do not smuggle that
larger change into a serialization simplification.

## Proposed normative replacement text

The following replacement blocks were adopted into SPEC.md on 2026-12-01.
All unmentioned sections, including UTF-8 body decoding, errors, credentials and
MCP metadata rules, remain unchanged.

### SPEC §3.1 — replace the numeric paragraph

Manifest, direct core input and response parsing MUST reject malformed JSON,
trailing non-whitespace data and numbers that convert to a non-finite IEEE 754
binary64 value. JSON numbers MUST be interpreted as binary64 values, rounded to
nearest with ties to even. A safe integer is an integral parsed value from
-9007199254740991 through 9007199254740991 inclusive. No exact decimal-token or
arbitrary-precision numeric preservation is promised. This parsing rule applies
to all numbers, including unselected response members. Section 4 further limits
which finite numeric values can be projected; section 4.1 defines their output
without requiring general binary64-to-decimal formatting.

### SPEC §3.4 — replace the entire section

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

### SPEC §4 — replace the first and third paragraphs

`view.fields` MUST be an object mapping output names to pointer strings. Every
output name MUST match the complete, case-sensitive portable ASCII identifier
grammar `^[A-Za-z_][A-Za-z0-9_]*$`. Empty, numeric-only, non-ASCII and punctuation-
bearing output names MUST be rejected as `INVALID_MANIFEST`. An empty fields map
is permitted. The tool-name reserved-name exclusions do not apply to output
names. Source object-member names selected by pointers remain unrestricted JSON
strings under the pointer rules below.

The final value MUST be a string, boolean, null, or a safe integer as defined in
section 3.1. A selected object, array, finite fractional number or finite unsafe
integer MUST cause `VIEW_MISMATCH` for the whole call. Null MUST be retained.
Unselected arrays/objects and finite numbers outside the selected numeric domain
may exist; the entire response still undergoes section 3.1 JSON validity checks.
Non-finite parsed values fail that earlier check with `INVALID_RESPONSE`.

The existing second paragraph (pointer traversal) and fourth paragraph (fresh
flat object, no pass-through, no partial view) remain verbatim.

### SPEC §4.1 — replace the entire section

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

### SPEC §6 step 8 and §8 error table — targeted replacements

Replace step 8 with:

8. **Project.** Resolve every declared pointer as in section 4 into a fresh flat
   object. A missing or non-traversable selection, or a selected value outside
   section 4's permitted scalar domain, returns `VIEW_MISMATCH` for the entire
   call, even if earlier selected values would already exceed the budget.

Replace only the `VIEW_MISMATCH` meaning in the §8 error table with:

| Code | Meaning |
| --- | --- |
| `VIEW_MISMATCH` | Missing/non-traversable selection or selected value outside the permitted scalar domain, including a finite fractional or unsafe number. |

The `INVALID_RESPONSE` row, §6 step 6, every error envelope, and §5 remain
unchanged. No change to §3.3 input value semantics is proposed.

## Versioning decision

Recommend keeping the name v0.1 **only as an explicitly approved pre-public-release
revision**. The task describes that release as still pending; a local freeze and
local commits are not evidence of public publication. Nevertheless, current §12
explicitly requires a later version for incompatible behavior. This proposal
cannot be adopted as a silent clarification under that rule.

If approved before publication, replace §12's versioning paragraph with:

> Unknown manifest versions and keys MUST be rejected. Extensions MUST NOT be
> silently accepted under `facetVersion: "0.1"`. This first-public-release v0.1
> profile supersedes the earlier unpublished draft's general numeric projection,
> output-name ordering and WHATWG URL acceptance rules. Historical draft evidence
> does not establish conformance to this revision. After first public release,
> expanded or incompatible behavior requires a later FacetMCP version.
> Implementers SHOULD publish the tested revision and reproducible conformance
> evidence, and SHOULD NOT characterize prototype conformance as production
> hardening. An implementation MAY use a different language, library or internal
> architecture if these observable contracts remain intact.

Record the adopted revision/date and baseline commit in the migration record.
If v0.1 has already been published or promised as a stable external contract,
use v0.2 instead; do not reinterpret existing v0.1 manifests in place. Public
release history has not been independently established by this repository review.

## Compatibility losses and implementation cost

Previously accepted output aliases such as `""`, `"0"`, `"a-b"`, `"café"` and
emoji become invalid manifests; operators can choose portable aliases without
changing their source pointers. Finite selected fractions and integers outside
the safe range become view failures. Their numeric values are not coerced into
strings; an API-provided string remains a string.

Previously accepted URLs with uppercase hosts, explicit ports, Unicode/punycode
hosts, IP addresses, trailing-dot hosts or single-label hosts become invalid.
Static Unicode must be percent-encoded. Previously tolerated malformed percent
escapes or characters outside the explicit component alphabet become invalid.
Even an empty user-information delimiter is excluded. No new restrictions are
placed on valid Unicode argument values or selected strings.

The proposed host rule is a small general DNS-shaped grammar covering
`api.github.com`, `gitlab.com`, and test hosts such as `example.invalid`. A
two-host allowlist would be smaller literally but would introduce provider policy
and defeat manifest-only integration. Alphabetic final labels, no `xn--`, no
ports and lowercase-only spelling deliberately avoid numeric-host and IDNA
interpretation without implementing a domain-name ecosystem.

Source inspection supports these bounded estimates, not a promised net line-count
reduction:

- Python: `_decimal_number` occupies 36 lines (143–178), including comments and
  spacing. Replace its decimal search/formatting with safe-integer decimal output;
  remove the `decimal` import. Remove `_key_order`'s four-line special comparator
  and use ordinary ASCII-name sorting. Roughly 40 lines of specialized machinery
  disappear before small replacement checks are counted.
- Python: `_url_parts` is about 33 lines. Replace its `urlsplit`, IDNA and IPv6
  branches with the explicit grammar; remove `ipaddress` and `urlsplit`, retaining
  UTF-8 percent encoding. This is replacement work, not deletion of all URL code.
- TypeScript: the existing serializer is one `JSON.stringify` call, so source
  size need not fall. Add output-name validation and a safe-integer projection
  check; existing sorted insertion plus `JSON.stringify` produces the proposed
  bytes on that restricted domain. Replace WHATWG construction and normalized-path
  comparison with host/component validation. `src/json.ts` need not change.
- Conformance: remove the obligation to prove shortest decimal output across
  binary64 values, numeric-index output-key ordering, UTF-16-vs-code-point ordering,
  IDNA mappings, numeric-host interpretations and port normalization. Replace it
  with grammar tables, safe-integer edges, rejection cases and exact bytes.
  Existing coverage is sparse in the removed domains, so the suite may grow while
  the standard becomes substantially easier to implement and verify.

Binary64 parsing, duplicate-key detection, JSON escaping (including lone
surrogates), UTF-8 replacement decoding and safe request encoding remain real
portability obligations. Do not describe either implementation as fully proven
merely because the two recorded gaps are narrowed.

## Files affected in a following implementation task

| Files | Necessary action |
| --- | --- |
| `SPEC.md` | Adopt the replacements, version decision and revision record. |
| `src/index.ts` | Constrain output aliases and projected numbers; replace URL acceptance checks. |
| `implementations/python/facetmcp_core.py` | Same checks; replace general number formatter/key ordering and URL parser dependencies. |
| `test/core.test.mjs` | Add numeric/name/order tests; move the currently valid `:443` URL to rejection coverage. Keep non-finite JSON rejection tests. |
| `test/request.test.mjs` | Replace the preservation fixture `https://EXAMPLE.com:443/...` with a valid lowercase, port-free origin; retain `%2f` case, repeated slash and query preservation; separately reject the old form. Add URL grammar boundaries. |
| `test/http.test.mjs` | Add finite fractional/unsafe projection failures and precedence coverage through execution. |
| `conformance/core-v0.1.json` | Add a small portable set of the new requirements; keep all current case expectations unchanged. |
| `conformance/README.md` | Describe the revised coverage and revision identity. |
| `README.md`, `CORE.md`, `EVALUATION.md`, `acceptance/AUDIT.md` | Update scope/implementation notes and distinguish historical acceptance from verification of the adopted revision. |
| `implementations/python/README.md`, `implementations/python/PORTABILITY.md` | Explain the new domain and append new results; preserve first-pass hashes/results and all original limitations as historical evidence. |

No content changes are needed in the two fixtures, two acceptance manifests,
§13's example manifest, or `acceptance/evidence.json`. The generic corpus schema
and both runners already represent these manifest/request/execution cases as raw
JSON text and exact expected results; no schema or runner change is anticipated.
No dependency, lockfile, MCP adapter, stdio/bootstrap, or transport change is
needed. Existing MCP/process tests must still run unchanged. Do not update
historical live evidence or claim new live verification.

## Regression and corpus plan

Use focused parameterized local tests for the full grammar; add representative
portable cases rather than copying every parameter into the corpus.

1. Accept output names `ID`, `itemA2`, `_page`, `a`, `aa`, `__proto__`; reject
   empty, digit-leading, hyphenated, spaced, Unicode and surrogate names. Verify
   ASCII order, for example `A`, `_a`, `a`, `a0`, `aa`. Retain empty-view `{}` and
   literal escaped pointer coverage with arbitrary source names.
2. Project both safe-integer endpoints, zero, negative zero, `1.0`, and `1e0`
   with exact decimal bytes. Reject selected `1.5`, `-0.5`, `9007199254740992`,
   `-9007199254740992` and `1e20` with exact `VIEW_MISMATCH` (25 content bytes).
   Include an oversized string plus a bad numeric selection to prove precedence.
3. Retain global `INVALID_RESPONSE` for `1e999`, including in unselected data,
   and malformed `NaN`/`Infinity`. Add finite unselected fraction/unsafe acceptance.
   Pin preserved rounding semantics with raw JSON `1.0000000000000001` and
   `1e-400`; never construct these through a host-language numeric literal.
4. Accept lowercase multi-label hosts, digits/hyphens within ordinary labels,
   63-character labels and 253-character total hosts; reject empty labels,
   overlong labels/hosts, numeric final labels, `127.0.0.1`, `2130706433`,
   `0x7f000001`, `[::1]`, `localhost`, uppercase, trailing dots, ports, userinfo,
   percent-encoded hosts, Unicode and `xn--` labels. No DNS lookup occurs.
5. Preserve `/`, repeated slashes, repeated placeholders, zero-argument paths,
   empty arguments where allowed, encoded braces, `%2f` case, `?`, `?a=&a=2&&`,
   and query slashes/question marks. Reject invalid `%`/`%G0`/`%0` units and all
   literal/mixed percent-encoded dot segments. Preserve reserved/Unicode argument
   encoding as one segment; validate static non-ASCII requires percent encoding.
6. Keep exact 255/256/257-byte corpus vectors and add an integer-bearing budget
   boundary. Keep null, Unicode, JSON escaping, excluded sentinels, response-byte
   decoding, fixed envelopes, request counts and immutable policy assertions.

For new execution corpus cases, specify the complete request, exact result text,
UTF-8 count, one request and one body read for projection failures. Invalid
manifest cases have zero requests. Invalid-input precedence remains zero calls.
Author expected values from the adopted rules, not generated implementation
output. No existing corpus expectation needs to be rewritten to obtain a pass.

## Migration checklist

- Confirm the pre-public-release assumption and explicitly approve the scope
  revision; otherwise assign v0.2 and plan version separation first.
- Adopt the exact text and record its revision without erasing the prior frozen
  baseline or old portability findings.
- Add focused specification-derived regressions/corpus vectors before changing
  implementations. Keep both demonstrations and all 20 existing expectations.
- Implement the restricted checks independently in both languages; preserve
  binary64 parse semantics, error ordering and public result shapes.
- Run Python corpus, syntax checks, TypeScript typecheck, full tests, corpus and
  whitespace checks. Investigate discrepancies against the specification, not
  by blessing one implementation's output.
- Append measured results and updated coverage limits. Review exact byte equality
  for existing fixtures; do not relabel old live evidence as a new acceptance run.
- Re-freeze only after those checks. No MCP work, benchmarks or network calls are
  prerequisites for this portability change.

## Rejected complexity

Intentionally exclude general floating-point output, arbitrary-precision numeric
projection, decimal arithmetic, numeric coercion, arbitrary output aliases,
numeric-key promotion, UTF-16 name ordering, full JCS adoption, IDNA/UTS mappings,
Unicode or alternate-spelling hosts, IP literals, ports, userinfo, trailing-dot
normalization, browser URL repair, malformed percent escapes, and transport-driven
manifest acceptance. Do not add compatibility flags for these exclusions.

The recommendation strengthens FacetMCP's identity by making a manifest's
disclosure policy and exact output ceiling independently reproducible with a
small, explicit domain. It keeps useful Unicode data and portable source
selection while declining unrelated general-purpose serialization and URL
compatibility work. The genuine approval decision is whether to adopt this
pre-release narrowing; the only external fact needing confirmation is whether
v0.1 has already been released or promised as stable. No further technical choice
is left unspecified by this proposal.

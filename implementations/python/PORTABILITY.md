# Python core portability experiment

## Scope and independence record

Behavioral sources for this task were restricted to `SPEC.md`,
`conformance/README.md`, `conformance/schema.json`, and
`conformance/core-v0.1.json`. No files under src/, dist/, or test/, and no CORE.md,
were opened or inspected during this experiment. Existing reference checks are
executed only at the end, as authorized; their code is not consulted.

This is **not an independent-author clean-room validation**: the same conversation
contains earlier reference-implementation work. Prior exposure cannot be removed.
The new Python code was authored for this task from the permitted specification
and corpus rather than copied or translated from reference files. The evidence
supports a restricted-source portability experiment, not proof of author isolation.

## First complete run — recorded before any result-driven fixes

- Date: 2026-11-24 (Europe/Berlin).
- Command: `python3 implementations/python/run_conformance.py`.
- Python: 3.9.6.
- Passed: **20**. Failed: **0**. Total: **20**.
- Failing case IDs: none.
- Failure classifications: no implementation defect, specification ambiguity,
  or corpus-format portability failure was exposed by this run.
- No expected values were rewritten, and no result-driven fix preceded this record.

Source hashes at first run:

- `facetmcp_core.py`: `6250cba87439c1bea570a59a098aa380ee791580ff0a0d325d59da461f30a05b`
- `run_conformance.py`: `d51cbd066e9f0230e2e649d78a12823f1b7bc1a4dbf1885aaad51be657080f40`

First-run output:

```text
Python 3.9.6
PASS manifest.valid-public
PASS manifest.unknown-key
PASS manifest.forbidden-headers
PASS manifest.duplicate-member
PASS manifest.missing-credential
PASS request.segment-encoding
PASS input.missing-precedes-response
PASS input.extra-member
PASS input.wrong-type
PASS view.scalars-null-escaped-members
PASS view.missing-precedes-size
PASS view.non-scalar
PASS response.malformed-json
PASS response.duplicate-member
PASS response.non-object-root
PASS response.redirect
PASS response.utf8-bom-replacement
PASS budget.255
PASS budget.256
PASS budget.257
RESULT: 20 passed, 0 failed, 20 total
```

## Final run

Final verification on 2026-11-24, using Python 3.9.6:

- `python3 implementations/python/run_conformance.py`: **20 passed, 0 failed**.
- Failing case IDs: none.
- No implementation fixes were made after the first run. Both Python source-file
  hashes still match the first-run hashes; final per-case output matches verbatim.
- `npm run typecheck`: passed.
- `npm run test:conformance`: **20 passed, 0 failed**.
- `npm test`: **100 passed, 0 failed**.
- `git diff --check`: passed.

The existing checks were executed only after Python implementation and first-pass
recording were complete. No prohibited reference file was opened or inspected in
this task. Git reports no tracked-file changes: specification, corpus expectations,
existing sources/tests, dependencies and live evidence are unchanged. Only the
four experimental Python files are new. No live request, commit, remote change or
push occurred.

## Portability observations and limits

1. Python's default JSON decoder silently collapses duplicate members and accepts
   non-JSON numeric constants. The implementation uses object-pair handling,
   constant rejection and finite binary64 parsing. Duplicates remain detectable
   even in unselected nested objects and after escape decoding.
2. Python integers have arbitrary precision and booleans subclass integers.
   JSON numbers are deliberately parsed as finite binary64 values; integer input
   validation explicitly excludes booleans and uses the specified safe range.
   Structural comparisons distinguish booleans from numbers, while treating JSON
   integral and fractional number representations by numeric value.
3. Python string ordering is not UTF-16 ordering, and ordinary dict iteration does
   not promote integer-like keys. Serialization implements the specified numeric
   key group followed by UTF-16 code-unit order. JSON escaping preserves Unicode
   and escapes isolated surrogates rather than ASCII-escaping every non-ASCII value.
4. Python's ordinary float JSON spelling does not supply the specified canonical
   rendering. A separate decimal round-trip search and formatting step is used.
   The corpus exercises an integer selected number, not the full binary64 space;
   exhaustive equivalence with the externally referenced ECMAScript algorithm
   remains unverified. No JavaScript engine or reference serializer was used.
5. UTF-8 replacement decoding with a leading BOM removed is available through
   Python's `utf-8-sig` codec with `errors="replace"`. The configured content type
   does not select a different codec. The combined BOM/malformed sequence case and
   exact Unicode/escaping byte boundaries pass unchanged.
6. The schema and corpus required no language-specific object construction:
   duplicate JSON is stored as text and malformed bytes as base64. The runner
   interprets all phases generically, compares the complete expected observables,
   checks counts and exits nonzero on any mismatch. It is not a general JSON
   Schema validator. No case ID, expected value, provider or fixture is used to
   select implementation behavior.
7. SPEC §3.4 delegates full URL parsing to WHATWG, which is not reproduced in the
   four allowed files and has no exact Python-standard-library counterpart.
   The experiment enforces the explicit literal HTTPS, credentials, dot-segment,
   placeholder, query and encoding rules using stdlib parsing. Full WHATWG/IDNA
   acceptance equivalence, particularly unusual numeric hosts and international
   domains, is **not claimed**. That portion is deferred rather than inferred
   from the prohibited reference implementation. This is a known coverage and
   implementation limitation outside the 20 corpus cases, not a corpus failure.

No ambiguity blocking a corpus case was found. The specification's references to
external URL/serialization standards are normative dependencies, not permission
to infer all edge behavior from these 20 examples. Under the four-file source
restriction, this experiment cannot establish full conformance to those external
algorithms. Further independent review is needed before claiming general parity.

The code is experimental: passing this core corpus is not full v0.1 process/MCP
conformance, production hardening, resource isolation, security certification or
independent-author validation. No MCP transport, discovery, protocol metadata,
live API client, packaging, benchmarks or deployment was implemented.


## Post-adoption verification — 2026-12-01

The approved pre-public-release v0.1 profile supersedes baseline `ecffd27`.
The first-pass hashes, 20/20 results and limitations above describe the original
experiment and are preserved verbatim as historical evidence.

The Python update was derived from the accepted SPEC.md, corpus and portability
decision, not translated from the TypeScript update. This remains a restricted-
source portability experiment in a conversation with prior reference exposure,
not proof of independent-author isolation. The new implementation removes the
shortest-round-trip decimal algorithm, numeric-key/UTF-16 ordering and URL/IDNA
parser branches. It retains standard-library `urllib.parse.quote` for argument
encoding; no network access is performed.

Historical post-adoption results (2026-12-02): Python 3.9.6, corpus **31 passed, 0 failed**; syntax
compilation passed. TypeScript corpus **31 passed, 0 failed**, full suite
**115 passed, 0 failed**; typecheck and whitespace checks passed. Eleven new corpus
cases preserve all original 20 expected cases. Both API demonstrations remain
compatible. Historical live evidence is unchanged, was not rerun, and does not
establish these new rejection rules.

General ECMAScript number serialization and full WHATWG/IDNA equivalence are now
excluded behavior, not outstanding requirements of this revision. Binary64 parse
rounding, Unicode escaping/decoding and request encoding remain portability
obligations; the corpus is not exhaustive proof. Python still has no MCP/process
implementation. No new claim of production hardening or security certification
is made.

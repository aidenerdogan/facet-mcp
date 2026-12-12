# FacetMCP v0.1 Comparative Evaluation

This is an informative evaluation of the accepted pre-public-release [v0.1 specification](SPEC.md) and its reference implementation. It is not a benchmark, independent security audit or claim of superiority over general MCP servers.

## Research question

Does a restricted, declarative disclosure profile at the MCP adapter boundary make single-record API tools easier to reuse and audit than either ordinary API calls with host-specific filtering or individually handwritten MCP servers, while preserving a precise output boundary?

The question concerns where disclosure policy lives and how it can be checked. It is not whether MCP needs a new transport, whether scalar selection is novel, or whether all APIs should use the same wrapper.

## Method

The project separated deterministic security-contract checks from live interoperability evidence:

- Synthetic GitHub issue and GitLab project fixtures supplied different nested object shapes and independently specified expected projections, including null. Excluded fields and siblings contained sentinels. Mutation-sensitive assertions checked values and exact success/error envelopes.
- Offline tests exercised strict manifest/input validation, static HTTPS request construction, Unicode and JSON Pointer behavior, duplicate keys, credential snapshotting, exact byte boundaries and sanitized failures. Injected HTTP transports checked one-request execution, redirect rejection, malformed transport objects and no retries.
- Official SDK in-process MCP tests checked discovery, exact schemas, fixed semantic-input errors, own prototype-named keys, metadata rejection, unsupported versions and complete wire envelopes. They used public handlers with no sockets.
- Spawned-process tests checked official stdio discovery, listing, invocation and shutdown. Production-bootstrap checks launched the built executable, tested fixed startup failures, and blocked native fetch while verifying invalid-input rejection.
- The opt-in live runner launched the same production executable separately for public GitHub issue `github/docs#45334` and GitLab project `278964`. Only the manifest and call input changed. Each provider received one valid tool call in the recorded run, with no retries or direct API call from the runner. The acceptance-only observer recorded approved metadata from public transport `send()` objects without changing messages or options.

The first live run established projected results but lacked recorded per-request metadata. The authorized replacement run closed that evidence gap; it did not add runtime behavior. The current [evidence file](acceptance/evidence.json) describes that successful replacement run, rather than multiple independent trials. The [audit](acceptance/AUDIT.md) maps every numbered prototype criterion to concrete checks.

## Results

At the frozen checkpoint, the default offline suite has **69 passing tests**. Type checking and whitespace validation also pass. Test count is a description of coverage artifacts, not a measure of security strength or exhaustive state-space coverage.

| Recorded live result | Content bytes | Configured budget | Observations |
| --- | ---: | ---: | --- |
| GitHub `github/docs#45334` | 167 | 1024 | Exactly title, state, author and the selected issue URL. |
| GitLab project `278964` | 291 | 1024 | Exactly name `GitLab`, visibility `public`, namespace `gitlab-org` and a string description. |

These counts measure the UTF-8 compact text in `content[0].text`, not the full MCP envelope or raw HTTP response. Raw live response sizes were deliberately not retained; no response-reduction percentage can be calculated from this evidence.

For both providers, the recorded request sequence is exactly:

```text
server/discover → tools/list → tools/call
```

Every recorded request used protocol `2026-07-28`, with client capabilities and clientInfo present. The observer checked that capabilities were a non-null, non-array object; the evidence retains presence booleans, not their contents. Both negotiated the modern era, exposed one expected tool, returned only the selected compact result plus permitted static server identity metadata, had empty child stderr, and shut down cleanly. Exact wire `resultType: "complete"` is checked offline; the official client removes it from decoded live results.

The evidence records Node `v26.7.0` and server/client SDK `2.4.0`. Its UTC timestamp is `2026-11-20T23:16:02.308Z`, corresponding to **2026-11-21 in Europe/Berlin**, the acceptance date. All six original narrow prototype acceptance criteria were recorded as passed at that checkpoint. The later clarified protocol criterion is also verified: an adapter-level guard using public SDK context and errors rejects unsupported revisions after modern pinning for both listing and invocation. Spawned offline regressions verify this correction; the historical live evidence is unchanged. This is evidence of these records and this implementation working together, not a compatibility claim about every MCP host, API or deployment.

## Comparison

The first two columns describe possible engineering approaches, not experimentally measured competing implementations. A careful host filter or handwritten server can reproduce FacetMCP's behavior.

| Dimension | Ordinary API call + host filtering/pass-through | Handwritten MCP server | FacetMCP v0.1 |
| --- | --- | --- | --- |
| Model-visible minimization | Depends on host policy; pass-through exposes the full supplied response. | Can enforce any chosen projection. | Explicit scalar allowlist; undeclared fields never enter the selected view. |
| Policy location and auditability | Usually host/application code or configuration. | Server code and its tests; organization varies. | One strict manifest plus a shared normative execution contract. |
| Reuse across models and hosts | Requires a compatible host integration. | Standard MCP makes server tools reusable by compatible clients. | Same MCP reuse; declarative manifests also reuse the common restricted engine. |
| Implementation effort | Simple for a one-off call; filtering and failures need deliberate handling. | Developer implements tool schema, request mapping and disclosure rules. | Within the supported subset, provider configuration is a manifest; the shared runtime still needs maintenance. |
| Expressiveness | Determined by API and host code. | Can implement multi-step workflows, writes and richer outputs. | One GET, required bounded inputs, object-member scalar projection. |
| Deterministic output bounds | Possible if the host implements and tests them. | Possible with equivalent serialization and error rules. | Required UTF-8 content budget, exact serialization and fixed overflow failure. |
| Existing MCP clients | An API call alone is not an MCP tool. | Compatible when the server implements the client's MCP revision. | Uses standard MCP 2026-07-28 stdio; this revision and SDK arrangement were tested. |
| Security guarantees | Depend on filtering, validation and transport choices. | Can equal or exceed this profile's controls. | Narrow field/byte boundary; no semantic DLP, authorization or resource isolation. |
| Operational complexity | Host owns HTTP configuration, credentials and execution. | MCP process/service plus its provider logic. | One manifest/tool per process, credential provisioning and MCP lifecycle; fewer features, not zero operations. |
| Performance evidence | No comparative measurements here. | No comparative measurements here. | No latency, throughput, CPU or memory benchmark performed. |

## Interpretation

FacetMCP's primary differentiator is **declarative, reusable, testable disclosure control at the MCP adapter boundary**. The manifest makes output selection and size policy inspectable independently of provider-specific application code, while the execution contract specifies failure behavior and closes alternate result channels.

Its secondary potential benefit is reducing repeated provider-specific wrapper logic and policy drift. The two differently shaped APIs used one executable with manifest-only provider configuration. That supports the reuse mechanism within this subset. It does not quantify maintenance savings, developer productivity or drift reduction across a larger organization.

Handwritten MCP servers can implement the same security behavior, including exact field selection, duplicate-key rules, fixed errors and byte budgets. Ordinary host code can also enforce an equivalent local boundary. FacetMCP packages those choices into a smaller shared contract rather than inventing an otherwise unavailable control. If a tool needs arrays, writes, pagination or a workflow, a handwritten server may be the appropriate choice; v0.1 deliberately cannot express it.

The project should therefore be described as a constrained MCP profile and reference implementation, not a superior replacement for general MCP servers. Its tradeoff is less expressiveness for a smaller policy surface that is easier to inspect and test.

## Performance position

No latency, throughput, CPU or memory benchmark has been performed. Speed is not a demonstrated differentiator. Neither successful tests nor the small projected outputs establish that this adapter runs faster than a handwritten server or an ordinary API call.

Output minimization may reduce downstream model context usage when the alternative would expose more response data. No tokenization, model cost or end-to-end latency comparison has been measured. Raw response download and parsing still happen before projection, so a small selected view does not demonstrate lower upstream bandwidth, peak memory or CPU consumption. Future performance work should measure equivalent policies and workloads before making speed or cost claims.

## Limitations and threats to validity

- Only two public single-record APIs were exercised live; the records and their values can change. There is no estimate of reliability across repeated runs, outages, authenticated APIs or broader providers.
- Selection is limited to scalar values reached through object members. The evidence says nothing about lists, pagination, aggregation or transformations.
- There is one reference implementation, one tested SDK version and no independent second implementation. A shared defect in the implementation and its tests remains possible; public SDK interoperability is not universal-host coverage.
- Most adversarial coverage uses deterministic fixtures and controlled transports. It tests the stated boundary, not a hostile or compromised host/process/dependency model.
- The complete raw response enters memory. There is no download-size policy or CPU, memory, latency or session isolation. A small content budget does not contain resource exhaustion.
- Selected fields may contain credentials, secrets, false information or prompt injection. They are intentionally not semantically redacted. GET does not prove that an upstream service lacks side effects.
- SDK parsing happens before adapter validation. Duplicate MCP wire members cannot be recovered by the adapter; duplicate rejection applies at the manifest, direct-input and upstream-response parsers.
- Live raw responses and headers were deliberately excluded from evidence. Independent raw-to-projection comparison and raw-size reduction analysis are therefore unavailable; exact projection and excluded-field isolation are established by controlled fixtures instead.
- There are no experimental handwritten-server or host-filtering baselines, usability studies, development-time measurements or performance benchmarks. The comparison of engineering tradeoffs is reasoned analysis, not a measured ranking.

## Decision

Continue as a small proposed standard plus reference implementation. The existing evidence supports a meaningful distinction in policy representation and repeatable disclosure enforcement, sufficient to justify portability work, not runtime expansion.

Keep v0.1's runtime frozen. Next obtain independent specification review and a clean-room conformance implementation, particularly for serialization, URL handling, name rules and the MCP parsing boundary. Measure performance with comparable workloads before making speed claims. Prototype acceptance does not establish production hardening, resource isolation, prompt-injection prevention or general-purpose API support.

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

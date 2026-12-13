# REST manifest 1.1

This profile extends [1.0](../SPEC.md). It is opt-in from package 1.3.0 onward. A 1.0 policy keeps the original grammar and behaviors. A manifest or directory may contain only one REST profile. The separate stdio proxy, interactive generator and OpenAPI importer retain their original formats.

## Try two pages offline

The [order policy](../examples/advanced/orders.json) selects the shop name and item prices. The pages also contain costs and customer information. Only the named fields can be returned. Run from a checkout after `npm ci && npm run build`.

```sh
cd examples/advanced
node ../../dist/main.js preview orders.json orders '{"region":"eu"}' page-1.json page-2.json
```

```json
[{"id":1,"lines":[{"price":"19.9900","sku":"B"}],"shop":{"name":"Elm"}},{"id":2,"lines":[{"price":"0.123456789012345678901","sku":"A"}],"note":"Gift","shop":{"name":"Oak"}}]
```

Run again with only the first file. The response says that more pages exist, so the CLI exits 2 with `{"error":"VIEW_MISMATCH"}`. The example uses a reserved host and is intended for local replay.

To migrate a tool, copy the existing policy, change its `facetVersion` to `"1.1"` and add only the new rules it needs. Review `diff --fail-on-risk` and replay real shapes using sanitized fixtures. A profile change triggers review. The 1.1 byte ceiling and work limits apply even when you use only scalar fields.

## Selection rules

The following requirements supplement the 1.0 grammar. All other rules still apply, including duplicate-key rejection, JSON Pointer escaping, closed object shapes, compact sorted output, explicit nullability and rejection of partial views.

| Member | Contract |
| --- | --- |
| `view.maxBytes` | Required safe integer in 256–2,097,152. Counts all successful content copies. |
| `view.structured` | Optional boolean, default false. Add the structured copy described below. |
| Typed field `optional` | Optional boolean, default false. Omit the alias if an object member on its path is absent. A present null still requires `nullable`. A non-object intermediate fails even for optional fields. |
| Typed field `maxBytes` | Optional positive safe integer. Limit the compact UTF-8 JSON value, including quotes, escapes, brackets and selected descendants. Exclude the alias and colon. A null costs four bytes. |
| `type: "object"` | Require a nonempty `fields` map. Evaluate pointers relative to the selected object. |
| `type: "list"` | Require `fields` and `maxItems` in 1–1000. Project each object in source order. Empty arrays are valid. |
| `type: "decimal"` | Emit the original number token or string as a JSON string. Preserve sign, scale, trailing zeros and exponent. No arithmetic or normalization. |

An exact decimal is 1–128 ASCII characters in JSON number grammar. A numeric token must pass the document-wide finite binary64 check. A string such as `"1e400"` is preserved literally. Supply original JSON text to both cores. Parsing into a float first can lose information. String enums and `maxLength` remain specific to string fields.

At most eight nested object or list rules may occur along a path, excluding the root list. Each response page allows 10,000 field visits, including absent optional selections and repeated aliases. Exceeding this runtime bound yields `VIEW_MISMATCH`. Within a page, shape failures take priority over output overflow. A field or result over budget returns `OUTPUT_TOO_LARGE`. The adapter never truncates a value.

## Pagination

```json
{"pageKey":"page","hasMore":"/meta/more","maxPages":3}
```

Add this object as `request.pagination`. It requires a root `view.list` with a nonempty pointer. The three members are mandatory. The identifier `pageKey` cannot already be a query key. The endpoint must have no literal query. The non-root member pointer `hasMore` must differ from the list pointer. `maxPages` is a safe integer from 1 through 10.

For one admitted invocation, GET page 1 with the page key appended after the sorted caller bindings. Each page must contain the list and a literal boolean at the continuation pointer. When true, increment the page number by one and use the same endpoint, caller bindings and credentials. Never follow a supplied next URL. False ends the sequence, including on an empty page. A true marker at the page cap fails with `VIEW_MISMATCH`. The root item limit applies across all pages. Preserve page order without sorting or deduplication.

Stop on the first failing page. Earlier pages stay private. The HTTP deadline and response allowance cover the entire call. For each page charge the greater of decompressed bytes and the decoded text's UTF-8 size. A custom Node transport should supply `bodyBytes` after reading to account for changes during decoding. The text size is always checked. Cancellation stops further reads. The policy's output limit applies to the combined view, with one array frame. An invocation may make up to ten GETs, so plan provider quotas accordingly. Page-number pagination cannot guarantee a stable snapshot of a changing service.

### Opaque cursors

Many providers return a token for the next page instead of numbered pages. Add `cursor`, a JSON Pointer to that token in each response:

```json
{"pageKey":"after","hasMore":"/paging/more","cursor":"/paging/next","maxPages":3}
```

`cursor` must differ from `hasMore` and from the list pointer. Page 1 is requested without `pageKey`. While `hasMore` is true, the member at `cursor` must be a string of 1 to 256 characters from `A-Z a-z 0-9 . _ ~ + / = : -`, otherwise the call fails with `VIEW_MISMATCH`. Page N+1 appends `pageKey` with that token percent-encoded, after the sorted caller bindings. The token is read only while `hasMore` is true, so a final page may carry null or nothing there. Every other rule above is unchanged: the same host, path and credentials, never a supplied URL, the page and item caps, atomic failure and fixed errors. The token comes from the provider and is never returned to the caller, listed in the tool schema or logged. A provider that repeats a token still stops at `maxPages`. A cursor can be present only in 1.1 policies. `inspect` shows `cursor: true`, and a policy diff reports `PAGINATION_CHANGED` when it is added, removed or moved.

Use Node `core.executePages(inputJSON, responses)` or Python `core.execute_pages(input_json, responses)` with an ordered array of raw JSON strings. Missing and extra pages fail. The single-response API accepts only a complete one-page sequence. Offline execution performs no network calls.

## Structured results and credentials

With `structured: true`, MCP returns the approved text and a structured object. Single records use the object itself. Lists use `{"items":[...]}`. Count both compact representations, including the wrapper, toward the per-call limit and Node session budget. CLI preview prints the text once after the same policy check. Errors contain only fixed text. Structured views reject the alias `__proto__` anywhere at load time and isolated surrogate characters in selected values at execution time.

Use `"apiKeyEnv":"ORDERS_API_KEY"` on the request to resolve one credential at startup. The value follows the bearer token character rules. The exact header is `X-API-Key`, with no prefix. A tool may choose one API key or one bearer token. No custom header names, caller-selected keys or query credentials are supported. Keep the policy, process environment and executable under operator control. A provider can echo secrets in allowed fields, so inspect those fields before deployment.

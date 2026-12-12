# Python offline core

Run the same disclosure policy as the Node server against JSON text you supply.
This implementation uses the Python standard library and supports [1.0](../../SPEC.md)
and [0.1](../../SPEC-v0.1.md) manifests. It has no network client or MCP server.

## Try a list projection

Run this from the repository root with Python 3.9 or later. The example loads
the GitHub bundle and uses the included response fixture. It makes no API calls.

```python
from pathlib import Path
from implementations.python.facetmcp_core import load_tools

policy = Path("examples/github.json").read_text(encoding="utf-8")
response = Path("examples/pulls.json").read_text(encoding="utf-8")
tools = {tool.describe_tool()["name"]: tool for tool in load_tools(policy)}
result = tools["open_pulls"].execute('{"count":2}', response)
print(result["content"][0]["text"])
```

```json
[{"author":"ada","number":11,"title":"Fix link"},{"author":"lin","number":12,"title":"Update guide"}]
```

Neither the email nor the body is selected. If any row fails a field check,
the entire result becomes `{"error":"VIEW_MISMATCH"}`. A valid list whose
complete compact JSON exceeds `maxBytes` produces `{"error":"OUTPUT_TOO_LARGE"}`.

## Interfaces

- `load_tools(manifest_json, environment=None)` returns a list of loaded cores
  in declaration order. It accepts single tools and 1.0 bundles. A duplicate
  name, invalid tool or missing required credential rejects the whole document.
- `load_manifest(manifest_json, environment=None)` returns one core for a
  single-tool document. Use `load_tools` even for a bundle with just one entry.
- Both loaders raise `ManifestError` with `INVALID_MANIFEST` for invalid
  configuration. Credentials come only from the explicit dictionary supplied at
  load time. No ambient environment variables are read.
- `core.describe_tool()` returns a fresh name, description and input schema.
- `core.validate_input(input_json)` returns parsed arguments or `None` on
  invalid input. An empty dictionary can be valid.
- `core.build_request(input_json)` returns a private GET definition or
  `{"error":"INVALID_INPUT"}`. A definition can include a bearer credential.
  Keep it out of logs and model-visible results.
- `core.execute(input_json, response_json)` validates arguments and projects
  the supplied response. Inspect `result["isError"]` before consuming its text.
- `core.execute_http(input_json, transport)` is a synchronous simulation
  boundary. The callback receives a request and `redirect="error"`. Its return
  value provides `status`, optional `redirected` and `read_body()` returning
  bytes. A rejected status or redirect prevents acquisition of the body.
  `decode_response(body_bytes)` removes one leading BOM and decodes UTF-8
  with replacement.

Version 1.0 limits JSON nesting to 128 objects or arrays in a manifest,
argument document or response. Count the root container as one. All branches
count, including data outside the view. Exceeding the limit yields
`INVALID_MANIFEST`, `INVALID_INPUT` or `INVALID_RESPONSE` at the respective
boundary. Version 0.1 calls retain the prior argument and response behavior.

The Python core does not enforce admission, elapsed time, transport body size
or isolation. Use the Node server for the operational limits in [§5](../../SPEC.md#5-reference-server-and-interoperability).

## Shared checks

```sh
python3 implementations/python/run_conformance.py
```

Tested with Python 3.9.6. The runner reads the [31 original cases](../../conformance/README.md)
and the [83 cases for 1.0](../../conformance/V1.md), reports each case ID and
exits nonzero on any mismatch. All requests and responses are local fixtures.
The runner never regenerates expected values.

[PORTABILITY.md](PORTABILITY.md) records the original 0.1 experiment, including
its source restrictions and author-exposure caveat. The 1.0 work used the
shared contract and both codebases. Passing the corpus shows agreement on these
cases and does not establish independent authorship or process conformance.

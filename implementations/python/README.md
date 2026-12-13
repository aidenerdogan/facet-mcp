# FacetMCP for Python

Run a JSON disclosure policy as a FastMCP stdio server, register it on an
existing server, or project supplied responses without network access. The
Python package version is 1.2.0. It reads [1.0](../../SPEC.md) and
[0.1](../../SPEC-v0.1.md) manifests.

## Install the wheel and serve

Use Python 3.11 or later. Download the wheel from the
[1.2.0 release](https://github.com/aidenerdogan/facet-mcp/releases/tag/v1.2.0),
verify its checksum against the release and save it in the current directory.
The commands below use the local wheel and fetch its dependencies. Use your
own policy or save the [sample GitHub bundle](../../examples/github.json)
as `github.json`.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install ./facetmcp-1.2.0-py3-none-any.whl
.venv/bin/facet-mcp-python serve github.json
```

The process waits for MCP messages on stdin. For a desktop host, configure
the absolute executable and manifest paths. On Windows the executables live
in `.venv\Scripts`.

```json
{
  "mcpServers": {
    "github-policy": {
      "command": "/absolute/path/.venv/bin/facet-mcp-python",
      "args": ["serve", "/absolute/path/github.json"]
    }
  }
}
```

A server startup failure exits 1 and writes only `STARTUP_ERROR` to stderr.
The CLI resolves named bearer credentials from its environment at startup.
The sample needs no credentials. Calling a sample tool makes a real HTTPS
request. Use the offline example below to try the same policy with a fixture.

## Add tools to an existing FastMCP host

Register the tools before serving requests. Load the whole policy as JSON text
to retain duplicate-member detection. Pass only the credentials the policy
uses in the explicit dictionary.

```python
import asyncio
from pathlib import Path
from fastmcp import FastMCP
from facetmcp.server import register_tools

host = FastMCP("my-host")

async def main():
    policy = Path("github.json").read_text(encoding="utf-8")
    await register_tools(host, policy, environment={})
    await host.run_async(transport="stdio", show_banner=False)

asyncio.run(main())
```

`register_tools` validates the policy and checks for collisions with visible
tools before registering any entry. Configure the host to reject duplicate
names if you add further tools or providers. For a standalone tools-only
server, `create_server(policy, environment={})` returns a configured FastMCP
instance. Both functions live in `facetmcp.server`. Only the CLI reads
credentials from the process environment.

### Runtime behavior

- The server shares four active calls and 60 admissions per rolling minute
  across all FacetMCP registrations on one host. Admission precedes argument
  validation. A `BUSY` rejection leaves both counters unchanged.
- The native transport sends one HTTPS GET with a fixed `FacetMCP-Python`
  user agent. It uses certificate verification, a private connection pool
  per request and no environment proxy, redirects or retries. A ten-second
  deadline covers connection, response headers and body.
- The transport requests identity or gzip encoding. It limits both the
  decompressed body and the UTF-8 encoding of the decoded text to 2,097,152
  bytes. Unknown encodings, malformed or concatenated gzip streams, HTTP
  errors, redirects, timeouts and excess bytes yield `UPSTREAM_ERROR`.
- The independent `maxBytes` budget applies to the entire projected JSON text.
  Tool calls return one text block and no structured copy. The SDK supplies
  the negotiated protocol envelope and static server identity.
- The standalone CLI uses FastMCP negotiation for both manifest versions.
  Tests exercise MCP 2025-11-25 and 2026-07-28 with a 1.0 policy. The Node
  CLI's `--modern-only` switch is specific to Node. The Python CLI exposes
  only `serve`. Legacy sessions must send `initialize` followed by
  `notifications/initialized` before listing or calling tools. A call can
  omit `arguments` or supply an object. Explicit `null` is a protocol error.
  The SDK parses wire arguments before core validation, so
  duplicate wire keys can collapse upstream of the policy.
- The standalone process suppresses framework diagnostics and registers
  tool handlers only. This uses the pinned FastMCP 4.2.9 handler setup
  hook and MCP 2.3.0 per-connection state. Recheck wire tests before
  updating the SDK. An existing host owns its handshake policy and
  authentication, logs, tracing, middleware, discovery and other
  tools. Ensure those layers cannot log private requests or add copies
  of outputs. Approved strings can still contain sensitive text.

## Project supplied JSON offline

From the repository root with the wheel installed, run the following Python
code. No API call is made.

```python
from pathlib import Path
from facetmcp import load_tools

policy = Path("examples/github.json").read_text(encoding="utf-8")
response = Path("examples/pulls.json").read_text(encoding="utf-8")
tools = {tool.describe_tool()["name"]: tool for tool in load_tools(policy)}
result = tools["open_pulls"].execute('{"count":2}', response)
print(result["content"][0]["text"])
```

```json
[{"author":"ada","number":11,"title":"Fix link"},{"author":"lin","number":12,"title":"Update guide"}]
```

A wrong type, missing selection or excess row anywhere rejects the entire
view with `VIEW_MISMATCH`. A valid but oversized view yields
`OUTPUT_TOO_LARGE`. Check `result["isError"]` before using the text.

- `load_tools(manifest_json, environment=None)` returns loaded cores in
  declaration order. It accepts single tools and 1.0 bundles. A duplicate
  name, invalid entry or unavailable required credential rejects the whole
  document with `ManifestError` and the message `INVALID_MANIFEST`.
- `load_manifest(manifest_json, environment=None)` returns one core for a
  single-tool document. Use `load_tools` even for a one-entry bundle.
- `core.describe_tool()` returns a fresh descriptor. `core.validate_input(input_json)`
  returns parsed arguments or `None` for invalid input.
- `core.build_request(input_json)` returns a private request definition
  or `{"error":"INVALID_INPUT"}`. Keep request definitions out of logs
  and model-visible output. They can contain bearer credentials.
- `core.execute(input_json, response_json)` validates and projects supplied
  text. Version 1.0 limits JSON to 128 nested containers, including the
  root and unselected branches. The 0.1 argument and response rules
  remain unchanged.
- `core.execute_http(input_json, transport)` is the original synchronous
  simulation interface. Its supplied callback receives a private request
  and `redirect="error"` and provides status, optional redirect flag and
  `read_body()` returning bytes. The caller controls resource limits for
  this simulation. The server uses its own bounded asynchronous transport.

## Build and verify

The [31 original cases](../../conformance/README.md) and
[83 additional cases](../../conformance/V1.md) run from source with only the
standard library. This works independently of the wheel and FastMCP, including
on Python 3.9.6.

```sh
python3 implementations/python/run_conformance.py
```

Build the wheel from this repository with Python 3.11 or later. Run the SDK
tests in isolated mode to verify imports come from the installed wheel.

```sh
cd implementations/python
python3 -m venv .venv
.venv/bin/python -m pip install build
.venv/bin/python -m build --wheel
.venv/bin/python -m pip install ./dist/facetmcp-1.2.0-py3-none-any.whl
.venv/bin/python -I -B -m unittest discover -s tests -v
```

The build backend and direct runtime dependencies are pinned in
`pyproject.toml`. To reproduce the tested CPython 3.14 macOS arm64 environment,
add `-c constraints-macos-py314.txt` to the wheel install command. The
integration suite uses real FastMCP clients, a child process and controlled
HTTP responses. It needs no credentials or live APIs.

[PORTABILITY.md](PORTABILITY.md) records the original 0.1 experiment and its
source restrictions. Subsequent work used the shared contract and both
codebases. The tests establish agreement on the covered cases.

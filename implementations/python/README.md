# FacetSieve for Python

<!-- mcp-name: io.github.aidenerdogan/facetsieve -->

[Documentation](https://aidenerdogan.github.io/facetsieve/) · [MCP client setup](https://aidenerdogan.github.io/facetsieve/clients.html)

Run a JSON disclosure policy as a FastMCP stdio server, register it on an
existing server, or project supplied responses without network access. The
Python package version is 1.4.2. It reads 1.1, [1.0](https://github.com/aidenerdogan/facetsieve/blob/v1.4.2/SPEC.md) and
[0.1](https://github.com/aidenerdogan/facetsieve/blob/v1.4.2/SPEC-v0.1.md) manifests.

## Install and serve

The registry launch command is `uvx facetsieve@1.4.2 serve /absolute/path/github.json`. The wheel provides both `facetsieve` and `facetsieve-python`. Use the latter in a Python environment when Node is also installed, as both distributions provide a command called `facetsieve`.

Use Python 3.11 or later. Install `facetsieve` from PyPI. The import is `facetsieve` and the command is `facetsieve-python`. You can also install the verified wheel from the [1.4.2 release](https://github.com/aidenerdogan/facetsieve/releases/tag/v1.4.2). Save the [example policy](https://raw.githubusercontent.com/aidenerdogan/facetsieve/v1.4.2/examples/github.json) as `github.json`.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install facetsieve==1.4.2
.venv/bin/facetsieve-python serve github.json
```

The process waits for MCP messages on stdin. For a desktop host, configure
the absolute executable and manifest paths. On Windows the executables live
in `.venv\Scripts`.

```json
{
  "mcpServers": {
    "github-policy": {
      "command": "/absolute/path/.venv/bin/facetsieve-python",
      "args": ["serve", "/absolute/path/github.json"]
    }
  }
}
```

A server startup failure exits 1 and writes only `STARTUP_ERROR` to stderr.
The CLI resolves named bearer or API key credentials from its environment at startup.
The sample needs no credentials. Calling a sample tool makes a real HTTPS
request. Use the offline example below to try the same policy with a fixture.

## Pin an approved policy at startup

Run `facetsieve-python digest github.json` on a reviewed file. Store the lowercase SHA-256 output separately from the deployed manifest. Supply that approved value with `facetsieve-python serve github.json --policy-sha256 "$APPROVED_SHA256"`. Startup fails on any byte change, including whitespace. The digest command hashes bytes without loading credentials or validating a policy. Review the contents before trusting a digest. The Node CLI accepts the same value for the same file.

## Add tools to an existing FastMCP host

Register the tools before serving requests. Load the whole policy as JSON text
to retain duplicate-member detection. Pass only the credentials the policy
uses in the explicit dictionary.

```python
import asyncio
from pathlib import Path
from fastmcp import FastMCP
from facetsieve.server import register_tools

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
instance. Both functions live in `facetsieve.server`. Only the CLI reads
credentials from the process environment.

Pass an optional synchronous `on_metric` callback to either registration
function. For example, `create_server(policy, on_metric=observe)` calls
`observe(metric)` once per completed invocation. The dictionary contains
`outcome` (`success`, `error` or `busy`), `durationMs` and `outputBytes`.
The byte count includes any structured copy or fixed error text and excludes
protocol framing. No arguments, tool names, credentials or values are
provided. Keep the callback fast. Exceptions are ignored. Avoid writing to
stdout when serving stdio.

### Runtime behavior

- The server shares four active calls and 60 admissions per rolling minute
  across all FacetSieve registrations on one host. Admission precedes argument
  validation. A `BUSY` rejection leaves both counters unchanged.
- The native transport sends HTTPS GET requests with a fixed `FacetSieve-Python`
  user agent. It uses certificate verification, a private connection pool
  per request and no environment proxy, redirects or retries. A ten-second
  deadline covers connection, response headers and body across all pages.
- The transport requests identity or gzip encoding. It limits both the
  decompressed body and the UTF-8 encoding of the decoded text. Each page
  consumes the larger of these counts from a shared 2,097,152-byte budget. Unknown encodings, malformed or concatenated gzip streams, HTTP
  errors, redirects, timeouts and excess bytes yield `UPSTREAM_ERROR`.
- The independent `maxBytes` budget applies to the entire projected JSON text.
  Tool calls return one text block. A 1.1 policy may also request a structured
  copy, charged to the same budget. The SDK supplies
  the negotiated protocol envelope and static server identity.
- The standalone CLI uses FastMCP negotiation for all supported manifest versions.
  Tests exercise MCP 2025-11-25 and 2026-07-28 with 1.0 and 1.1 policies. The Node
  CLI's `--modern-only` switch is specific to Node. The Python CLI supports `serve` and `digest`. Legacy sessions must send `initialize` followed by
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
from facetsieve import load_tools

policy = Path("examples/github.json").read_text(encoding="utf-8")
response = Path("examples/pulls.json").read_text(encoding="utf-8")
tools = {tool.describe_tool()["name"]: tool for tool in load_tools(policy)}
result = tools["open_pulls"].execute('{"count":2}', response)
print(result["content"][0]["text"])
```

```json
[{"author":"ada","number":11,"title":"Fix link"},{"author":"lin","number":12,"title":"Update guide"}]
```

A wrong type, missing required selection or excess row anywhere rejects the entire
view with `VIEW_MISMATCH`. A valid but oversized view yields
`OUTPUT_TOO_LARGE`. Check `result["isError"]` before using the text.

- `load_tools(manifest_json, environment=None)` returns loaded cores in
  declaration order. It accepts single tools and 1.x bundles. A duplicate
  name, invalid entry or unavailable required credential rejects the whole
  document with `ManifestError` and the message `INVALID_MANIFEST`.
- `load_manifest(manifest_json, environment=None)` returns one core for a
  single-tool document. Use `load_tools` even for a one-entry bundle.
- `core.describe_tool()` returns a fresh descriptor. `core.validate_input(input_json)`
  returns parsed arguments or `None` for invalid input.
- `core.build_request(input_json)` returns a private request definition
  or `{"error":"INVALID_INPUT"}`. Keep request definitions out of logs
  and model-visible output. They can contain bearer tokens or API keys.
- `core.execute(input_json, response_json)` validates and projects supplied
  text. Versions 1.0 and 1.1 limit JSON to 128 nested containers, including the
  root and unselected branches. The 0.1 argument and response rules
  remain unchanged.
- `core.execute_http(input_json, transport)` is the original synchronous
  simulation interface. Its supplied callback receives a private request
  and `redirect="error"` and provides status, optional redirect flag and
  `read_body()` returning bytes. The caller controls resource limits for
  this simulation. The server uses its own bounded asynchronous transport.

## Exact prices and complete pages

The [orders policy](https://github.com/aidenerdogan/facetsieve/blob/v1.4.2/examples/advanced/orders.json) uses 1.1. It permits
nested shop and line records, one optional note and an exact decimal price.
The following offline example reads both supplied pages from a checkout.

```python
from pathlib import Path
from facetsieve import load_manifest

folder = Path("examples/advanced")
core = load_manifest((folder / "orders.json").read_text(encoding="utf-8"))
pages = [(folder / f"page-{n}.json").read_text(encoding="utf-8") for n in [1, 2]]
result = core.execute_pages('{"region":"eu"}', pages)
assert not result["isError"]
print([order["lines"][0]["price"] for order in result["structuredContent"]["items"]])
```

```text
['19.9900', '0.123456789012345678901']
```

- Supply raw response text so decimal selections can preserve original
  digits, exponent and trailing zeros. Decimal rules return strings. They
  accept finite JSON numbers or strings matching JSON number syntax up to
  128 ASCII characters.
- A missing optional member is omitted. A present wrong type fails.
  A field's `maxBytes` includes its serialized value, with string quotes
  and escapes. A list or object budget includes all selected children.
- `structured: true` returns the approved object or an `items` object for
  list results. The sum of compact text and compact structured bytes must
  fit `view.maxBytes`. Errors have no structured copy.
- `execute_pages` takes the complete ordered list of raw response strings.
  The required continuation flag must be a boolean. Truncated sequences,
  extra pages and excess rows are rejected as a whole. For live calls
  the runtime appends the configured page number starting at 1 and stops
  on false. A true flag at the page limit rejects the call. Every page
  uses the policy's fixed origin. No server-supplied URL is followed.
- Set `request.apiKeyEnv` to an environment variable name to send its value
  in the fixed `X-API-Key` header. A policy may select either a bearer token
  or an API key per tool. Keep credentials out of the policy and fixtures.

## Build and verify

The [31 original cases](https://github.com/aidenerdogan/facetsieve/blob/v1.4.2/conformance/README.md) and
[83 additional cases](https://github.com/aidenerdogan/facetsieve/blob/v1.4.2/conformance/V1.md) run from source with only the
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
.venv/bin/python -m pip install ./dist/facetsieve-1.4.2-py3-none-any.whl
.venv/bin/python -I -B -m unittest discover -s tests -v
```

The build backend is pinned in `pyproject.toml`. Direct runtime dependencies
declare a compatible range. To reproduce the tested CPython 3.14 macOS arm64 environment,
add `-c constraints-macos-py314.txt` to the wheel install command. The
integration suite uses real FastMCP clients, a child process and controlled
HTTP responses. It needs no credentials or live APIs.

[PORTABILITY.md](https://github.com/aidenerdogan/facetsieve/blob/v1.4.2/implementations/python/PORTABILITY.md) records the original 0.1 experiment and its
source restrictions. Subsequent work used the shared contract and both
codebases. The tests establish agreement on the covered cases.

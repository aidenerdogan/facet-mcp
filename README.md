# FacetMCP

Give an agent the status of a GitHub issue without giving it the issue body, email addresses or every field the API adds next year.

FacetMCP turns a local JSON manifest into read-only MCP tools over stdio. You choose the HTTPS endpoints, the arguments callers can supply, the fields that can leave the adapter, and the maximum result size. An invalid or oversized view fails as a whole.

## Preview a local fixture

Use Node.js 24 or 26 with npm. Start in a new directory and install the [v1.0.0 GitHub release](https://github.com/aidenerdogan/facet-mcp/releases/tag/v1.0.0). This is a prebuilt npm archive hosted on GitHub. No registry package or Python install is required.

```sh
npm install https://github.com/aidenerdogan/facet-mcp/releases/download/v1.0.0/aidenerdogan-facet-mcp-1.0.0.tgz
npx --no-install facet-mcp init github.json
npx --no-install facet-mcp validate github.json
npx --no-install facet-mcp preview github.json open_pulls '{"count":2}' node_modules/@aidenerdogan/facet-mcp/examples/pulls.json
```

Installation requires network access. The preview reads only local files. The original records include email and body fields. The entire output is

```json
[{"author":"ada","number":11,"title":"Fix link"},{"author":"lin","number":12,"title":"Update guide"}]
```

The [generated policy](examples/github.json) also exposes a single-issue lookup. Here is the list view from that policy.

```json
{
  "list": { "pointer": "", "maxItems": 10 },
  "fields": {
    "number": { "pointer": "/number", "type": "integer" },
    "title": { "pointer": "/title", "type": "string" },
    "author": "/user/login"
  },
  "maxBytes": 4096
}
```

Pointers are relative to each record. A missing author, an eleventh row or an oversized result rejects the entire call. The server never silently shortens a list. See also [PyPI version lookup](examples/pypi.json) and [GitLab project summary](examples/gitlab.json).

## Connect a desktop client

For a stdio host such as Claude Desktop, add this entry to the host's MCP server configuration, preserving existing entries. Replace the paths with absolute paths in your installation. Use an absolute Node binary if the desktop app has a different PATH.

```json
{
  "mcpServers": {
    "facet-github": {
      "command": "node",
      "args": [
        "/absolute/path/node_modules/@aidenerdogan/facet-mcp/dist/main.js",
        "serve",
        "/absolute/path/github.json"
      ]
    }
  }
}
```

Restart the host and ask it to list three open pull requests in github/docs. This makes a real public GitHub request. The demo requires no token. SDK clients using MCP 2026-07-28 and 2025-11-25 are tested. Use `serve github.json --modern-only` to disable legacy negotiation.

## Operating limits

- Each manifest contains one tool or up to 64 named tools. Each accepted invocation makes one HTTPS GET. Arguments can fill complete path segments and declared query values. No redirects or arbitrary headers.
- Provide credentials with `request.bearerTokenEnv` naming a server environment variable. Validation checks that the credential is present. Use a narrowly scoped token and restrict who can call the server.
- Select strings, booleans, safe integers and null. Typed rules detect unexpected changes. One bounded array of records is supported. No arbitrary expressions, fractional output numbers, writes or automatic pagination.
- The server allows four in-flight calls and 60 admitted calls per rolling minute. HTTP has a ten-second deadline and a 2 MiB body cap. The separate `maxBytes` limit counts compact UTF-8 result text, excluding protocol framing.
- Selected values remain untrusted. A title can contain instructions or secrets. The adapter cannot decide whether text is safe, authorize individual users or control what other tools disclose.

`init` never overwrites a file. `validate` and `preview` run without network requests. A setup failure exits 1 with `STARTUP_ERROR`. A failed preview exits 2 with a [fixed error](SPEC.md#4-execution-and-failures). Use fixture files and avoid secrets in shell arguments.

## From source

```sh
npm ci
npm run typecheck
npm test
python3 implementations/python/run_conformance.py
node dist/main.js preview examples/github.json open_pulls '{"count":2}' examples/pulls.json
```

The Node package exports `loadManifest`, `loadTools` and `executeHTTP`. For offline projection, call `core.execute(inputJSON, responseJSON)`. The [Python implementation](https://github.com/aidenerdogan/facet-mcp/blob/v1.0.0/implementations/python/README.md) covers the portable core. The Node executable provides HTTP and MCP.

[Specification](SPEC.md) · [Migration and changes](CHANGELOG.md) · [Benchmark and evidence](https://github.com/aidenerdogan/facet-mcp/blob/v1.0.0/EVALUATION.md) · [Roadmap](https://github.com/aidenerdogan/facet-mcp/blob/v1.0.0/ROADMAP.md) · [Apache 2.0](LICENSE)

# <img src="https://raw.githubusercontent.com/aidenerdogan/facetsieve/v1.5.0/docs/facetsieve.svg" alt="" width="44" height="44" align="absmiddle"> FacetSieve

[Documentation](https://aidenerdogan.github.io/facetsieve/) · [npm](https://www.npmjs.com/package/@aidenerdogan/facetsieve) · [PyPI](https://pypi.org/project/facetsieve/) · [Builds](https://github.com/aidenerdogan/facetsieve/actions/workflows/ci.yml) · [Signed releases](https://github.com/aidenerdogan/facetsieve/releases) · [Migration from earlier archives](CHANGELOG.md#141)

Give an agent the status of a GitHub issue without giving it the issue body, email addresses or every field the API adds next year.

FacetSieve turns a local JSON manifest into read-only REST tools for MCP clients. Run it over stdio in Node or Python, or embed it in a Node HTTP application. You choose the HTTPS endpoints, the arguments callers can supply, the fields that can leave the adapter, and the maximum result size. An invalid or oversized view fails as a whole.

## Preview a local fixture

Use Node.js 24 or 26 with npm. Start in a new directory. The scoped npm package is `@aidenerdogan/facetsieve`. The Python distribution is `facetsieve` and the [Python setup guide](https://github.com/aidenerdogan/facetsieve/blob/v1.5.0/implementations/python/README.md) covers FastMCP. Both archives are also available from the [v1.5.0 GitHub release](https://github.com/aidenerdogan/facetsieve/releases/tag/v1.5.0).

```sh
npm install @aidenerdogan/facetsieve@1.5.0
npx --no-install facetsieve init github.json
npx --no-install facetsieve validate github.json
npx --no-install facetsieve preview github.json open_pulls '{"count":2}' node_modules/@aidenerdogan/facetsieve/examples/pulls.json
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
    "title": { "pointer": "/title", "type": "string", "maxLength": 256 },
    "author": { "pointer": "/user/login", "type": "string", "maxLength": 128 }
  },
  "maxBytes": 4096
}
```

Pointers are relative to each record. A missing author, an eleventh row or an oversized result rejects the entire call. The server never silently shortens a list. See also [PyPI version lookup](examples/pypi.json) and [GitLab project summary](examples/gitlab.json).

In the [v1.5.0 public API benchmark](docs/benchmarks.md#public-api-results), 53 of 54 requests succeeded. Across those responses, the **median reduction in result tokens was 94.2%** compared with compact source JSON. Handwritten selectors returning the same fields produced identical text. The study measured tool results only, so it cannot predict total model costs.

## Choose a workflow

| Goal | Start here |
| --- | --- |
| Project nested records and exact prices across pages | [Try the two-page order example](docs/profile-1.1.md) |
| Verify a release or enforce a reviewed manifest | [Signed provenance and policy digests](docs/deployment.md) |
| Track outcome counts and latency | [Metrics and Prometheus output](docs/metrics.md) |
| Explore a working integration | [20 public GET tools with offline fixtures](docs/catalog.md) |
| Write or review a policy | [Interactive setup, policy directories and CI diffs](docs/review.md) · [Editor schema](schema/manifest.schema.json) |
| Start from OpenAPI 3.0 or 3.1 | [Choose one GET and its allowed response fields](docs/import.md) |
| Limit results from an existing trusted MCP process | [Node stdio proxy](docs/proxy.md) |
| Use Python 3.11+ or an existing FastMCP application | [Install the wheel or register tools](https://github.com/aidenerdogan/facetsieve/blob/v1.5.0/implementations/python/README.md) |
| Run a service | [Streamable HTTP integration](docs/http.md) · [Docker, limits and metrics](docs/operations.md) |

Node and Python accept the same 0.1, 1.0 and 1.1 REST manifests. Choose `"1.1"` for the new projection and pagination rules. Existing policies require no changes. The separate proxy format allowlists tools from a trusted local process. Review the command and its permissions before running it.

## Check what a change would expose

After the preview, run these commands to inspect the policy and compare your edits with the shipped example. They work without calling GitHub.

```sh
npx --no-install facetsieve inspect github.json
npx --no-install facetsieve doctor github.json
npx --no-install facetsieve diff node_modules/@aidenerdogan/facetsieve/examples/github.json github.json --fail-on-risk
```

The last command exits 3 for changes that need review, including newly selected fields, a new endpoint or a larger byte budget. Removing a field can also require review because a previously invalid record may now pass. Use `validate file.json --offline` to check a policy in CI without production credentials.

For deployments, store the result of `facetsieve digest github.json` from an approved checkout and pass that value to `serve` with `--policy-sha256`. The CLI checks the same bytes it loads. See [deployment verification](docs/deployment.md).

## Connect a desktop client

For registry clients, look for `io.github.aidenerdogan/facetsieve` and supply the absolute path to a reviewed local REST manifest. See [client setup](https://aidenerdogan.github.io/facetsieve/clients.html) for both runtimes and VS Code. If you install both runtimes, use the local Node binary via `npx --no-install` and the Python binary via `facetsieve-python` to avoid PATH ambiguity.

For a stdio host such as Claude Desktop, add this entry to the host's MCP server configuration, preserving existing entries. Replace the paths with absolute paths in your installation. Use an absolute Node binary if the desktop app has a different PATH.

```json
{
  "mcpServers": {
    "facetsieve-github": {
      "command": "node",
      "args": [
        "/absolute/path/node_modules/@aidenerdogan/facetsieve/dist/main.js",
        "serve",
        "/absolute/path/github.json"
      ]
    }
  }
}
```

Restart the host and ask it to list three open pull requests in github/docs. This makes a real public GitHub request. The demo requires no token. SDK clients using MCP 2026-07-28 and 2025-11-25 are tested. Use `serve github.json --modern-only` to disable legacy negotiation.

## Operating limits

- Each manifest contains one tool or up to 64 named tools. A valid call makes one HTTPS GET by default. Profile 1.1 permits up to ten sequential pages under one deadline. Arguments can fill complete path segments and declared query values. No redirects or arbitrary headers.
- Provide credentials with `request.bearerTokenEnv` or, in 1.1, `request.apiKeyEnv` naming a server environment variable. Validation checks that the credential is present. Use a narrowly scoped token and restrict who can call the server.
- Select strings, booleans, safe integers and null. Typed rules detect unexpected changes. Profile 1.1 adds nested objects, bounded lists, exact decimals as strings, optional fields and per-field limits. Writes and arbitrary expressions remain unsupported.
- By default, the server allows four in-flight calls and 60 admitted calls per rolling minute. HTTP has a ten-second deadline and a 2 MiB body cap. The separate `maxBytes` limit counts the compact UTF-8 text plus any opt-in structured copy, excluding protocol framing.
- [Selected values remain untrusted](docs/review.md#untrusted-selected-text). A title can contain instructions or secrets. The adapter cannot decide whether text is safe, authorize individual users or control what other tools disclose.

`init` never overwrites a file. `validate` and `preview` run without network requests. A setup failure exits 1 with `STARTUP_ERROR`. Add `--explain` as the last argument to also print the location and rule that failed (never a value), for example `reason: tools[0].view.fields.title: type must be string, integer or boolean`. A failed preview exits 2 with a [fixed error](SPEC.md#4-execution-and-failures). Use fixture files and avoid secrets in shell arguments.

## From source

```sh
npm ci
npm run typecheck
npm test
python3 implementations/python/run_conformance.py
npm run test:differential
npm run benchmark:offline
node dist/main.js preview examples/github.json open_pulls '{"count":2}' examples/pulls.json
```

The Node package exports `loadManifest`, `loadTools` and `executeHTTP`. For offline projection, call `core.execute(inputJSON, responseJSON)`. Use the `/review`, `/openapi`, `/proxy` and `/server` subpaths for the corresponding integrations. The [Python wheel](https://github.com/aidenerdogan/facetsieve/releases/download/v1.5.0/facetsieve-1.5.0-py3-none-any.whl) includes the portable core, HTTP runtime and FastMCP server.

[Specification](SPEC.md) · [Migration and changes](CHANGELOG.md) · [Benchmarks](docs/benchmarks.md) · [Evaluation](https://github.com/aidenerdogan/facetsieve/blob/main/EVALUATION.md) · [Roadmap](https://github.com/aidenerdogan/facetsieve/blob/v1.5.0/ROADMAP.md) · [Apache 2.0](LICENSE)

# Import one GET from OpenAPI

Start with a local OpenAPI 3.0 or 3.1 JSON file. Choose the exact GET operation and every field the tool may return. The importer derives the argument bounds and response types, then validates the generated FacetSieve 1.0 manifest. It reads no credentials, fetches no references and sends no requests.

## Try a complete example

From a directory with the package installed, run these commands. The example uses a reserved demonstration host and a local response fixture.

```sh
examples=node_modules/@aidenerdogan/facetsieve/examples/openapi
npx --no-install facetsieve import-openapi "$examples/spec.json" "$examples/selection.json" issues.facet.json
npx --no-install facetsieve validate issues.facet.json
npx --no-install facetsieve preview issues.facet.json issues '{"owner":"docs","limit":2}' "$examples/response.json"
```

The [response](../examples/openapi/response.json) contains issue bodies. The preview emits only the selected fields.

```json
[{"id":7,"state":"open","title":"Fix search"},{"id":8,"state":"closed","title":null}]
```

The importer creates a new file and leaves existing files untouched. An invalid selection, unsupported operation or file error exits with status 1 and prints only `STARTUP_ERROR` to stderr.

## Make a selection

The [sample selection](../examples/openapi/selection.json) targets one path in the [example specification](../examples/openapi/spec.json).

```json
{
  "path": "/projects/{owner}/issues",
  "method": "GET",
  "name": "issues",
  "description": "List a project's issue IDs, titles and states.",
  "fields": { "id": "/id", "state": "/state", "title": "/title" },
  "list": { "pointer": "/items", "maxItems": 10 },
  "maxBytes": 512
}
```

- Copy the exact key from `paths` and specify `GET`. Write the tool name and description yourself. Both will appear in tool discovery.
- Map each approved output name to a JSON Pointer. Escape a slash inside a member name as `~1` and a tilde as `~0`. Every selected property must exist in the source schema. At runtime, a missing value fails the whole call, even if the schema marked the property optional.
- Omit `list` for a single object. For an array, supply the pointer to it, or `""` for a root array. Field pointers then start at each item. Choose a limit from 1 to 1,000 that fits any declared source `maxItems`.
- Set `maxBytes` to at least 256. It covers the whole compact JSON result in UTF-8. The example deliberately sets a tight budget. Ten short issues can fit while ten long ones can fail. The tool never truncates values or rows.

Inspect the generated URL, parameters, descriptions, enums and approved pointers before serving a real API. An operator who imports a document controls which upstream host receives arguments. Treat source files as trusted configuration and never put secrets in them. Reimport into a new file after a schema change and review the difference before deployment.

## Supported subset

| Area | Requirements |
| --- | --- |
| Document | Strict JSON with `openapi` set to `3.0.x` or `3.1.x`, an `info` title and version, and one literal top-level HTTPS server. No server variables, overrides, custom schema dialect, active security requirement or GET request body. Members starting with `x-` are ignored wherever the OpenAPI specification allows extensions. Convert YAML to strict JSON first. |
| Parameters | Path-level and operation-level path and query parameters with distinct ASCII identifier names. Path parameters must be required and fill whole segments. Query parameters can be optional. Use simple path and form query serialization. No extra headers, cookies, defaults or reserved-character passthrough. |
| Argument schemas | Strings require explicit `minLength` and `maxLength`. Integers require `minimum` and `maximum`. Bounds must be safe integers. Input formats, patterns, enums and composite schemas are unsupported. |
| Success response | The only declared success must be `200`, with a description and one `application/json` schema. A `default` or other error response may be declared and is ignored. The generated runtime still applies the [normal HTTP rules](../SPEC.md#4-execution-and-failures) to all 2xx responses. |
| Selected data | Walk declared object properties to strings, integers or booleans. String `enum` and `maxLength` are preserved. Use `nullable: true` in 3.0 or a type pair such as `["string","null"]` in 3.1. When an enum is present, it must include null to allow null. Write-only properties, additional type alternatives and unsupported scalar constraints fail import. |
| References | Use a standalone `$ref` to a named entry under `#/components/schemas/`, `#/components/parameters/` or `#/components/responses/` in the matching position. No sibling overrides, alias cycles or external resolution. |

The importer checks the chosen operation and the schema paths it needs. It skips other operations and unselected properties. Validate the complete source document separately if needed. Both input files reject duplicate members and nesting beyond 128 JSON containers.

## Node API

```js
import { readFileSync } from 'node:fs';
import { importOpenAPI } from '@aidenerdogan/facetsieve/openapi';
import { loadManifest } from '@aidenerdogan/facetsieve';

const text = importOpenAPI(
  readFileSync('spec.json', 'utf8'),
  readFileSync('selection.json', 'utf8')
);
const tool = loadManifest(text);
```

The function returns formatted JSON text for a single tool or throws `Error("INVALID_OPENAPI")`. Its arguments are JSON text. Paths and URLs are never resolved by the function.

## Editor support

Associate the [draft-07 schema](../schema/manifest.schema.json) with single-tool and bundled v1 HTTP manifests in your editor settings. For example, in a VS Code workspace with the package installed, add this association to `.vscode/settings.json`.

```json
{
  "json.schemas": [
    {
      "fileMatch": ["*.facet.json"],
      "url": "./node_modules/@aidenerdogan/facetsieve/schema/manifest.schema.json"
    }
  ]
}
```

Use external file association because the manifest grammar rejects an extra `$schema` key. Editor validation checks structure, names, types and individual limits. Run `facetsieve validate <policy>` to check duplicate keys, unique tool names, cross-field bounds, argument bindings and credentials.

# Project results from an existing MCP server

Run FacetSieve between a host and **one trusted local stdio server**. The host sees
only the tools, descriptions and argument schemas in your proxy policy. Each
successful call returns one compact JSON view. The upstream tool must return a
single text block containing JSON.

## Try a narrower view

The [GitHub example](../examples/github.json) serves two tools. Save this as
`issue-policy.json` to expose only `issue_summary` and return only its state
and title. The field pointers refer to the upstream **tool result**, which may
already differ from the original API response.

```json
{
  "proxyVersion": "1.0",
  "tools": [
    {
      "name": "issue_summary",
      "description": "Get the state and title of one issue in github/docs.",
      "inputSchema": {
        "type": "object",
        "properties": {
          "number": { "type": "integer", "minimum": 1, "maximum": 2147483647 }
        },
        "required": ["number"],
        "additionalProperties": false
      },
      "view": {
        "fields": {
          "state": { "pointer": "/state", "type": "string", "enum": ["open", "closed"] },
          "title": { "pointer": "/title", "type": "string" }
        },
        "maxBytes": 512
      }
    }
  ]
}
```

Check the policy offline. Neither command launches the upstream server.

```sh
facetsieve validate issue-policy.json --offline
facetsieve inspect issue-policy.json
```

From the checkout, configure your host to launch this command. Use absolute
paths in desktop configurations. The example uses another copy of the CLI as
the child, so an actual tool call makes a public GitHub request.

```sh
node dist/main.js proxy issue-policy.json -- node dist/main.js serve examples/github.json
```

For your own server, replace everything after `--` with its executable and
arguments. Supply the executable separately from each argument. The proxy
passes a fixed argument vector to the SDK. Policy files cannot specify
commands, environment variables, alternate tool names or URL routes.

The child receives none of the proxy's environment beyond what it needs to find
executables. When the upstream server needs a credential, name each variable on
the launcher command, before `--`. The proxy copies only those variables, fails
startup with `STARTUP_ERROR` if one is unset, empty or repeated, and accepts at
most 16. The values never appear in the policy, so they are not part of any digest
or diff. Review the launcher as you review the executable.

```sh
facetsieve proxy issue-policy.json --pass-env GITHUB_TOKEN -- node upstream.js
```

If the server returns `{"title":"Example","author":"Ada","state":"open"}`,
the host receives `{"state":"open","title":"Example"}`. A missing title or an
unrecognized state fails the entire call with `VIEW_MISMATCH`.

## Policy and lifecycle

- Use `proxyVersion: "1.0"` and one to 64 uniquely named tools. Each entry
  requires exactly `name`, `description`, `inputSchema` and `view`. Use the
  [1.0 input and view rules](../SPEC.md), including optional arguments, typed
  fields, bounded lists and the complete UTF-8 output budget. No argument
  values are added or renamed.
- The optional top-level `protocolVersion` pins the child to `2025-11-25`
  (default) or `2026-07-28`. The host negotiates either revision independently.
- Discovery uses the local policy. The first admitted call with valid
  arguments starts the child and performs the handshake. Unknown tools and
  invalid inputs never launch it. The proxy sends one `tools/call` per valid
  invocation. It never forwards host metadata, requests upstream tool
  descriptions, retries failed calls or fulfills requests for additional input.
- Four active calls and 60 starts per rolling minute are shared across tools.
  Excess calls return `BUSY`. Each call has 10 seconds including any wait for
  startup. Cancellation reaches an in-flight SDK request. The server may
  still complete an operation that has already started.
- The child transport has a 2 MiB read buffer including JSON-RPC framing and
  escaping. Decoded text also has a 2 MiB UTF-8 limit. An oversized frame
  closes the transport. A failed handshake or child exit requires restarting
  the proxy. Missing executables and transport failures surface on invocation
  as `UPSTREAM_ERROR`. Closing host stdin closes the child connection.
- An upstream tool error yields `UPSTREAM_ERROR`. Empty, multiple, non-text
  or mixed text and structured results fail with `INVALID_RESPONSE`, as does
  malformed or duplicate-key JSON in the text. The SDK handles malformed
  protocol messages separately. No raw fallback, partial view, child metadata,
  notifications or stderr is relayed to the host.

## Trust boundary

Review the command and every exposed operation. An MCP tool can write data or
perform other side effects. The proxy checks inputs and shapes results. It
cannot confer read-only behavior, sandbox the child, prevent access to local
files or detect secrets in selected values. Keep credentials out of policy
text and command arguments. On Unix the child inherits the executable lookup
path. Windows also retains system and command lookup variables. Other SDK
defaults such as the home directory and user name are cleared. Use a trusted
launcher that retrieves any needed credentials independently.

If the host can also reach the original server, it can bypass the proxy.
Configure the host with only the reviewed proxy entry.

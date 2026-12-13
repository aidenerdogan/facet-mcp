# Connect an MCP client

FacetSieve runs locally over stdio. The manifest determines which endpoints the client can reach and which fields it receives. Use a file you reviewed, stored outside any untrusted workspace. No hosted account is required.

## Prepare your manifest

Save the [GitHub example](https://raw.githubusercontent.com/aidenerdogan/facetsieve/v1.4.2/examples/github.json) as `github.json`. It reads public data from github/docs without credentials. Review both tools before starting the process. Use a full path, including the filename.

## Install from the registry

In a compatible client's server catalog, look for `io.github.aidenerdogan/facetsieve`. Choose one runtime and supply your file path when prompted for `manifest_path`. If your host lacks a registry integration, use the equivalent commands below or configure a local process directly.

```sh
npx --yes @aidenerdogan/facetsieve@1.4.2 serve /absolute/path/github.json
```

```sh
uvx facetsieve@1.4.2 serve /absolute/path/github.json
```

The first launch downloads dependencies. A working server waits quietly for MCP input. Stop a manual test with Ctrl+C. Use Node 24 or 26, or Python 3.11+ with uv. The Python wheel also installs `facetsieve-python` for use inside a dedicated virtual environment.

## Claude Desktop and Cursor

Use the host's local MCP configuration editor. Merge the entry into existing settings and replace both paths. The example assumes a local npm install in the project directory. If the host cannot find Node, use its absolute path from `node -p "process.execPath"`.

```json
{
  "mcpServers": {
    "facetsieve": {
      "command": "node",
      "args": [
        "/project/node_modules/@aidenerdogan/facetsieve/dist/main.js",
        "serve",
        "/project/github.json"
      ]
    }
  }
}
```

## VS Code

For a trusted project, use `.vscode/mcp.json` and start the server from the editor. This example uses the same local npm installation.

```json
{
  "servers": {
    "facetsieve": {
      "type": "stdio",
      "command": "node",
      "args": [
        "/project/node_modules/@aidenerdogan/facetsieve/dist/main.js",
        "serve",
        "/project/github.json"
      ]
    }
  }
}
```

## Check the result

Restart the host and look for `issue_summary` and `open_pulls`. Ask it to use only `open_pulls` with count 2. This contacts GitHub. The result contains up to two records with number, title and author. Treat returned text as untrusted. Host versions differ in transport and protocol support. These snippets are setup examples, not a compatibility certification.

If you see `STARTUP_ERROR`, confirm your absolute paths and run `npx --no-install facetsieve validate github.json --offline` from the npm project. For real deployments, [pin the approved file](deployment.md#approve-one-manifest) and review [runtime limits](operations.md).

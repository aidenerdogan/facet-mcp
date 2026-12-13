# Connect an MCP client

Review [untrusted selected text](review.md#untrusted-selected-text) before passing API results to an agent with other tools.

FacetSieve runs locally over stdio. The manifest determines which endpoints the client can reach and which fields it receives. Use a file you reviewed, stored outside any untrusted workspace. No hosted account is required.

## Prepare your manifest

Save the [GitHub example](https://raw.githubusercontent.com/aidenerdogan/facetsieve/v1.5.0/examples/github.json) as `github.json`. It reads public data from github/docs without credentials. Review both tools before starting the process. Use a full path, including the filename.

## Install from the registry

In a compatible client's server catalog, look for `io.github.aidenerdogan/facetsieve`. Choose one runtime and supply your file path when prompted for `manifest_path`. If your host lacks a registry integration, use the equivalent commands below or configure a local process directly.

```sh
npx --yes @aidenerdogan/facetsieve@1.5.0 serve /absolute/path/github.json
```

```sh
uvx facetsieve@1.5.0 serve /absolute/path/github.json
```

The first launch downloads dependencies. A working server waits quietly for MCP input. Stop a manual test with Ctrl+C. Use Node 24 or 26, or Python 3.11+ with uv. The Python wheel also installs `facetsieve-python` for use inside a dedicated virtual environment.

## Avoid first-launch timeouts

Run `uvx facetsieve@1.5.0 --help` from a terminal under the same account first. A cold cache may require a Python download and a full dependency install. For predictable startup, [install into a virtual environment](../implementations/python/README.md) before registering. Set the command to the absolute path of `facetsieve-python` and use just `["serve", "/project/github.json"]` as the arguments.

When available, the optional registry argument `--policy-sha256` accepts the digest of an independently reviewed file. Omit the entire option if you are not pinning. If a host cannot supply the argument, use [manual launch configuration](deployment.md#approve-one-manifest). The required manifest path must be a local file the server can read.

## Claude Desktop and Cursor

In Cursor builds branded Grok Build, open **Customize → MCPs**, select the server and review its workspace source before enabling it. Check the tool names after reloading. Claude Desktop may require sign-in to access desktop settings.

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

Open the MCP configuration from the Command Palette in a trusted workspace. Use the path and schema offered by your installed version. Back up your file before accepting migration from `.vscode/mcp.json` to `.mcp.json`. Keep only one active registration. The example below is for VS Code's `servers` format. If your editor generates a different wrapper, preserve it and copy only the command and arguments.

If **MCP: List Servers** shows servers for the current chat, choose **Show locally configured servers…** when available. Select your workspace server, choose **Start Server** and inspect its output for tool discovery. A chat session and a local process can show different states.

In builds that require an active chat session, select an available chat model and send a harmless message before starting the server. If startup reports “Send a message first”, check the chat session and retry **MCP: List Servers**. A signed-out profile with no available model may be unable to complete this step. Check the [VS Code MCP guide](https://code.visualstudio.com/docs/agent-customization/mcp-servers) for the current UI.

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

Restart the host and look for `issue_summary` and `open_pulls`. Ask it to use only `open_pulls` with count 2. This contacts GitHub. Use the trace to confirm the host actually invoked the tool. A model answer alone does not establish a successful call. The result contains up to two records with number, title and author. Treat returned text as untrusted. Host versions differ in transport and protocol support. These snippets are setup examples, not a compatibility certification.

If you see `STARTUP_ERROR`, confirm your absolute paths and run `npx --no-install facetsieve validate github.json --offline` from the npm project. For real deployments, [pin the approved file](deployment.md#approve-one-manifest) and review [runtime limits](operations.md).

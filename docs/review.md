# Review a policy before deployment

Run these commands from a checkout after `npm ci && npm run build`. For an installed package, replace `node dist/main.js` with `npx --no-install facetsieve` and point to the installed examples.

## Start with a small allowlist

```sh
node dist/main.js init project.json --interactive
```

Enter a tool name, description, HTTPS URL, the type of each placeholder, a JSON field map and a byte budget. For example, these lines create a single GitLab project lookup.

```text
project
Read a public project name
https://gitlab.com/api/v4/projects/{id}
integer
{"name":{"pointer":"/name","type":"string"}}
512
```

The wizard marks all path arguments required. Integers start at 1 and end at 2,147,483,647. Strings allow 1 to 128 characters. Edit the file for tighter ranges, query parameters, list views or named credential references. The wizard avoids overwriting an existing file. Never enter a token in a prompt or URL.

Associate the [draft-07 schema](../schema/manifest.schema.json) with your policy files in editor settings. Leave `$schema` out of the closed manifest. The CLI checks additional rules such as name uniqueness, URL bindings and duplicate JSON keys.

## Review without contacting the provider

```sh
node dist/main.js validate project.json --offline
node dist/main.js inspect project.json
node dist/main.js doctor project.json
printf '%s\n' '{"name":"GitLab","private":"omitted"}' > project-response.json
node dist/main.js preview project.json project '{"id":278964}' project-response.json
```

- `validate --offline` checks the policy without resolving real credentials. Ordinary validation and fixture preview require valid configured credentials.
- `inspect` shows tool names, argument names, authentication mode, pointers and limits. It omits endpoints, descriptions, credential names, tokens and enum literals. Treat the report as internal information.
- Every command except `proxy` accepts `--explain` as its last argument. A rejection then prints `reason:` with the location (`tools[0].view.fields.title`) and the rule that failed, such as a missing or unexpected key, an unsupported host or a limit out of range. Reasons never contain values from the policy, only identifier-like names. `doctor` adds the same text as a `detail` field.
- `doctor` checks local readiness and returns a fixed diagnostic code. It never authenticates with a provider, probes reachability or launches a proxy child. Check your file path and permissions for `POLICY_UNAVAILABLE`, the grammar for `INVALID_MANIFEST` and the named environment variable for `CREDENTIAL_UNAVAILABLE`.
- A directory may contain multiple 1.0 or 1.1 HTTP policies of the same version. The CLI reads immediate regular `.json` files in filename order, skips other extensions and does not recurse. It rejects symlink entries ending in `.json`, invalid members, duplicate tool names, empty bundles and totals over 64 tools. Keep unrelated JSON and fixtures elsewhere. A proxy policy uses a single file. `digest` accepts a directory and hashes the compact bundle it loads as (see [deployment verification](deployment.md)).

## Gate changes in CI

Compare a proposed policy to a reviewed baseline using a trusted copy of the CLI. The following shell example runs from a checkout with Git history and uses a specific baseline revision supplied by your CI system.

```sh
set -eu
base=$(mktemp)
trap 'rm -f "$base"' EXIT
git show "${BASE_SHA:?}:examples/github.json" > "$base"
node dist/main.js validate examples/github.json --offline
node dist/main.js diff "$base" examples/github.json --fail-on-risk
```

A valid comparison emits JSON. Exit 3 means a change needs review when the flag is present. Exit 1 means a policy or command failed. Without the flag, a completed comparison exits 0 regardless of findings.

Adding a tool, changing bindings, descriptions, credentials, argument constraints, list sources or selected fields, or raising limits triggers review. Even removing a required field can make previously rejected records pass. Removing an entire tool or lowering a byte or row limit is reported without triggering the gate. The report omits changed request values. Review the actual files privately and rerun fixtures for every affected workflow. The comparison cannot assess changes to the upstream service, the proxy command, executable, runtime settings or credential values.

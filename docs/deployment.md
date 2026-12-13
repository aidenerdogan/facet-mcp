# Verify a release and pin a policy

Use release verification to check which workflow built a package. Separately, a policy digest lets a deployment reject changes to a reviewed manifest. Neither check determines whether the allowed fields are appropriate for your users.

## Check release artifacts

Obtain the approved 40-character commit ID out of band, for example from a separately authenticated review record. Set `APPROVED_COMMIT` to that value. A tag fetched with the downloads cannot establish the expected commit by itself. From a trusted checkout of the v1.5.0 tag, download the release into a fresh directory. Use GitHub CLI with access to the public repository and its attestation service.

```sh
test "$(git rev-parse HEAD)" = "${APPROVED_COMMIT:?set the approved commit first}" &&
  test "$(git rev-parse 'v1.5.0^{commit}')" = "$APPROVED_COMMIT" &&
  gh release download v1.5.0 --repo aidenerdogan/facetsieve --dir artifacts &&
  node acceptance/verify-release.mjs artifacts "$APPROVED_COMMIT"
```

The [verification script](https://github.com/aidenerdogan/facetsieve/blob/v1.5.0/acceptance/verify-release.mjs) uses the version from the checkout. It verifies the signed build provenance of the two distributions, the Node inventory and the checksum file. It restricts the source commit, tag, workflow, repository and runner type. It then checks that the inventory and archives match the complete checksum list. Use a commit ID from a source you trust. Verifying a checksum downloaded from the same location without verifying its origin gives a weaker guarantee.

To check one file directly with a trusted commit ID, use

```sh
gh attestation verify artifacts/facetsieve-1.5.0-py3-none-any.whl \
  --repo aidenerdogan/facetsieve \
  --source-ref refs/tags/v1.5.0 --source-digest "$APPROVED_COMMIT" \
  --signer-workflow aidenerdogan/facetsieve/.github/workflows/ci.yml \
  --deny-self-hosted-runners
```

The [workflow](https://github.com/aidenerdogan/facetsieve/blob/v1.5.0/.github/workflows/ci.yml) stages the same files it installs and exercises. The signed provenance job runs only on version tags after the platform, Python and [independent host](https://github.com/aidenerdogan/facetsieve/blob/v1.5.0/interop/README.md) checks succeed. Only this job can write GitHub build attestations. It runs no package code. The Node CycloneDX inventory describes the tested production dependency resolution. Future installations can resolve different transitive versions. See [GitHub's attestation guide](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations) for verification prerequisites.

## Lock runtime dependencies

A versioned `npx` or `uvx` invocation pins the top-level package only. For repeatable deployments, resolve dependencies once in a clean application project and commit the reviewed lockfile. Rebuild a dedicated installation with `npm ci --ignore-scripts` or `uv sync --locked` and point the host at its absolute executable. Keep the lockfile, policy and service configuration under change control. Run the installed-package checks after updates. The Python constraints in the repository describe one tested platform.

## Publish a verified release

Before creating a version tag, verify that the target commit is on `main` and GitHub reports its signature as verified. The release workflows require both conditions before signing artifacts or publishing. The signature check applies to the commit. Sign the annotated tag separately with a registered signing key when available. The repository protects `v*` tags against updates and deletion.

Publish future releases from a draft. Attach all four verified files and compare the uploaded bytes before making the release public. Once published, immutable release assets cannot be replaced. Use a new version for corrections.

Each registry deployment requires the maintainer to review the tag and commit in GitHub Actions. The sole maintainer can approve a run they initiated. For independent approval, add a second trusted reviewer and enable prevention of self-review.

Pushing a tag runs tests and produces the attested release files. It does not upload packages to registries. Attach the verified files to the matching GitHub release first.

For PyPI, configure GitHub Trusted Publishing for project `facetsieve`, owner `aidenerdogan`, repository `facetsieve`, workflow `ci.yml` and environment `facetsieve`. For npm, configure the trusted publisher on `@aidenerdogan/facetsieve` with the same repository and workflow and the `npm` environment. If the npm package needs to be created first, publish the verified tarball from an authenticated maintainer account with public access and lifecycle scripts disabled.

For each configured registry, manually run **Conformance and packaging** on the matching version **tag** and select `pypi` or `npm`. Both environments are restricted to version tags. In `ci.yml`, only the signing and publishing jobs have OIDC permission. The publishing job downloads one file, verifies its attestation against the selected commit and tag, then uploads it without rebuilding. Compare the registry digest with the verified archive after publication.

## Approve one manifest

1. Review the endpoint, argument controls, output pointers, credentials and limits. Run [offline inspection and policy comparison](review.md). Test representative examples.
2. Run `facetsieve digest github.json` or `facetsieve-python digest github.json` on that approved file. Both print the same 64 lowercase hexadecimal characters for identical bytes. Digest calculation does no policy validation or credential lookup.
3. Put that value in trusted deployment configuration, separate from the file being checked. Do not recalculate the approved value from the live file at startup.
4. Launch either CLI with the approved digest. If combining Node options, use the order below.

```sh
facetsieve serve github.json --modern-only --limits limits.json --policy-sha256 "$APPROVED_SHA256"
facetsieve-python serve github.json --policy-sha256 "$APPROVED_SHA256"
```

These are alternative server commands. Each server reads the file once and checks the digest before parsing the same bytes. A missing or invalid flag value or any mismatch fails startup with `STARTUP_ERROR` and exit 1. With the flag omitted the existing startup behavior applies. Even a line ending change requires a new approval.

Pinning supports a single REST policy file, including a multi-tool bundle. The Node CLI also pins a policy directory: `digest` and `--policy-sha256` then cover the compact bundle the directory loads as, in filename order, so whitespace edits do not change the digest and any change to content, order or membership does. The Python CLI serves single files only. Pinning does not cover proxy executables, other command options, the separate limits file, credential values, transport code or the provider's response. Protect the launcher, pin, environment and service account independently. After approval, deploy the new policy and matching pin together.

## Update the official MCP Registry

After both registry versions are public, run **Publish MCP Registry listing** (`registry.yml`) on the same release tag. The `mcp-registry` environment allows version tags only. This workflow compares npm and PyPI with the attested GitHub assets, extracts `server.json` from the npm tarball and publishes it with GitHub OIDC. Check the [public entry](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.aidenerdogan%2Ffacetsieve/versions/latest) and test both launch commands with a local manifest. The npm `mcpName` field, the PyPI description marker and the server name must match exactly. Update all three version fields in `server.json` with each release.

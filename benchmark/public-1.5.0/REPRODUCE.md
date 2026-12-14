# Reproducing the study

Use a fresh copy of this directory. The scripts write files in the current directory. Keep the original results for comparison. From a repository checkout, copy the directory before running the scripts.

```sh
study="$(mktemp -d)"
cp -R benchmark/public-1.5.0 "$study/study"
cd "$study/study"
```

The narrative in README.md describes the original run and is static.

## Recompute the summaries without network access

Use Python 3.10 or later with assertions enabled. Start with the original files.

```sh
shasum -a 256 -c SHA256SUMS
python3 analyze.py
shasum -a 256 -c SHA256SUMS
```

The analysis checks the 54 inputs, fixture coverage, 45 samples per successful arm, discovery and call counts, admission decisions and rolling-window recovery. It writes summary.json, results.csv, tools.csv and stdio.csv. It uses nearest rank for all percentiles, including the lower middle sample for an even count. Time samples in paired.json are microseconds and MCP latencies are milliseconds. Raw bodies were discarded, so the tokenizer and selectors can be rerun on fresh public responses or shipped fixtures only.

## Reinstall the published packages in an isolated directory

The original run used Node 26.7.0 and Python 3.14.7 on Apple silicon. The Node and Python dependencies used in the run are pinned. The installation and offline tests below were checked from a clean copy on the same Mac. The scripts expect POSIX virtual environment paths and use the packages' internal 1.5.0 file layout.

```sh
npm ci --ignore-scripts --no-audit --no-fund
uv venv --python python3.14
uv pip install -r requirements.txt
node paired.mjs
node stdio.mjs
node admission.mjs
node window.mjs
```

The first two Node commands use shipped fixtures and start both servers without public tool calls. The last two exercise an in-memory HTTP handler. The window test waits 61 seconds. The original measurements used the same release archives installed outside this directory via FACET_ROOT, FACET_PY and TOKENIZER_ROOT. Leave these variables unset for the clean install.

## Optional public rerun

Review the inputs in cases.mjs and the installed examples/catalog/fixtures/inputs.json. The following commands make up to 94 public GET requests. Use a network that permits public HTTPS traffic. Follow provider usage limits and avoid running multiple copies. The paired capture stops further requests to a host on any observed HTTP 429. The stdio pass skips hosts whose 429 was recorded in paired.json. MCP errors can hide HTTP status.

```sh
node paired.mjs --live
node stdio.mjs --live
python3 analyze.py
```

The public data and response timings can change between runs. Check failed rows before interpreting aggregate results. The scripts require successful examples for each measured subset to calculate percentiles. If an assertion fails, inspect the raw files and preserve the failed run.

## Inputs and release identity

- Git tag `v1.5.0` at `dea58a234fea54f8a28e83b1ac67222c74104817`
- npm archive `aidenerdogan-facetsieve-1.5.0.tgz` SHA-256 `7f1f915c7c5005960f3e0590ac312bb74d9c8b67fafeff25786f849610a0aded`
- Python wheel `facetsieve-1.5.0-py3-none-any.whl` SHA-256 `02de9b12e7441759bd1368357ccb5317917c151051d9d885153f768a90ffd126`
- Combined catalog SHA-256 `baff6b8bd97b1488e17d7fb4430c827773e31989d20684ac206adaeb3ab722b8`
- Node MCP client and server 2.5.0, Python MCP 2.3.0, FastMCP 4.2.9

The archive checksums detect changes relative to this copy. For publisher provenance, use the project's [release verification instructions](https://github.com/aidenerdogan/facetsieve/blob/v1.5.0/docs/deployment.md).

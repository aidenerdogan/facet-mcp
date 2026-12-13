# Contributing

1. Install with `npm ci` and run `npm test`. Run `npm run test:coverage` before a pull request.
2. A change to projection, request building or error handling needs a portable case in
   `conformance/` and a matching change in `implementations/python/facetsieve_core.py`.
   Run `python3 implementations/python/run_conformance.py` and `npm run test:differential`.
3. Keep error output fixed. New diagnostics must name a location or rule, never a value,
   and must stay behind `--explain`.
4. Describe user-visible changes in `CHANGELOG.md` under Unreleased.
5. Report vulnerabilities through [SECURITY.md](SECURITY.md), not an issue.

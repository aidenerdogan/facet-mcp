# Security policy

## Reporting a vulnerability

Report suspected vulnerabilities privately through a
[GitHub security advisory](https://github.com/aidenerdogan/facetsieve/security/advisories/new).
Do not open a public issue. Include the version, a minimal policy and the observed
behavior. Expect an acknowledgement within seven days.

## Supported versions

Only the latest 1.x release receives fixes.

## Scope

In scope: a response field leaving the adapter that the policy did not select, a bound
(bytes, items, time, rate, concurrency) that can be exceeded, a request reaching a host
or path the policy does not name, a credential reaching a caller, and divergence between
the Node and Python cores on a covered input.

Out of scope, and stated in the [specification](SPEC.md) and [deployment guide](docs/deployment.md):
selected text that is untrusted, caller authorization in the host application, and what
other tools on the same host disclose.

## Hardening checklist for operators

- Pin the reviewed policy with `--policy-sha256` and review changes with `diff --fail-on-risk`.
- Use a narrowly scoped token. In the HTTP handler every authorized caller shares it.
- Set `partition` in the HTTP handler and lower `callerMaxConcurrent` and `callerCallsPerMinute`.
- Use `serve --deny-private-addresses` when manifests are not fully trusted. It validates the
  address each connection actually uses. Keep an egress policy as defense in depth.

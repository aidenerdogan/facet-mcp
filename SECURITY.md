# Security policy

## Reporting a vulnerability

Check the repository's [Security tab](https://github.com/aidenerdogan/facetsieve/security)
for **Report a vulnerability**. If unavailable, request a private contact channel
from the maintainer without describing the issue. Share details only through a
confirmed private channel. Include the affected version, a minimal synthetic
policy and observed behavior. Omit secrets and private upstream data.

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
- Review every manifest. For public APIs, use `serve --deny-private-addresses`. It validates the
  address each connection actually uses. Keep an egress policy as defense in depth.

# SDK-independent process checks

This Go program launches installed Node and Python servers in temporary directories and exchanges newline-delimited JSON-RPC messages over stdio. The client uses only the Go standard library. It does not link either MCP SDK. It is a test host maintained in this project, not a third-party certification or a third policy engine.

## Reproduce

Install the Node archive in an empty directory and the Python wheel in a virtual environment. From the source checkout with Node 24+ and a current Go compiler on PATH, run the following. Replace the two executable paths with your installation paths.

```sh
export GOTOOLCHAIN=local GOPROXY=off
go test interop/main.go interop/main_test.go
go run interop/main.go \
  /absolute/path/node_modules/@aidenerdogan/facetsieve/dist/main.js \
  /absolute/path/.venv/bin/facetsieve-python 1.4.1
```

The host checks 69 replies per server per protocol version, including discovery, incomplete handshakes, protocol errors, invalid arguments, admission exhaustion and listing after exhaustion. It rejects duplicate JSON keys, unexpected result members, sentinel values, extra frames and stderr output. A separate Node preview checks two pages of decimal text. MCP tool inputs are intentionally invalid to keep all upstreams offline. Success responses over MCP are covered separately by controlled SDK tests and the opt-in live runner.

The two SDKs differ in their server name, early protocol error codes and legacy completion metadata. The harness checks each explicitly. A rejected or timed-out check exits nonzero and reports the failing stage without printing a response body.

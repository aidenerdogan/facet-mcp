"""FastMCP interoperability and installed stdio tests, using synthetic data."""
import asyncio
from hashlib import sha256
from contextlib import asynccontextmanager
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

from fastmcp import Client, FastMCP
from fastmcp.client.transports import StdioTransport
import httpx2
from mcp.shared.exceptions import MCPError

from facetsieve import ManifestError
from facetsieve.server import create_server, register_tools

SEARCH = {
    "name": "search", "description": "Find records.",
    "inputSchema": {
        "type": "object", "additionalProperties": False, "required": ["count"],
        "properties": {
            "count": {"type": "integer", "minimum": 1, "maximum": 3},
            "query": {"type": "string", "minLength": 1, "maxLength": 30},
        },
    },
    "request": {
        "method": "GET", "url": "https://search.example/items",
        "query": {"q": "{query}", "limit": "{count}"}, "bearerTokenEnv": "TOKEN",
    },
    "view": {
        "fields": {"value": {"pointer": "/v", "type": "integer"}},
        "list": {"pointer": "", "maxItems": 3}, "maxBytes": 256,
    },
}
LOOKUP = {
    "name": "lookup", "description": "Read a record.",
    "inputSchema": {"type": "object", "properties": {}, "required": [],
                    "additionalProperties": False},
    "request": {"method": "GET", "url": "https://lookup.example/lookup"},
    "view": {"fields": {"value": "/v"}, "maxBytes": 256},
}
POLICY = json.dumps({"facetVersion": "1.0", "tools": [SEARCH, LOOKUP]})
ENV = {"TOKEN": "example.test"}
DESCRIPTORS = [{key: entry[key] for key in ("name", "description", "inputSchema")}
               for entry in (SEARCH, LOOKUP)]
FIXTURE = Path(__file__).with_name("stdio_fixture.py").resolve()


def serialize(model):
    # Skip SDK defaults such as resultType on handshake-era responses.
    return model.model_dump(by_alias=True, exclude_none=True, exclude_unset=True)


class ServerTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.policy = Path(directory.name) / "policy.json"
        self.policy.write_text(POLICY, encoding="utf-8")
        self.log = self.policy.with_suffix(".log")
        self.cli = shutil.which("facetsieve-python", path=str(Path(sys.executable).parent))
        self.assertIsNotNone(self.cli, "install the wheel before running integration tests")

    @asynccontextmanager
    async def raw_stdio(self):
        self.counter = self.policy.with_suffix(".requests")
        self.counter.write_bytes(b"")
        child = await asyncio.create_subprocess_exec(
            sys.executable, "-I", "-B", str(FIXTURE), "serve", str(self.policy),
            env={**ENV, "FIXTURE_COUNTER": str(self.counter)},
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        sequence = 0

        async def send(method, params=None):
            nonlocal sequence
            message = {"jsonrpc": "2.0", "method": method}
            if params is not None:
                sequence += 1
                message.update(id=sequence, params=params)
            child.stdin.write(json.dumps(message).encode() + b"\n")
            await child.stdin.drain()
            if "id" in message:
                reply = json.loads(await asyncio.wait_for(child.stdout.readline(), 10))
                self.assertEqual(reply["id"], sequence)
                return reply

        try:
            yield send
        finally:
            child.stdin.close()
            try:
                await asyncio.wait_for(child.wait(), 5)
            except TimeoutError:
                child.kill()
                await child.wait()
                raise
            self.assertEqual(await child.stderr.read(), b"")
            self.assertEqual(child.returncode, 0)

    async def test_raw_legacy_needs_both_handshake_messages_in_order(self):
        for premature_notification in (False, True):
            async with self.raw_stdio() as send:
                if premature_notification:
                    await send("notifications/initialized")
                    reply = await send("tools/call", {"name": "lookup"})
                    self.assertEqual(reply["error"]["code"], -32600)
                await send("initialize", {"protocolVersion": "2025-11-25", "capabilities": {},
                                          "clientInfo": {"name": "fixture", "version": "1"}})
                for method, params in [("tools/list", {}), ("tools/call", {"name": "lookup"})]:
                    reply = await send(method, params)
                    self.assertEqual(reply["error"]["code"], -32600)
                await send("notifications/initialized")
                self.assertEqual((await send("tools/list", {}))["result"]["tools"], DESCRIPTORS)
                reply = await send("tools/call", {"name": "lookup", "arguments": None})
                self.assertEqual(reply["error"]["code"], -32602)
                self.assertEqual(self.counter.read_bytes(), b"")
                reply = await send("tools/call", {"name": "lookup"})
                self.assertFalse(reply["result"]["isError"])
                self.assertEqual(self.counter.read_bytes(), b"1")

    async def test_raw_modern_null_does_not_invoke_a_zero_argument_tool(self):
        params = {"name": "lookup", "_meta": {"io.modelcontextprotocol/protocolVersion": "2026-07-28",
                                              "io.modelcontextprotocol/clientCapabilities": {}}}
        async with self.raw_stdio() as send:
            reply = await send("tools/call", dict(params, arguments=None))
            self.assertEqual(reply["error"]["code"], -32602)
            self.assertEqual(self.counter.read_bytes(), b"")
            reply = await send("tools/call", params)
            self.assertFalse(reply["result"]["isError"])
            self.assertEqual(self.counter.read_bytes(), b"1")

    async def test_advanced_stdio_both_eras(self):
        request = {"method": "GET", "url": "https://lookup.example/orders", "apiKeyEnv": "TOKEN",
                   "pagination": {"pageKey": "p", "hasMore": "/more", "maxPages": 2}}
        view = {"list": {"pointer": "/rows", "maxItems": 2}, "maxBytes": 512, "structured": True,
                "fields": {"price": {"pointer": "/price", "type": "decimal"}}}
        doc = dict(LOOKUP, facetVersion="1.1", request=request, view=view)
        self.policy.write_text(json.dumps(doc), encoding="utf-8")
        expected = '[{"price":"19.9900"},{"price":"0.123456789012345678901"}]'
        for mode in ("legacy", "2026-07-28"):
            child = StdioTransport(sys.executable, ["-I", "-B", str(FIXTURE), "serve", str(self.policy)],
                                   env=ENV, keep_alive=False, log_file=self.log)
            async with Client(child, mode=mode, timeout=10) as client:
                result = serialize(await client.call_tool_mcp("lookup", {}))
                self.assertFalse(result["isError"])
                self.assertEqual(result["content"], [{"type": "text", "text": expected}])
                self.assertEqual(result["structuredContent"], {"items": json.loads(expected)})
                self.assertNotIn("PRIVATE", json.dumps(result))
            self.assertEqual(self.log.read_text(), "")

    def test_registry_entrypoint(self):
        from importlib.metadata import distribution
        package = distribution("facetsieve")
        self.assertIn("mcp-name: io.github.aidenerdogan/facetsieve", package.read_text("METADATA"))
        alias = shutil.which("facetsieve", path=str(Path(sys.executable).parent))
        self.assertIsNotNone(alias)
        run = subprocess.run([alias, "digest", str(self.policy)], env={},
                             capture_output=True, timeout=15, check=True)
        self.assertEqual(run.stdout.strip().decode(), sha256(self.policy.read_bytes()).hexdigest())

    def test_digest_and_drift(self):
        expected = sha256(self.policy.read_bytes()).hexdigest()
        result = subprocess.run([self.cli, "digest", str(self.policy)], env={},
                                capture_output=True, timeout=15, check=True)
        self.assertEqual(result.stdout, (expected + "\n").encode())
        self.assertEqual(result.stderr, b"")
        self.policy.write_bytes(self.policy.read_bytes() + b" ")
        result = subprocess.run([self.cli, "serve", str(self.policy), "--policy-sha256", expected],
                                env=ENV, capture_output=True, input=b"", timeout=15)
        self.assertEqual((result.returncode, result.stdout, result.stderr), (1, b"", b"STARTUP_ERROR\n"))

    async def test_installed_entrypoint(self):
        expected = sha256(self.policy.read_bytes()).hexdigest()
        child = StdioTransport(self.cli, ["serve", str(self.policy), "--policy-sha256", expected], env=ENV,
                               keep_alive=False, log_file=self.log)
        async with Client(child, timeout=10) as client:
            self.assertEqual([serialize(t) for t in await client.list_tools()], DESCRIPTORS)
            self.assertIsNone(client.server_capabilities.resources)
            self.assertIsNone(client.server_capabilities.prompts)
            self.assertIsNone(client.server_capabilities.logging)
            result = await client.call_tool_mcp("search", {"count": "ARGUMENT_SENTINEL"})
            self.assertEqual(result.content[0].text, '{"error":"INVALID_INPUT"}')
            self.assertTrue(result.is_error)
        self.assertEqual(self.log.read_text(), "")

    def test_startup_failure(self):
        run = subprocess.run([self.cli, "serve", str(self.policy)], env={},
                             capture_output=True, timeout=15, check=False)
        self.assertNotEqual(run.returncode, 0)
        self.assertEqual(run.stdout, b"")
        self.assertEqual(run.stderr, b"STARTUP_ERROR\n")

    async def test_stdio_sdk_both_protocol_eras(self):
        for mode, protocol in [("legacy", "2025-11-25"), ("2026-07-28", "2026-07-28")]:
            child = StdioTransport(sys.executable, ["-I", "-B", str(FIXTURE), "serve", str(self.policy)],
                                   env=ENV, keep_alive=False, log_file=self.log)
            async with Client(child, mode=mode, timeout=10) as client:
                self.assertEqual(client.protocol_version, protocol)
                self.assertEqual([serialize(t) for t in await client.list_tools()], DESCRIPTORS)
                for name, args, text, failed in [
                    ("search", {"count": 2, "query": "a &/"}, '[{"value":2},{"value":1}]', False),
                    ("lookup", {}, '{"value":"public"}', False),
                    ("search", {"count": 1}, '{"error":"VIEW_MISMATCH"}', True),
                    ("search", {"count": 3}, '{"error":"UPSTREAM_ERROR"}', True),
                    ("search", {"count": "2"}, '{"error":"INVALID_INPUT"}', True),
                    ("search", {"count": True}, '{"error":"INVALID_INPUT"}', True),
                ]:
                    result = serialize(await client.call_tool_mcp(name, args))
                    expected = {"content": [{"type": "text", "text": text}], "isError": failed}
                    if mode != "legacy":
                        expected["_meta"] = {"io.modelcontextprotocol/serverInfo":
                                             {"name": "FacetSieve", "version": "1.4.2"}}
                        expected["resultType"] = "complete"
                    self.assertEqual(result, expected)
                with self.assertRaises(MCPError) as raised:
                    await client.call_tool_mcp("NAME_SENTINEL", {})
                self.assertEqual(raised.exception.error.code, -32602)
                self.assertNotIn("SENTINEL", str(raised.exception))
            self.assertEqual(self.log.read_text(), "")

    async def test_embedding_preserves_host_and_rejects_conflicts(self):
        host = FastMCP("existing")

        @host.tool
        def existing():
            return "hello"

        def handle(request):
            return httpx2.Response(200, stream=httpx2.ByteStream(b'{"v":1,"secret":"private"}'))

        await register_tools(host, POLICY, ENV, transport_factory=lambda: httpx2.MockTransport(handle))
        async with Client(host) as client:
            self.assertEqual([t.name for t in await client.list_tools()], ["existing", "search", "lookup"])
            self.assertEqual((await client.call_tool_mcp("existing", {})).content[0].text, "hello")
            result = await client.call_tool_mcp("lookup", {})
            self.assertEqual(result.content[0].text, '{"value":1}')
            self.assertIsNone(result.structured_content)

        collision = json.dumps({"facetVersion": "1.0", "tools": [dict(LOOKUP, name="new"), LOOKUP]})
        with self.assertRaises(ManifestError):
            await register_tools(host, collision)
        self.assertIsNone(await host.get_tool("new"))
        with self.assertRaises(ManifestError):
            await register_tools(host, POLICY, {})
        for tool in await host.list_tools():
            self.assertNotIn("example.test", str(serialize(tool)))

    async def test_calls_share_one_window_across_registration_batches(self):
        host = create_server(json.dumps(dict(SEARCH, facetVersion="1.0")), ENV)
        await register_tools(host, json.dumps(dict(LOOKUP, facetVersion="0.1")))
        for _ in range(60):
            self.assertEqual((await host.call_tool("search", {})).content[0].text,
                             '{"error":"INVALID_INPUT"}')
        busy = await host.call_tool("lookup", {"invalid": True})
        self.assertEqual(busy.content[0].text, '{"error":"BUSY"}')

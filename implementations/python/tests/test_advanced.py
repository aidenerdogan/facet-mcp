"""Manifest 1.1 portable projections, page boundaries and controlled transports."""
import asyncio
import json
import unittest
from unittest.mock import patch

import httpx2
from fastmcp import Client, FastMCP

from facetsieve import ManifestError, load_manifest, load_tools
from facetsieve.runtime import Admission
from facetsieve.server import create_server, register_tools

INPUT = {"type": "object", "properties": {}, "required": [], "additionalProperties": False}
BASE = {
    "facetVersion": "1.1", "name": "prices", "description": "Read exact totals.",
    "inputSchema": INPUT,
    "request": {"method": "GET", "url": "https://prices.example/items"},
}
PRICES = {
    "cost": {"pointer": "/cost", "type": "decimal"},
    "detail": {"pointer": "/details", "type": "object", "optional": True,
               "fields": {"active": {"pointer": "/ok", "type": "boolean"},
                          "cities": {"pointer": "/cities", "type": "list", "maxItems": 2,
                                     "fields": {"name": "/city"}}}},
    "label": {"pointer": "/details/label", "type": "string", "optional": True, "nullable": True},
}
PAGE = {"pageKey": "p", "hasMore": "/links/more", "maxPages": 2}
PAGED = dict(BASE,
             request=dict(BASE["request"], pagination=PAGE, apiKeyEnv="CATALOG_KEY"),
             view={"list": {"pointer": "/rows", "maxItems": 2}, "maxBytes": 512,
                   "structured": True, "fields": PRICES})
ENV = {"CATALOG_KEY": "example.test"}
ONE = '{"links":{"more":true},"rows":[{"cost":12345678901234567890.12300,"private":"SENTINEL"}]}'
TWO = '{"links":{"more":false},"rows":[{"cost":"-0.0e+1"}]}'
EXPECT = '[{"cost":"12345678901234567890.12300"},{"cost":"-0.0e+1"}]'


def manifest(fields=PRICES, **options):
    return dict(BASE, view={"fields": fields, "maxBytes": 512, **options})


def load(fields=PRICES, **options):
    return load_manifest(json.dumps(manifest(fields, **options)))


def text(result):
    return result["content"][0]["text"]


def error(code="VIEW_MISMATCH"):
    return {"isError": True, "resultType": "complete",
            "content": [{"type": "text", "text": json.dumps({"error": code}, separators=(",", ":"))}]}


class ViewTests(unittest.TestCase):
    def test_async_metric_objects_are_rejected_at_setup(self):
        class Callback:
            async def __call__(self, metric):
                pass

        with self.assertRaises(ManifestError):
            create_server(json.dumps(PAGED), ENV, on_metric=Callback())

    def test_page_shape_precedes_byte_overflow(self):
        core = load_manifest(json.dumps(PAGED), ENV)
        row = {"cost": 1, "details": {"ok": True, "cities": [{"city": "x" * 520}]}}
        def page(rows, more):
            return json.dumps({"links": {"more": more}, "rows": rows})

        self.assertEqual(core.execute_pages("{}", [ONE, page([row], False)]), error("OUTPUT_TOO_LARGE"))
        self.assertEqual(core.execute_pages("{}", [ONE, page([row], True)]), error())
        self.assertEqual(core.execute_pages("{}", [ONE, page([row, row], False)]), error())

    def test_decimal_source_preservation(self):
        core = load(structured=True)
        for token in ["1.000", "0", "-0.000000", "1e-900", "1.2340E+29", "5" * 128]:
            for literal in (token, json.dumps(token)):
                result = core.execute("{}", '{"cost":' + literal + '}')
                self.assertEqual(text(result), '{"cost":"' + token + '"}')
                self.assertEqual(result["structuredContent"], {"cost": token})
        for bad in ["", " 1", "+1", "01", "-01", ".", ".1", "1.", "3e", "42\n", "٣", True,
                    None, [], {}, "1" * 129]:
            self.assertEqual(core.execute("{}", json.dumps({"cost": bad})), error())
        for bad in ['{"cost":1e999}', '{"cost":1,"cost":2}', '{"cost":NaN}']:
            self.assertEqual(core.execute("{}", bad), error("INVALID_RESPONSE"))

    def test_nested_sorted_projection_and_omission(self):
        core = load(structured=True)
        body = ('{"details":{"ok":false,"cities":[{"city":"é","unexpected":1},{"city":"漢"}],'
                '"label":null,"user":"SENTINEL"},"private":"SENTINEL","cost":0.10}')
        result = core.execute("{}", body)
        self.assertEqual(text(result), '{"cost":"0.10","detail":{"active":false,'
                         '"cities":[{"name":"é"},{"name":"漢"}]},"label":null}')
        self.assertEqual(result["structuredContent"], json.loads(text(result)))
        for body in [
            '{"cost":1,"details":null}', '{"cost":1,"details":{"ok":true,"cities":[{}]}}',
            '{"cost":1,"details":{"ok":true,"cities":[{"city":"a"},{"city":"b"},{"city":"c"}]}}',
            '{"cost":1,"details":{"ok":true,"cities":[],"label":1}}',
        ]:
            self.assertEqual(core.execute("{}", body), error())
        core = load({"value": {"pointer": "/a/b", "type": "string", "optional": True}})
        for body in ("{}", '{"a":{}}'):
            self.assertEqual(text(core.execute("{}", body)), "{}")
        for body in ('{"a":null}', '{"a":[]}', '{"a":0}', '{"a":{"b":null}}'):
            self.assertEqual(core.execute("{}", body), error())

    def test_bytes_include_quotes_escapes_and_full_container(self):
        fields = {"a": {"pointer": "/x", "type": "string", "maxBytes": 6},
                  "b": {"pointer": "/y", "type": "object", "maxBytes": 9,
                        "fields": {"k": "/value"}}}
        core = load(fields)
        self.assertFalse(core.execute("{}", json.dumps({"x": 'é"', "y": {"value": "z"}}))["isError"])
        for raw in [{"x": 'é"!', "y": {"value": "z"}}, {"x": "", "y": {"value": "é"}}]:
            self.assertEqual(core.execute("{}", json.dumps(raw)), error("OUTPUT_TOO_LARGE"))
        self.assertEqual(core.execute("{}", '{"x":"too long","y":{}}'), error())

    def test_structured_budget_and_optional_empty_object(self):
        for extra, length in [({}, 120), ({"list": {"pointer": "", "maxItems": 1}}, 113)]:
            core = load({"x": "/x"}, structured=True, maxBytes=256, **extra)
            for delta in (0, 1):
                record = {"x": "a" * (length + delta)}
                result = core.execute("{}", json.dumps([record] if extra else record))
                if delta:
                    self.assertEqual(result, error("OUTPUT_TOO_LARGE"))
                else:
                    self.assertEqual(result["structuredContent"], {"items": [record]} if extra else record)
        core = load({"x": {"pointer": "/x", "type": "string", "optional": True}}, structured=True)
        self.assertEqual(core.execute("{}", "{}")["structuredContent"], {})
        self.assertEqual(core.execute("{}", '{"x":"\\ud800"}'), error())
        self.assertEqual(text(load({"x": "/x"}).execute("{}", '{"x":"\\ud800"}')), '{"x":"\\ud800"}')

    def test_nested_depth_and_total_visits(self):
        fields = {"x": "/x"}
        for _ in range(8):
            fields = {"o": {"pointer": "/o", "type": "object", "fields": fields}}
        load(fields)
        with self.assertRaises(ManifestError):
            load({"o": {"pointer": "/o", "type": "object", "fields": fields}})
        for count in (10, 11):
            fields = {"x" + str(n): {"pointer": "/absent", "type": "string", "optional": True}
                      for n in range(count)}
            core = load(fields, list={"pointer": "", "maxItems": 1000}, maxBytes=4096)
            result = core.execute("{}", json.dumps([{}] * 1000))
            self.assertEqual(result["isError"], count == 11)
            if count == 11:
                self.assertEqual(result, error())

    def test_closed_shapes_and_legacy_rejection(self):
        rule = {"type": "object", "pointer": "/a", "fields": {"x": "/x"}}
        documents = [
            manifest(structured=1), manifest(maxBytes=2097153), manifest({"x": dict(rule, fields={})}),
            manifest({"x": dict(rule, fields={"__proto__": "/x"})}, structured=True),
            manifest({"x": dict(rule, enum=["x"])}), manifest({"x": dict(rule, optional=0)}),
            manifest({"x": dict(rule, maxBytes=0)}), manifest({"x": dict(rule, type="list")}),
            manifest({"x": dict(rule, type="list", maxItems=1001)}),
            manifest({"x": {"pointer": "/x", "type": "decimal", "maxLength": 3}}),
            dict(PAGED, request=dict(PAGED["request"], bearerTokenEnv="CATALOG_KEY")),
            dict(PAGED, request=dict(PAGED["request"], url="https://prices.example/items?q=1")),
            dict(PAGED, view=manifest()["view"]),
            dict(PAGED, view=dict(PAGED["view"], list={"pointer": "", "maxItems": 2})),
            dict(manifest(), facetVersion="1.0"), dict(PAGED, facetVersion="1.0"),
            dict(manifest({"x": "/x"}, structured=False), facetVersion="1.0"),
            dict(manifest({"x": {"pointer": "/x", "type": "string", "optional": False}}),
                 facetVersion="1.0"),
        ]
        for page in [dict(PAGE, maxPages=0), dict(PAGE, maxPages=11), dict(PAGE, pageKey="a.b"),
                     dict(PAGE, hasMore=""), dict(PAGE, hasMore="/rows"), dict(PAGE, extra=1)]:
            documents.append(dict(PAGED, request=dict(PAGED["request"], pagination=page)))
        for doc in documents:
            with self.subTest(doc=doc), self.assertRaises(ManifestError):
                load_manifest(json.dumps(doc), ENV)
        valid = {k: v for k, v in PAGED.items() if k != "facetVersion"}
        self.assertEqual(len(load_tools(json.dumps({"facetVersion": "1.1", "tools": [valid]}), ENV)), 1)
        for env in [{}, {"CATALOG_KEY": "bad key"}, {"CATALOG_KEY": "bad\nkey"}]:
            with self.assertRaises(ManifestError):
                load_manifest(json.dumps(PAGED), env)

    def test_pages_are_all_or_nothing(self):
        core = load_manifest(json.dumps(PAGED), ENV)
        self.assertEqual(core.execute("{}", ONE), error())
        self.assertEqual(core.execute_pages("{}", [ONE, TWO])["structuredContent"], {"items": json.loads(EXPECT)})
        self.assertEqual(text(core.execute_pages("{}", [ONE, TWO])), EXPECT)
        self.assertEqual(text(core.execute_pages("{}", [ONE.replace('"rows":[', '"rows":[], "x":['), TWO])),
                         '[{"cost":"-0.0e+1"}]')
        for pages in [[], [ONE], [ONE, ONE], [TWO, TWO], [ONE, TWO, TWO], ['{"rows":[]}'],
                      ['{"links":{"more":1},"rows":[]}'], [ONE, TWO.replace(']}', ',{"cost":1}]}')]]:
            self.assertEqual(core.execute_pages("{}", pages), error())
        self.assertEqual(core.execute_pages("{}", [ONE, "{"]), error("INVALID_RESPONSE"))
        self.assertEqual(core.execute_pages('{"x":0}', []), error("INVALID_INPUT"))
        self.assertEqual(load().execute_pages("{}", ['{"cost":1}', '{"cost":2}']), error())

    def test_sync_transport_builds_fixed_page_numbers(self):
        policy = dict(PAGED, inputSchema=dict(INPUT, properties={"q": {"type": "string", "minLength": 1,
                                                                     "maxLength": 8}}),
                      request=dict(PAGED["request"], query={"terms": "{q}"}))
        core = load_manifest(json.dumps(policy), ENV)
        requests = []

        class Reply:
            status = 200

            def read_body(self):
                return (ONE if len(requests) == 1 else TWO).encode()

        def transport(request, *, redirect):
            self.assertEqual(redirect, "error")
            requests.append(request)
            return Reply()

        self.assertEqual(text(core.execute_http('{"q":"a &"}', transport)), EXPECT)
        self.assertEqual([item["url"] for item in requests],
                         ["https://prices.example/items?terms=a%20%26&p=1",
                          "https://prices.example/items?terms=a%20%26&p=2"])
        for item in requests:
            self.assertEqual(item["headers"], {"Accept": "application/json", "X-API-Key": "example.test"})
        policy["request"]["pagination"]["pageKey"] = "terms"
        with self.assertRaises(ManifestError):
            load_manifest(json.dumps(policy), ENV)

    def cursor_core(self, **changes):
        pagination = {"pageKey": "after", "hasMore": "/links/more", "cursor": "/links/next", "maxPages": 3}
        pagination.update(changes)
        policy = dict(PAGED, request=dict(PAGED["request"], pagination=pagination))
        return json.dumps(policy)

    @staticmethod
    def page(more, token="absent"):
        links = {"more": more}
        if token != "absent":
            links["next"] = token
        return json.dumps({"links": links, "rows": [{"cost": "1"}]})

    def test_cursor_pages_carry_the_previous_token(self):
        core = load_manifest(self.cursor_core(), ENV)
        bodies = [self.page(True, "a+b/c="), self.page(False, "??? ignored")]
        self.assertEqual(core.build_request("{}")["url"], "https://prices.example/items")
        self.assertFalse(core.execute_pages("{}", bodies)["isError"])
        requests = []

        class Reply:
            status = 200

            def read_body(self):
                return bodies[len(requests) - 1].encode()

        def transport(request, *, redirect):
            requests.append(request)
            return Reply()

        core.execute_http("{}", transport)
        self.assertEqual([item["url"] for item in requests],
                         ["https://prices.example/items", "https://prices.example/items?after=a%2Bb%2Fc%3D"])

    def test_cursor_must_be_a_bounded_token_and_a_distinct_pointer(self):
        core = load_manifest(self.cursor_core(), ENV)
        for token in (None, 7, "", "a b", "a&b", "x" * 257, ["a"]):
            self.assertEqual(core.execute_pages("{}", [self.page(True, token), self.page(False)]),
                             error("VIEW_MISMATCH"), repr(token))
        self.assertEqual(core.execute_pages("{}", [self.page(True), self.page(False)]), error("VIEW_MISMATCH"))
        self.assertFalse(core.execute_pages("{}", [self.page(True, "x" * 256), self.page(False)])["isError"])
        for cursor in ("/links/more", "/rows", "next", "", "/a~2", 5):
            with self.assertRaises(ManifestError):
                load_manifest(self.cursor_core(cursor=cursor), ENV)

class TransportTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.core = load_manifest(json.dumps(PAGED), ENV)
        self.requests = []

    def handle(self, request):
        self.requests.append(request)
        body = ONE if request.url.raw_path.endswith(b"p=1") else TWO
        return httpx2.Response(200, stream=httpx2.ByteStream(body.encode()))

    def factory(self):
        return httpx2.MockTransport(self.handle)

    async def test_page_limits_span_the_call(self):
        for delta in (0, -1):
            self.requests.clear()
            with patch("facetsieve.runtime.MAX_BYTES", len(ONE) + len(TWO) + delta):
                result = await Admission().execute(self.core, {}, self.factory)
                if delta:
                    self.assertEqual(result, error("UPSTREAM_ERROR"))
                else:
                    self.assertEqual(text(result), EXPECT)
                self.assertEqual(len(self.requests), 2)
        loop = asyncio.get_running_loop()
        now = loop.time()
        respond = self.handle

        def timed(request):
            nonlocal now
            now += 6
            return respond(request)

        with patch.object(loop, "time", lambda: now):
            result = await Admission().execute(self.core, {}, lambda: httpx2.MockTransport(timed))
        self.assertEqual(result, error("UPSTREAM_ERROR"))

    async def test_fastmcp_structured_and_metrics(self):
        for embedding in (False, True):
            self.requests.clear()
            metrics = []

            def observe(metric):
                metrics.append(metric)
                raise RuntimeError("telemetry failed")

            if embedding:
                host = FastMCP("existing")
                await register_tools(host, json.dumps(PAGED), ENV, transport_factory=self.factory,
                                     on_metric=observe)
            else:
                host = create_server(json.dumps(PAGED), ENV, transport_factory=self.factory, on_metric=observe)
            async with Client(host) as client:
                reply = await client.call_tool_mcp("prices", {})
                self.assertFalse(reply.is_error)
                self.assertEqual(reply.content[0].text, EXPECT)
                self.assertEqual(reply.structured_content, {"items": json.loads(EXPECT)})
                bad = await client.call_tool_mcp("prices", {"extra": 1})
                self.assertTrue(bad.is_error)
                self.assertIsNone(bad.structured_content)
            self.assertEqual(len(self.requests), 2)
            self.assertTrue(all(r.headers["X-API-Key"] == "example.test" for r in self.requests))
            self.assertEqual([m["outcome"] for m in metrics], ["success", "error"])
            self.assertEqual(metrics[0]["outputBytes"], 2 * len(EXPECT) + 10)
            self.assertEqual(set(metrics[0]), {"durationMs", "outcome", "outputBytes"})

"""Controlled transports only. No test requires DNS or network access."""
import asyncio
import gzip
import json
import unittest
from unittest.mock import patch

import httpx2

from facetsieve import load_manifest
from facetsieve.runtime import Admission, MAX_BYTES, native_transport

POLICY = json.dumps({
    "facetVersion": "1.0",
    "name": "status",
    "description": "Project one status.",
    "inputSchema": {"type": "object", "properties": {}, "required": [],
                    "additionalProperties": False},
    "request": {"method": "GET", "url": "https://api.example/items?z=%2f&a=1",
                "bearerTokenEnv": "TOKEN"},
    "view": {"fields": {"status": "/status"}, "maxBytes": 256},
})
TOKEN = "sample.token"
CORE = load_manifest(POLICY, {"TOKEN": TOKEN})
OK = b'{"status":"ok"}'


class Chunks(httpx2.AsyncByteStream):
    def __init__(self, *chunks, stall=False):
        self.chunks = chunks
        self.stall = stall
        self.reads = 0
        self.closed = False

    async def __aiter__(self):
        for chunk in self.chunks:
            self.reads += 1
            yield chunk
        if self.stall:
            await asyncio.Event().wait()

    async def aclose(self):
        self.closed = True


def response(stream, status=200, **headers):
    return httpx2.Response(status, stream=stream, headers=headers)


class RuntimeTests(unittest.IsolatedAsyncioTestCase):
    async def invoke(self, reply):
        requests = []

        def handle(request):
            requests.append(request)
            return reply

        result = await Admission().execute(CORE, {}, lambda: httpx2.MockTransport(handle))
        self.assertEqual(len(requests), 1)
        self.assertEqual(str(requests[0].url), "https://api.example/items?z=%2f&a=1")
        self.assertEqual(requests[0].method, "GET")
        self.assertEqual(requests[0].headers["Authorization"], "Bearer " + TOKEN)
        self.assertEqual(requests[0].headers["User-Agent"], "FacetSieve-Python")
        self.assertEqual(requests[0].headers["Accept-Encoding"], "gzip, identity")
        self.assertNotIn("cookie", requests[0].headers)
        self.assertTrue(reply.stream.closed)
        return result["content"][0]["text"]

    async def test_no_proxy_or_retry(self):
        with patch("httpx2.AsyncHTTPTransport") as constructor:
            native_transport()
        constructor.assert_called_once_with(trust_env=False, retries=0)

    async def test_status_rejection_closes_before_first_body_read(self):
        for status in (301, 307, 404, 500):
            stream = Chunks(OK)
            result = await self.invoke(response(stream, status, Location="https://elsewhere.example/"))
            self.assertEqual(result, '{"error":"UPSTREAM_ERROR"}')
            self.assertEqual(stream.reads, 0)

    async def test_decoded_and_utf8_limits(self):
        padding = b' ' * (MAX_BYTES - len(OK))
        self.assertEqual(await self.invoke(response(Chunks(OK, padding))), OK.decode())
        stream = Chunks(OK, padding, b' ', b'never-read')
        self.assertEqual(await self.invoke(response(stream)), '{"error":"UPSTREAM_ERROR"}')
        self.assertEqual(stream.reads, 3)
        # U+FFFD contributes three UTF-8 bytes after replacing each invalid octet.
        stream = Chunks(b'{"status":"' + b'\xff' * (MAX_BYTES // 2) + b'"}')
        self.assertEqual(await self.invoke(response(stream)), '{"error":"UPSTREAM_ERROR"}')

    async def test_gzip_expansion_and_corruption(self):
        compressed = gzip.compress(OK + b' ' * (MAX_BYTES - len(OK)))
        headers = {"Content-Encoding": "gzip"}
        self.assertEqual(await self.invoke(response(Chunks(compressed[:3], compressed[3:]), **headers)),
                         OK.decode())
        for raw in (gzip.compress(b' ' * (MAX_BYTES + 1)), compressed[:-1], b"wrong", compressed + b"x"):
            result = await self.invoke(response(Chunks(raw), **headers))
            self.assertEqual(result, '{"error":"UPSTREAM_ERROR"}')
        self.assertEqual(await self.invoke(response(Chunks(OK), **{"Content-Encoding": "unsupported"})),
                         '{"error":"UPSTREAM_ERROR"}')

    async def test_malformed_response_and_bom(self):
        self.assertEqual(await self.invoke(response(Chunks(b'\xef', b'\xbb\xbf' + OK))), OK.decode())
        self.assertEqual(await self.invoke(response(Chunks(b'{'))), '{"error":"INVALID_RESPONSE"}')

    async def test_deadline_for_headers_and_body(self):
        async def never(_):
            await asyncio.Event().wait()

        stream = Chunks(OK, stall=True)
        with patch("facetsieve.runtime.DEADLINE", 0.03):
            result = await Admission().execute(CORE, {}, lambda: httpx2.MockTransport(never))
            self.assertEqual(result["content"][0]["text"], '{"error":"UPSTREAM_ERROR"}')
            self.assertEqual(await self.invoke(response(stream)), '{"error":"UPSTREAM_ERROR"}')

    async def test_deadline_without_yielding_control(self):
        # Advance the clock without suspending the task. The timeout callback
        # cannot run while an async iterator keeps supplying buffered chunks.
        loop = asyncio.get_running_loop()
        now = loop.time()

        class Buffered(Chunks):
            async def __aiter__(self):
                nonlocal now
                async for chunk in super().__aiter__():
                    now += 6
                    yield chunk

        stream = Buffered(b" ", b" ", OK)
        with patch.object(loop, "time", lambda: now):
            self.assertEqual(await self.invoke(response(stream)), '{"error":"UPSTREAM_ERROR"}')
        self.assertEqual(stream.reads, 2)

    async def test_deadline_includes_transport_cleanup(self):
        loop = asyncio.get_running_loop()
        now = loop.time()

        class SlowClose(httpx2.MockTransport):
            async def __aexit__(self, *args):
                nonlocal now
                await super().__aexit__(*args)
                now += 11

        stream = Chunks(OK)
        with patch.object(loop, "time", lambda: now):
            result = await Admission().execute(CORE, {}, lambda: SlowClose(lambda _: response(stream)))
        self.assertTrue(stream.closed)
        self.assertEqual(result["content"][0]["text"], '{"error":"UPSTREAM_ERROR"}')

    async def test_cancellation_releases_slot_and_busy_precedes_validation(self):
        admission = Admission()
        ready = asyncio.Event()
        started = 0

        async def wait(_):
            nonlocal started
            started += 1
            if started == 4:
                ready.set()
            await asyncio.Event().wait()

        tasks = [asyncio.create_task(admission.execute(CORE, {}, lambda: httpx2.MockTransport(wait)))
                 for _ in range(4)]
        try:
            await asyncio.wait_for(ready.wait(), 2)
            result = await admission.execute(CORE, {"unknown": True})
            self.assertEqual(result["content"][0]["text"], '{"error":"BUSY"}')
        finally:
            for task in tasks:
                task.cancel()
            results = await asyncio.gather(*tasks, return_exceptions=True)
        self.assertTrue(all(isinstance(item, asyncio.CancelledError) for item in results))
        result = await admission.execute(CORE, {"unknown": True})
        self.assertEqual(result["content"][0]["text"], '{"error":"INVALID_INPUT"}')

    async def test_rolling_window_and_no_charge_for_busy(self):
        now = 0
        admission = Admission(clock=lambda: now)
        for _ in range(60):
            result = await admission.execute(CORE, {"extra": 0})
            self.assertEqual(result["content"][0]["text"], '{"error":"INVALID_INPUT"}')
        now = 59.99
        result = await admission.execute(CORE, {"extra": 0})
        self.assertEqual(result["content"][0]["text"], '{"error":"BUSY"}')
        now = 60
        for _ in range(60):
            result = await admission.execute(CORE, {"extra": 0})
            self.assertEqual(result["content"][0]["text"], '{"error":"INVALID_INPUT"}')

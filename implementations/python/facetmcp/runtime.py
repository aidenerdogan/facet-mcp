"""Admission and bounded GET execution for the FastMCP adapter."""
import asyncio
from collections import deque
from contextlib import aclosing
import json
from threading import Lock
import time
import zlib

import httpx2

from facetmcp_core import Core, decode_response, _failure

MAX_BYTES = 2_097_152
DEADLINE = 10
MAX_ACTIVE = 4
MAX_PER_MINUTE = 60


def native_transport():
    # One private connection pool per call. No shared cookies, redirects,
    # environment proxies, retries, or client-side request URL logging.
    return httpx2.AsyncHTTPTransport(trust_env=False, retries=0)


def _check_deadline(deadline: float):
    # An immediately ready awaitable need not yield to asyncio's timer.
    if asyncio.get_running_loop().time() >= deadline:
        raise TimeoutError


async def _body(response: httpx2.Response, deadline: float) -> str:
    _check_deadline(deadline)
    if not 200 <= response.status_code < 300:
        raise ValueError
    encoding = response.headers.get("content-encoding", "identity").strip().lower()
    if encoding not in ("identity", "gzip"):
        raise ValueError
    decoder = zlib.decompressobj(16 + zlib.MAX_WBITS) if encoding == "gzip" else None
    body = bytearray()
    async with aclosing(response.aiter_raw()) as stream:
        async for chunk in stream:
            _check_deadline(deadline)
            remaining = MAX_BYTES - len(body)
            if decoder is not None:
                # Bound expansion in the decoder, before allocating the output.
                chunk = decoder.decompress(chunk, remaining + 1)
                if decoder.unused_data or decoder.unconsumed_tail:
                    raise ValueError
            if len(chunk) > remaining:
                raise ValueError
            body.extend(chunk)
    if decoder is not None and not decoder.eof:
        raise ValueError
    _check_deadline(deadline)
    text = decode_response(bytes(body))
    if len(text.encode("utf-8")) > MAX_BYTES:
        raise ValueError
    return text


async def fetch(request, transport_factory):
    """One absolute timeout spans connection, headers, body and cleanup."""
    deadline = asyncio.get_running_loop().time() + DEADLINE
    async with asyncio.timeout_at(deadline):
        outgoing = httpx2.Request(
            "GET", request["url"],
            headers={**request["headers"], "Accept-Encoding": "gzip, identity",
                     "User-Agent": "FacetMCP-Python"},
        )
        async with transport_factory() as transport:
            _check_deadline(deadline)
            # Direct transport dispatch never follows a Location header.
            response = await transport.handle_async_request(outgoing)
            async with aclosing(response):
                body = await _body(response, deadline)
    _check_deadline(deadline)
    return body


class Admission:
    """One shared rolling window per FastMCP server, including invalid calls."""

    def __init__(self, clock=time.monotonic):
        self._clock = clock
        self._active = 0
        self._starts = deque()
        self._lock = Lock()

    def _enter(self):
        with self._lock:
            now = self._clock()
            while self._starts and self._starts[0] <= now - 60:
                self._starts.popleft()
            if self._active >= MAX_ACTIVE or len(self._starts) >= MAX_PER_MINUTE:
                return False
            self._starts.append(now)
            self._active += 1
            return True

    async def execute(self, core: Core, arguments, transport_factory=native_transport):
        if not self._enter():
            return _failure("BUSY")
        try:
            try:
                text = json.dumps(arguments, allow_nan=False, separators=(",", ":"))
            except (TypeError, ValueError, OverflowError, RecursionError):
                return _failure("INVALID_INPUT")
            request = core.build_request(text)
            if "error" in request:
                return _failure("INVALID_INPUT")
            try:
                body = await fetch(request, transport_factory)
            except Exception:
                # Cancellation is a BaseException and propagates to the SDK.
                return _failure("UPSTREAM_ERROR")
            return core.execute(text, body)
        finally:
            with self._lock:
                self._active -= 1

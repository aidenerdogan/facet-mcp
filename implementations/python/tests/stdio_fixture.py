"""Test-only stdio child. Replace transport dispatch below the installed CLI."""
import gzip
import os
from pathlib import Path
import sys
from unittest.mock import patch

import httpx2
from facetsieve.cli import main


async def respond(self, request):
    # Only count invocations. Never persist private request definitions.
    if path := os.environ.get("FIXTURE_COUNTER"):
        with Path(path).open("ab") as counter:
            counter.write(b"1")
    if request.method != "GET" or request.headers["User-Agent"] != "FacetSieve-Python":
        raise AssertionError
    path = request.url.raw_path
    token = request.headers.get("Authorization")
    if path == b"/items?limit=2&q=a%20%26%2F" and token == "Bearer example.test":
        body = b'[{"v":2,"private":"UPSTREAM_SENTINEL"},{"v":1}]'
    elif path == b"/items?limit=1" and token == "Bearer example.test":
        body = b'[{"v":1},{"v":"TYPE_SENTINEL"}]'
    elif path == b"/lookup" and token is None:
        body = b'{"v":"public","private":"UPSTREAM_SENTINEL"}'
    elif path in (b"/orders?p=1", b"/orders?p=2") and request.headers.get("X-API-Key") == "example.test":
        if token is not None:
            raise AssertionError
        if path.endswith(b"1"):
            body = b'{"rows":[{"price":19.9900,"cost":"PRIVATE"}],"more":true}'
        else:
            body = b'{"rows":[{"price":0.123456789012345678901,"tax":"PRIVATE"}],"more":false}'
    elif path == b"/items?limit=3":
        raise RuntimeError("TRANSPORT_SENTINEL")
    else:
        raise AssertionError
    return httpx2.Response(200, headers={"Content-Encoding": "gzip"},
                           stream=httpx2.ByteStream(gzip.compress(body)))


with patch.object(httpx2.AsyncHTTPTransport, "handle_async_request", respond):
    sys.exit(main())

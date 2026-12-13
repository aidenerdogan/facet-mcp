"""Standalone stdio entry point. Keep diagnostics independent of private data."""
from contextlib import redirect_stderr
from hashlib import sha256
import logging
import os
from pathlib import Path
import sys


def main():
    if sys.argv[1:] in (["-h"], ["--help"]):
        print("Usage: facetsieve-python serve MANIFEST.json [--policy-sha256 DIGEST]")
        print("       facetsieve-python digest FILE")
        return 0
    try:
        if len(sys.argv) == 3 and sys.argv[1] == "digest":
            print(sha256(Path(sys.argv[2]).read_bytes()).hexdigest())
            return 0
        if len(sys.argv) < 3 or sys.argv[1] != "serve":
            raise ValueError
        flags = sys.argv[3:]
        if len(flags) == 1 and flags[0].startswith("--policy-sha256="):
            flags = flags[0].split("=", 1)
        if flags and (len(flags) != 2 or flags[0] != "--policy-sha256"):
            raise ValueError
        raw = Path(sys.argv[2]).read_bytes()
        if flags and sha256(raw).hexdigest() != flags[1]:
            raise ValueError
        # Decode the exact bytes verified above. No second file lookup.
        text = raw.decode("utf-8")
        # The SDK and transport can log raw requests. Silence only this process,
        # leaving an embedding application's logging policy under its control.
        logging.disable(logging.CRITICAL)
        with open(os.devnull, "w") as sink, redirect_stderr(sink):
            from .server import create_server
            server = create_server(text, dict(os.environ))
            server.run(transport="stdio", show_banner=False)
    except KeyboardInterrupt:
        return 0
    except Exception:
        print("STARTUP_ERROR", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

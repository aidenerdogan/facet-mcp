"""Standalone stdio entry point. Keep diagnostics independent of private data."""
from contextlib import redirect_stderr
import logging
import os
from pathlib import Path
import sys


def main():
    if sys.argv[1:] in (["-h"], ["--help"]):
        print("Usage: facet-mcp-python serve MANIFEST.json")
        return 0
    try:
        if len(sys.argv) != 3 or sys.argv[1] != "serve":
            raise ValueError
        text = Path(sys.argv[2]).read_bytes().decode("utf-8")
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

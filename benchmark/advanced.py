"""Evaluate synthetic 1.1 cases with the standard-library Python core only."""
import json
from pathlib import Path
import platform
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "implementations" / "python"))
from facetsieve_core import ManifestError, load_manifest


def evaluate(case):
    try:
        core = load_manifest(case["manifest"], case["environment"])
    except ManifestError:
        return {"error": "INVALID_MANIFEST"}
    args = case["input"]
    pages = case["pages"]
    result = core.execute_pages(args, pages)
    value = {"request": core.build_request(args), "result": result}
    if not result["isError"]:
        # Also exercise the simulated transport and every request in sequence.
        requests = []

        class Response:
            status = 200

            def read_body(self):
                return pages[len(requests) - 1].encode("utf-8")

        def transport(request, redirect):
            if redirect != "error":
                raise AssertionError("unexpected redirect policy")
            requests.append(request)
            return Response()

        if core.execute_http(args, transport) != result:
            raise AssertionError("simulated response differs from offline result")
        value["requests"] = requests
    return value


if __name__ == "__main__":
    results = []
    for fixture in json.loads(sys.stdin.buffer.read().decode("utf-8")):
        try:
            results.append(evaluate(fixture))
        except Exception:
            print("Python failure in", fixture["id"], file=sys.stderr)
            raise
    json.dump({"python": platform.python_version(), "results": results}, sys.stdout, ensure_ascii=True)

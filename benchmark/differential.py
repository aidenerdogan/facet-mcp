"""Evaluate synthetic cases with the Python standard-library implementation."""
import json
from pathlib import Path
import platform
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "implementations" / "python"))
from facetsieve_core import ManifestError, load_manifest


def evaluate(case):
    try:
        tool = load_manifest(case["manifest"])
    except ManifestError:
        return {"error": "INVALID_MANIFEST"}
    result = tool.execute(case["input"], case["response"])
    return {
        "descriptor": tool.describe_tool(),
        "request": tool.build_request(case["input"]),
        "result": result,
        "bytes": len(result["content"][0]["text"].encode("utf-8")),
    }


if __name__ == "__main__":
    results = []
    for case in json.loads(sys.stdin.buffer.read().decode("utf-8")):
        try:
            results.append(evaluate(case))
        except Exception:
            print("Python failure in", case["id"], file=sys.stderr)
            raise
    json.dump({"python": platform.python_version(), "results": results}, sys.stdout, ensure_ascii=True)

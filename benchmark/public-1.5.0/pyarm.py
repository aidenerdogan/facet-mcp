import json, sys, time, platform, importlib.metadata, hashlib
from facetsieve_core import load_manifest
def run():
    payload=json.load(sys.stdin)
    assert importlib.metadata.version("facetsieve")=="1.5.0"
    c=load_manifest(payload["policy"], {})
    def once():
        return c.execute(payload["input"],payload["body"])
    expected=once()
    for _ in range(8):
        assert once()==expected
    samples=[]
    for _ in range(45):
        start=time.perf_counter_ns()
        actual=once()
        samples.append((time.perf_counter_ns()-start)/1000)
        assert actual==expected
    return dict(python=platform.python_version(), error=expected["isError"], sha=hashlib.sha256(expected["content"][0]["text"].encode()).hexdigest(),samples=samples)
try:
    print(json.dumps(run()))
except Exception:
    sys.exit(1)

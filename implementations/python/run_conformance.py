"""Offline portable corpus runner. Expected values are read, never rewritten."""
import sys
sys.dont_write_bytecode = True

import base64
from copy import deepcopy
import json
from pathlib import Path
import platform
import re

from facetsieve_core import ManifestError, load_manifest, load_tools


class CorpusFailure(Exception):
    pass


def check(condition, message):
    if not condition:
        raise CorpusFailure(message)


def fields(value, names, path):
    check(type(value) is dict and set(value) == set(names), path + ": unexpected or missing fields")


def equal(actual, expected, path="expected"):
    """JSON structural equality, with strings exact and booleans not numbers."""
    numeric = (int, float)
    if type(actual) in numeric and type(expected) in numeric:
        check(actual == expected, path + ": numeric mismatch")
        return
    check(type(actual) is type(expected), path + ": type mismatch")
    if type(expected) is dict:
        check(actual.keys() == expected.keys(), path + ": field mismatch")
        for name in expected:
            equal(actual[name], expected[name], path + "." + name)
    elif type(expected) is list:
        check(len(actual) == len(expected), path + ": length mismatch")
        for index, (a, b) in enumerate(zip(actual, expected)):
            equal(a, b, path + "[" + str(index) + "]")
    else:
        check(actual == expected, path + ": value mismatch")


class Simulation:
    def __init__(self, response=None):
        self.response = response
        self.requests = []
        self.body_reads = 0

    def transport(self, request, *, redirect):
        check(redirect == "error", "transport: redirect must be error")
        self.requests.append(deepcopy(request))
        check(self.response is not None, "transport: no response configured")
        simulation = self

        class Response:
            @property
            def status(self):
                return simulation.response["status"]

            @property
            def redirected(self):
                return simulation.response["redirected"]

            def read_body(self):
                simulation.body_reads += 1
                body = simulation.response["body"]
                if body["encoding"] == "json-text":
                    return body["text"].encode("utf-8")
                return base64.b64decode(body["base64"], validate=True)

        return Response()


def validate_case(case):
    fields(case, ("id", "specSections", "phase", "purpose", "inputs", "expected"), "case")
    check(type(case["id"]) is str and re.fullmatch(r"[a-z][a-z0-9.-]*", case["id"]), "case ID")
    check(type(case["purpose"]) is str and bool(case["purpose"]), "purpose")
    sections = case["specSections"]
    check(type(sections) is list and bool(sections), "specSections")
    check(all(type(s) is str and re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", s) for s in sections), "section reference")
    check(len(set(sections)) == len(sections), "duplicate section reference")
    phase = case["phase"]
    check(phase in ("manifest", "request", "execution"), "unknown phase")
    required = ["manifestJSON", "environment"]
    if phase != "manifest":
        required.append("inputJSON")
    if phase == "execution":
        required.append("response")
    inputs, expected = case["inputs"], case["expected"]
    fields(inputs, required, "inputs")
    check(type(inputs["manifestJSON"]) is str, "manifestJSON must be text")
    check(type(inputs["environment"]) is dict and all(type(v) is str for v in inputs["environment"].values()), "environment map")
    if phase != "manifest":
        check(type(inputs["inputJSON"]) is str, "inputJSON must be text")
    if phase == "manifest":
        check(type(expected) is dict, "expected must be an object")
        fields(expected, ("error" if "error" in expected else "descriptor", "requestCount"), "expected")
    elif phase == "request":
        fields(expected, ("request", "requestCount"), "expected")
    else:
        fields(expected, ("result", "contentBytes", "requestCount", "bodyReadCount", "requests"), "expected")
        response = inputs["response"]
        fields(response, ("status", "redirected", "contentType", "body"), "response")
        check(type(response["status"]) is int, "response.status")
        check(type(response["redirected"]) is bool, "response.redirected")
        check(type(response["contentType"]) is str, "response.contentType")
        body = response["body"]
        check(type(body) is dict, "response.body")
        if body.get("encoding") == "json-text":
            fields(body, ("encoding", "text"), "response.body")
            check(type(body["text"]) is str, "response.body.text")
        else:
            fields(body, ("encoding", "base64"), "response.body")
            check(body["encoding"] == "base64" and type(body["base64"]) is str, "body encoding")
            decoded = base64.b64decode(body["base64"], validate=True)
            check(base64.b64encode(decoded).decode("ascii") == body["base64"], "noncanonical base64")


def run_case(case):
    validate_case(case)
    inputs = case["inputs"]
    simulation = Simulation(inputs.get("response"))
    try:
        core = load_manifest(inputs["manifestJSON"], inputs["environment"])
    except ManifestError as error:
        check(case["phase"] == "manifest", "unexpected manifest rejection")
        actual = {"error": str(error), "requestCount": len(simulation.requests)}
    else:
        if case["phase"] == "manifest":
            actual = {"descriptor": core.describe_tool(), "requestCount": len(simulation.requests)}
        elif case["phase"] == "request":
            actual = {"request": core.build_request(inputs["inputJSON"]), "requestCount": len(simulation.requests)}
        else:
            result = core.execute_http(inputs["inputJSON"], simulation.transport)
            actual = {"result": result,
                      "contentBytes": len(result["content"][0]["text"].encode("utf-8")),
                      "requestCount": len(simulation.requests),
                      "bodyReadCount": simulation.body_reads,
                      "requests": simulation.requests}
    equal(actual, case["expected"])


def expect_rejection(loader, text, environment):
    try:
        loader(text, environment)
    except ManifestError as error:
        equal(str(error), "INVALID_MANIFEST")
    else:
        raise CorpusFailure("expected manifest rejection")


def run_v1_case(case, manifests):
    expected = case["expected"]
    names = ["id", "manifest", "environment", "expected"]
    if "request" in expected:
        names.extend(["tool", "inputJSON", "responseJSON"])
    fields(case, names, "case")
    text = manifests[case["manifest"]]
    check(type(case["environment"]) is dict and all(type(v) is str for v in case["environment"].values()),
          "environment map")
    environment = case["environment"].copy()
    if "error" in expected:
        equal(expected, {"error": "INVALID_MANIFEST"})
        expect_rejection(load_tools, text, environment)
        expect_rejection(load_manifest, text, environment)
        return

    tools = load_tools(text, environment)
    environment.clear()  # The loaded policy must retain its credential snapshot.
    if "descriptors" in expected:
        fields(expected, ("descriptors", "single"), "expected")
        equal([core.describe_tool() for core in tools], expected["descriptors"])
        check(type(expected["single"]) is bool, "single")
        if expected["single"]:
            core = load_manifest(text, case["environment"])
            equal([core.describe_tool()], expected["descriptors"])
        else:
            expect_rejection(load_manifest, text, case["environment"])
        return

    check(type(case["inputJSON"]) is str and type(case["responseJSON"]) is str, "JSON text")
    matches = [tool for tool in tools if tool.describe_tool()["name"] == case["tool"]]
    check(len(matches) == 1, "unknown or ambiguous tool name")
    request = matches[0].build_request(case["inputJSON"])
    result = matches[0].execute(case["inputJSON"], case["responseJSON"])
    equal({"request": request, "result": result,
           "contentBytes": len(result["content"][0]["text"].encode("utf-8"))}, expected)


def run_cases(cases, run):
    check(type(cases) is list and bool(cases), "cases must be a nonempty array")
    identifiers = [c["id"] for c in cases]
    check(all(re.fullmatch(r"[a-z][a-z0-9.-]*", name) for name in identifiers), "case ID")
    check(len(set(identifiers)) == len(identifiers), "duplicate case ID")
    failures = 0
    for case in cases:
        try:
            run(case)
        except Exception as error:
            failures += 1
            # Assertion paths only; do not print raw input, result values or stacks.
            detail = str(error) if isinstance(error, CorpusFailure) else type(error).__name__
            print("FAIL " + case["id"] + ": " + detail)
        else:
            print("PASS " + case["id"])
    print(f"RESULT: {len(identifiers) - failures} passed, {failures} failed, {len(identifiers)} total")
    return 1 if failures else 0


def main():
    location = Path(__file__).resolve().parents[2] / "conformance"
    print("Python " + platform.python_version())
    legacy = json.loads((location / "core-v0.1.json").read_text(encoding="utf-8"))
    fields(legacy, ("corpusVersion", "facetVersion", "cases"), "corpus")
    check(legacy["corpusVersion"] == "1" and legacy["facetVersion"] == "0.1", "unsupported corpus version")
    print("core-v0.1")
    legacy_status = run_cases(legacy["cases"], run_case)

    corpus = json.loads((location / "core-v1.json").read_text(encoding="utf-8"))
    fields(corpus, ("corpusVersion", "facetVersion", "manifests", "cases"), "corpus")
    check(corpus["corpusVersion"] == "2" and corpus["facetVersion"] == "1.0", "unsupported corpus version")
    manifests = corpus["manifests"]
    check(type(manifests) is dict and all(type(v) is str for v in manifests.values()), "manifest text")
    check(set(manifests) == {case["manifest"] for case in corpus["cases"]}, "unmatched manifest reference")
    print("core-v1")
    v1_status = run_cases(corpus["cases"], lambda case: run_v1_case(case, manifests))
    return legacy_status or v1_status


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (CorpusFailure, ValueError, KeyError, TypeError, OSError):
        print("CORPUS_ERROR", file=sys.stderr)
        sys.exit(1)

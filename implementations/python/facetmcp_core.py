"""Experimental offline core derived from SPEC.md; standard library only.

No networking, MCP protocol implementation, or reference-runtime imports.
"""
from copy import deepcopy
from dataclasses import dataclass
from decimal import Decimal, localcontext, ROUND_HALF_EVEN
import ipaddress
import json
import math
import re
from urllib.parse import quote, urlsplit

SAFE_INTEGER = 9007199254740991
IDENTIFIER = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
TOOL_NAME = re.compile(r"[A-Za-z0-9_](?:[A-Za-z0-9_.-]{0,126}[A-Za-z0-9_])?")
RESERVED = frozenset((
    "constructor", "__defineGetter__", "__defineSetter__", "hasOwnProperty",
    "__lookupGetter__", "__lookupSetter__", "isPrototypeOf", "propertyIsEnumerable",
    "toString", "valueOf", "__proto__", "toLocaleString",
))
ABSENT = object()


class ManifestError(ValueError):
    def __init__(self):
        super().__init__("INVALID_MANIFEST")


def _require(condition):
    if not condition:
        raise ValueError("Invalid data")


def _unicode(text):
    """Coalesce surrogate pairs, retaining isolated units for JSON string output."""
    return text.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "surrogatepass")


def _pairs(pairs):
    result = {}
    for key, value in pairs:
        key = _unicode(key)
        _require(key not in result)
        result[key] = value
    return result


def _number(token):
    value = float(token)
    _require(math.isfinite(value))
    return value


def _constant(_token):
    raise ValueError("Non-JSON constant")


def parse_json(text):
    """Reject duplicates, malformed JSON and every non-finite parsed number."""
    _require(type(text) is str)
    value = json.loads(text, object_pairs_hook=_pairs, parse_int=_number,
                       parse_float=_number, parse_constant=_constant)

    def strings(item):
        if type(item) is str:
            return _unicode(item)
        if type(item) is list:
            return [strings(v) for v in item]
        if type(item) is dict:
            return {k: strings(v) for k, v in item.items()}
        return item
    return strings(value)


def _shape(value, required, optional=()):
    _require(type(value) is dict)
    _require(set(required) <= value.keys() <= set(required) | set(optional))


def _integer(value):
    return (type(value) in (int, float) and math.isfinite(value)
            and value == math.trunc(value) and abs(value) <= SAFE_INTEGER)


def _has_surrogate(text):
    return any(0xD800 <= ord(c) <= 0xDFFF for c in text)


def _pointer(text):
    _require(type(text) is str and text.startswith("/"))
    _require(re.search(r"~(?![01])", text) is None)
    return tuple(part.replace("~1", "/").replace("~0", "~") for part in text[1:].split("/"))


def _url_parts(url, names):
    _require(type(url) is str and not _has_surrogate(url))
    whitespace = {0x20, 0xA0, 0x1680, *range(0x2000, 0x200B),
                  0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF}
    _require(not any(ord(c) <= 0x1F or 0x7F <= ord(c) <= 0x9F
                     or ord(c) in whitespace or c in "\\#" for c in url))
    match = re.fullmatch(r"https://([^/?]+)(/[^?]*)(\?.*)?", url)
    _require(match is not None)
    authority, path, query = match.groups()
    query = query or ""
    _require(not any(c in authority + query for c in "{}"))
    parsed = urlsplit(url)
    _require(parsed.scheme == "https" and bool(parsed.hostname))
    _require(not parsed.username and not parsed.password)
    _require(parsed.port is None or 0 <= parsed.port <= 65535)
    # stdlib parsing handles the ordinary host/port forms in this experiment.
    # Full WHATWG/IDNA equivalence is not asserted; see PORTABILITY.md.
    host = parsed.hostname
    if ":" in host:
        ipaddress.IPv6Address(host)
    else:
        _require(not any(c in host for c in "%<>^|"))
        host.encode("idna")
    segments = path.split("/")
    used = set()
    for segment in segments:
        _require(re.sub(r"%2e", ".", segment, flags=re.IGNORECASE) not in (".", ".."))
        if "{" in segment or "}" in segment:
            placeholder = re.fullmatch(r"\{([A-Za-z_][A-Za-z0-9_]*)\}", segment)
            _require(placeholder is not None)
            used.add(placeholder.group(1))
    _require(used == set(names))
    return authority, tuple(segments), query


def _key_order(key):
    if re.fullmatch(r"0|[1-9][0-9]*", key) and len(key) <= 10 and int(key) <= 4294967294:
        return (0, int(key))
    return (1, key.encode("utf-16-be", "surrogatepass"))


def _quoted(text):
    encoded = json.dumps(_unicode(text), ensure_ascii=False)
    return "".join("\\u%04x" % ord(c) if 0xD800 <= ord(c) <= 0xDFFF else c
                   for c in encoded)


def _decimal_number(value):
    """Find a shortest round-tripping decimal, then render canonical thresholds.

    An independent decimal search, not Python json.dumps' float spelling.
    Exhaustive binary64 equivalence is outside the small corpus evidence.
    """
    value = float(value)
    _require(math.isfinite(value))
    if value == 0:
        return "0"
    sign = "-" if value < 0 else ""
    value = abs(value)
    with localcontext() as context:
        context.prec = 1100
        exact = Decimal.from_float(value)
        for digits in range(1, 18):
            quantum = Decimal(1).scaleb(exact.adjusted() - digits + 1)
            candidate = exact.quantize(quantum, rounding=ROUND_HALF_EVEN)
            if float(candidate) == value:
                break
        else:
            raise ValueError("No round-tripping decimal")
        parts = candidate.normalize().as_tuple()
    coefficient = "".join(str(d) for d in parts.digits)
    point = len(coefficient) + parts.exponent
    if 0 < point <= 21:
        body = (coefficient + "0" * (point - len(coefficient)) if point >= len(coefficient)
                else coefficient[:point] + "." + coefficient[point:])
    elif -6 < point <= 0:
        body = "0." + "0" * (-point) + coefficient
    else:
        exponent = point - 1
        body = coefficient[0] + ("." + coefficient[1:] if len(coefficient) > 1 else "")
        body += "e" + ("+" if exponent >= 0 else "-") + str(abs(exponent))
    return sign + body


def compact_view(view):
    def scalar(value):
        if value is None:
            return "null"
        if type(value) is bool:
            return "true" if value else "false"
        if type(value) is str:
            return _quoted(value)
        if type(value) in (int, float):
            return _decimal_number(value)
        raise ValueError("Non-scalar")
    return "{" + ",".join(_quoted(k) + ":" + scalar(view[k])
                          for k in sorted(view, key=_key_order)) + "}"


def decode_response(body):
    _require(type(body) is bytes)
    return body.decode("utf-8-sig", errors="replace")


def _result(text, error=False):
    return {"resultType": "complete", "isError": error,
            "content": [{"type": "text", "text": text}]}


def _failure(code):
    return _result('{"error":"' + code + '"}', True)


@dataclass(frozen=True, repr=False)
class Core:
    """Loaded snapshot. Methods return fresh descriptors/requests/results."""
    _manifest: dict
    _authority: str
    _segments: tuple
    _query: str
    _fields: tuple
    _token: object

    def describe_tool(self):
        return deepcopy({k: self._manifest[k] for k in ("name", "description", "inputSchema")})

    def validate_input(self, input_json):
        try:
            arguments = parse_json(input_json)
            rules = self._manifest["inputSchema"]["properties"]
            _require(type(arguments) is dict and arguments.keys() == rules.keys())
            for name, rule in rules.items():
                value = arguments[name]
                if rule["type"] == "string":
                    _require(type(value) is str and not _has_surrogate(value))
                    _require(rule["minLength"] <= len(value) <= rule["maxLength"])
                    _require(value not in (".", ".."))
                else:
                    _require(_integer(value) and rule["minimum"] <= value <= rule["maximum"])
            return arguments
        except (ValueError, TypeError, OverflowError, RecursionError):
            return None

    def build_request(self, input_json):
        arguments = self.validate_input(input_json)
        if arguments is None:
            return {"error": "INVALID_INPUT"}
        segments = []
        for segment in self._segments:
            if segment.startswith("{"):
                value = arguments[segment[1:-1]]
                text = value if type(value) is str else str(int(value))
                segment = quote(text, safe="-._~", encoding="utf-8", errors="strict")
            segments.append(segment)
        headers = {"Accept": "application/json"}
        if self._token is not None:
            headers["Authorization"] = "Bearer " + self._token
        return {"method": "GET", "url": "https://" + self._authority + "/".join(segments) + self._query,
                "headers": headers}

    def _project(self, response_text):
        try:
            response = parse_json(response_text)
            _require(type(response) is dict)
        except (ValueError, TypeError, OverflowError, RecursionError):
            return _failure("INVALID_RESPONSE")
        view = {}
        for name, path in self._fields:
            selected = response
            for member in path:
                if type(selected) is not dict or member not in selected:
                    return _failure("VIEW_MISMATCH")
                selected = selected[member]
            if selected is not None and type(selected) not in (str, bool, int, float):
                return _failure("VIEW_MISMATCH")
            view[name] = selected
        text = compact_view(view)
        if len(text.encode("utf-8")) > self._manifest["view"]["maxBytes"]:
            return _failure("OUTPUT_TOO_LARGE")
        return _result(text)

    def execute(self, input_json, response_json):
        if self.validate_input(input_json) is None:
            return _failure("INVALID_INPUT")
        return self._project(response_json)

    def execute_http(self, input_json, transport):
        """transport(request, redirect='error') returns status/redirected/read_body.

        Only supplied callbacks are invoked; this module has no HTTP client.
        read_body returns bytes. Status and redirect are checked before reading.
        """
        request = self.build_request(input_json)
        if "error" in request:
            return _failure("INVALID_INPUT")
        try:
            response = transport(request, redirect="error")
            status = response.status
            if not _integer(status) or not 200 <= status < 300:
                return _failure("UPSTREAM_ERROR")
            redirected = getattr(response, "redirected", ABSENT)
            if redirected is not ABSENT and redirected is not False:
                return _failure("UPSTREAM_ERROR")
            body = response.read_body()
            if type(body) is not bytes:
                return _failure("UPSTREAM_ERROR")
            text = decode_response(body)
        except Exception:
            return _failure("UPSTREAM_ERROR")
        return self._project(text)


def load_manifest(manifest_json, environment=None):
    """Validate once, snapshot only the configured credential, never read os.environ."""
    try:
        manifest = parse_json(manifest_json)
        _shape(manifest, ("facetVersion", "name", "description", "inputSchema", "request", "view"))
        _require(manifest["facetVersion"] == "0.1")
        name = manifest["name"]
        _require(type(name) is str and TOOL_NAME.fullmatch(name) and name not in RESERVED)
        _require(type(manifest["description"]) is str)
        schema = manifest["inputSchema"]
        _shape(schema, ("type", "properties", "required", "additionalProperties"))
        _require(schema["type"] == "object" and schema["additionalProperties"] is False)
        rules, required = schema["properties"], schema["required"]
        _require(type(rules) is dict and type(required) is list)
        _require(all(type(k) is str and IDENTIFIER.fullmatch(k) for k in rules))
        _require(all(type(k) is str for k in required))
        _require(len(required) == len(set(required)) and set(required) == rules.keys())
        for rule in rules.values():
            _require(type(rule) is dict)
            if rule.get("type") == "string":
                _shape(rule, ("type", "minLength", "maxLength"))
                low, high = rule["minLength"], rule["maxLength"]
                _require(_integer(low) and _integer(high) and 0 <= low <= high)
            else:
                _shape(rule, ("type", "minimum", "maximum"))
                low, high = rule["minimum"], rule["maximum"]
                _require(rule["type"] == "integer" and _integer(low) and _integer(high) and low <= high)
        request = manifest["request"]
        _shape(request, ("method", "url"), ("bearerTokenEnv",))
        _require(request["method"] == "GET")
        authority, segments, query = _url_parts(request["url"], rules)
        token = None
        if "bearerTokenEnv" in request:
            key = request["bearerTokenEnv"]
            _require(type(key) is str and IDENTIFIER.fullmatch(key))
            _require(type(environment) is dict and key in environment)
            token = environment[key]
            _require(type(token) is str and re.fullmatch(r"[A-Za-z0-9._~+/\-]+=*", token))
        view = manifest["view"]
        _shape(view, ("fields", "maxBytes"))
        _require(type(view["fields"]) is dict and _integer(view["maxBytes"]) and view["maxBytes"] >= 256)
        fields = tuple((name, _pointer(path)) for name, path in view["fields"].items())
        return Core(manifest, authority, segments, query, fields, token)
    except Exception:
        raise ManifestError() from None

"""Portable FacetMCP v0.1 and v1.0 offline core. Standard library only.

No networking, MCP protocol implementation, or reference-runtime imports.
"""
from copy import deepcopy
from dataclasses import dataclass
import json
import math
import re
from typing import Optional
from urllib.parse import quote

SAFE_INTEGER = 9007199254740991
MAX_JSON_DEPTH = 128
IDENTIFIER = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
PLACEHOLDER = re.compile(r"\{([A-Za-z_][A-Za-z0-9_]*)\}")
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


def _check_depth(text, limit):
    """Bound the decoder's recursion before it enters any nested container."""
    depth = 0
    quoted = False
    escaped = False
    for char in text:
        if quoted:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                quoted = False
        elif char == '"':
            quoted = True
        elif char in "[{":
            depth += 1
            _require(depth <= limit)
        elif char in "]}":
            depth -= 1


def parse_json(text, max_depth=MAX_JSON_DEPTH):
    """Reject excessive nesting, duplicates, malformed JSON and non-finite numbers."""
    _require(type(text) is str)
    if max_depth is not None:
        _check_depth(text, max_depth)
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


def _url_parts(url):
    """Validate the v0.1 §3.4 grammar without normalizing static URL text."""
    _require(type(url) is str and all(33 <= ord(c) <= 126 for c in url))
    match = re.fullmatch(r"https://([^/]+)(/[^?]*)(\?.*)?", url)
    _require(match is not None)
    host, path, query = match.groups()
    query = query or ""
    labels = host.split(".")
    _require(len(host) <= 253 and len(labels) >= 2)
    _require(re.fullmatch(r"[a-z]{2,63}", labels[-1]))
    _require(all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
                 for label in labels[:-1]))
    _require(not any(label.startswith("xn--") for label in labels))
    unit = r"(?:[A-Za-z0-9._~!$&'()*+,;=:@-]|%[0-9A-Fa-f]{2})"
    _require(re.fullmatch("(?:" + unit + r"|[/?])*", query[1:]))
    segments = path.split("/")
    used = set()
    for segment in segments:
        _require(re.sub(r"%2e", ".", segment, flags=re.IGNORECASE) not in (".", ".."))
        placeholder = PLACEHOLDER.fullmatch(segment)
        if placeholder:
            used.add(placeholder.group(1))
        else:
            _require(re.fullmatch(unit + "*", segment))
    return host, tuple(segments), query, frozenset(used)


def _bindings(request, path_names, static_query, schema):
    """Every declared argument has a binding and every path argument is required."""
    query = request.get("query", {})
    _require(type(query) is dict and not (query and static_query))
    bindings = []
    for key, value in sorted(query.items()):
        _require(IDENTIFIER.fullmatch(key) and type(value) is str)
        placeholder = PLACEHOLDER.fullmatch(value)
        _require(placeholder)
        bindings.append((key, placeholder.group(1)))
    _require(path_names <= set(schema["required"]))
    _require(path_names | {arg for _, arg in bindings} == schema["properties"].keys())
    return tuple(bindings)


def _encoded(value):
    text = value if type(value) is str else str(int(value))
    return quote(text, safe="-._~", encoding="utf-8", errors="strict")


def _field(name, field, version):
    _require(IDENTIFIER.fullmatch(name))
    if type(field) is str:
        return name, _pointer(field), None
    _require(version == "1.0")
    _shape(field, ("pointer", "type"), ("nullable", "enum", "maxLength"))
    _require(field["type"] in ("string", "integer", "boolean"))
    _require(type(field.get("nullable", False)) is bool)
    if "enum" in field:
        options = field["enum"]
        _require(field["type"] == "string" and type(options) is list and options)
        _require(all(type(s) is str for s in options))
        field = dict(field, enum=frozenset(options))
        _require(len(field["enum"]) == len(options))
    if "maxLength" in field:
        limit = field["maxLength"]
        _require(field["type"] == "string" and _integer(limit) and limit >= 0)
    return name, _pointer(field["pointer"]), field


def _select(value, path):
    for member in path:
        _require(type(value) is dict and member in value)
        value = value[member]
    return value


def _check_scalar(value, rule):
    if value is None:
        _require(rule is None or rule.get("nullable", False))
    elif rule is None:
        _require(type(value) in (str, bool) or _integer(value))
    elif rule["type"] == "integer":
        _require(_integer(value))
    elif rule["type"] == "boolean":
        _require(type(value) is bool)
    else:
        _require(type(value) is str)
        _require("enum" not in rule or value in rule["enum"])
        _require("maxLength" not in rule or len(value) <= rule["maxLength"])


def _quoted(text):
    encoded = json.dumps(_unicode(text), ensure_ascii=False)
    # JSON requires escapes for isolated surrogate units in UTF-8 output.
    return encoded.encode("utf-8", "backslashreplace").decode("utf-8")


def _scalar(value):
    if value is None:
        return "null"
    if type(value) is bool:
        return "true" if value else "false"
    if type(value) is str:
        return _quoted(value)
    _require(_integer(value))
    return str(int(value))


def compact_view(view):
    """Serialize a flat v0.1 record without applying a policy or byte budget."""
    return "{" + ",".join(_quoted(k) + ":" + _scalar(view[k]) for k in sorted(view)) + "}"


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
    _static_query: str
    _path_names: frozenset
    _bindings: tuple
    _fields: tuple
    _list_path: Optional[tuple]
    _token: Optional[str]
    _max_depth: Optional[int]

    def describe_tool(self):
        return deepcopy({k: self._manifest[k] for k in ("name", "description", "inputSchema")})

    def validate_input(self, input_json):
        try:
            arguments = parse_json(input_json, self._max_depth)
            schema = self._manifest["inputSchema"]
            rules = schema["properties"]
            _require(type(arguments) is dict and set(schema["required"]) <= arguments.keys() <= rules.keys())
            for name, value in arguments.items():
                rule = rules[name]
                if rule["type"] == "string":
                    _require(type(value) is str and not _has_surrogate(value))
                    _require(rule["minLength"] <= len(value) <= rule["maxLength"])
                    _require(name not in self._path_names or value not in (".", ".."))
                else:
                    _require(_integer(value) and rule["minimum"] <= value <= rule["maximum"])
            return arguments
        except (ValueError, TypeError, OverflowError, RecursionError):
            return None

    def build_request(self, input_json):
        arguments = self.validate_input(input_json)
        if arguments is None:
            return {"error": "INVALID_INPUT"}
        encoded = {name: _encoded(value) for name, value in arguments.items()}
        path = "/".join(encoded[s[1:-1]] if s.startswith("{") else s for s in self._segments)
        pairs = [key + "=" + encoded[arg] for key, arg in self._bindings if arg in encoded]
        query = "?" + "&".join(pairs) if pairs else self._static_query
        headers = {"Accept": "application/json"}
        if self._token is not None:
            headers["Authorization"] = "Bearer " + self._token
        return {"method": "GET", "url": "https://" + self._authority + path + query,
                "headers": headers}

    def _project(self, response_text):
        many = self._list_path is not None
        try:
            response = parse_json(response_text, self._max_depth)
            _require(many or type(response) is dict)
        except (ValueError, TypeError, OverflowError, RecursionError):
            return _failure("INVALID_RESPONSE")

        view = self._manifest["view"]
        remaining = view["maxBytes"]
        chunks = []

        def append(text):
            nonlocal remaining
            if remaining >= 0:
                remaining -= len(text.encode("utf-8"))
                if remaining >= 0:
                    chunks.append(text)

        try:
            if many:
                rows = _select(response, self._list_path)
                _require(type(rows) is list and len(rows) <= view["list"]["maxItems"])
                append("[")
            else:
                rows = [response]
            for i, row in enumerate(rows):
                _require(type(row) is dict)
                append(",{" if i else "{")
                for j, (name, path, rule) in enumerate(self._fields):
                    value = _select(row, path)
                    _check_scalar(value, rule)
                    # Keep validating after overflow. A later mismatch takes priority.
                    if remaining < 0:
                        continue
                    append((',"' if j else '"') + name + '":')
                    if type(value) is str and len(value) + 2 > remaining:
                        remaining = -1  # Even the unescaped string cannot fit.
                    elif remaining >= 0:
                        append(_scalar(value))
                append("}")
            if many:
                append("]")
        except ValueError:
            return _failure("VIEW_MISMATCH")
        if remaining < 0:
            return _failure("OUTPUT_TOO_LARGE")
        return _result("".join(chunks))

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


def _validate_schema(schema, version):
    _shape(schema, ("type", "properties", "required", "additionalProperties"))
    _require(schema["type"] == "object" and schema["additionalProperties"] is False)
    rules, required = schema["properties"], schema["required"]
    _require(type(rules) is dict and type(required) is list)
    _require(all(IDENTIFIER.fullmatch(k) for k in rules))
    _require(all(type(k) is str for k in required))
    _require(len(required) == len(set(required)) and set(required) <= rules.keys())
    _require(version == "1.0" or set(required) == rules.keys())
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


def _tool(manifest, version, environment):
    _shape(manifest, ("name", "description", "inputSchema", "request", "view"))
    name = manifest["name"]
    _require(type(name) is str and TOOL_NAME.fullmatch(name) and name not in RESERVED)
    _require(type(manifest["description"]) is str)
    schema = manifest["inputSchema"]
    _validate_schema(schema, version)

    request = manifest["request"]
    options = ("bearerTokenEnv", "query") if version == "1.0" else ("bearerTokenEnv",)
    _shape(request, ("method", "url"), options)
    _require(request["method"] == "GET")
    authority, segments, query, path_names = _url_parts(request["url"])
    bindings = _bindings(request, path_names, query, schema)
    token = None
    if "bearerTokenEnv" in request:
        key = request["bearerTokenEnv"]
        _require(type(key) is str and IDENTIFIER.fullmatch(key))
        _require(type(environment) is dict and key in environment)
        token = environment[key]
        _require(type(token) is str and re.fullmatch(r"[A-Za-z0-9._~+/\-]+=*", token))

    view = manifest["view"]
    _shape(view, ("fields", "maxBytes"), ("list",) if version == "1.0" else ())
    _require(_integer(view["maxBytes"]) and view["maxBytes"] >= 256)
    _require(type(view["fields"]) is dict and (version == "0.1" or view["fields"]))
    fields = tuple(_field(k, v, version) for k, v in sorted(view["fields"].items()))
    list_path = None
    if "list" in view:
        spec = view["list"]
        _shape(spec, ("pointer", "maxItems"))
        _require(_integer(spec["maxItems"]) and 1 <= spec["maxItems"] <= 1000)
        list_path = () if spec["pointer"] == "" else _pointer(spec["pointer"])
    max_depth = MAX_JSON_DEPTH if version == "1.0" else None
    return Core(manifest, authority, segments, query, path_names, bindings, fields, list_path, token, max_depth)


def _load(text, environment, allow_bundle):
    try:
        document = parse_json(text)
        _require(type(document) is dict)
        version = document.pop("facetVersion", None)
        _require(version in ("0.1", "1.0"))
        if "tools" not in document:
            return [_tool(document, version, environment)]
        _require(allow_bundle and version == "1.0")
        _shape(document, ("tools",))
        entries = document["tools"]
        _require(type(entries) is list and 1 <= len(entries) <= 64)
        tools = [_tool(entry, version, environment) for entry in entries]
        _require(len({entry["name"] for entry in entries}) == len(entries))
        return tools
    except (ValueError, TypeError, OverflowError, RecursionError):
        raise ManifestError() from None


def load_manifest(manifest_json, environment=None):
    """Load one v0.1 or v1.0 tool. A bundle must use load_tools."""
    return _load(manifest_json, environment, allow_bundle=False)[0]


def load_tools(manifest_json, environment=None):
    """Load a single tool or a v1.0 bundle atomically in declaration order."""
    return _load(manifest_json, environment, allow_bundle=True)

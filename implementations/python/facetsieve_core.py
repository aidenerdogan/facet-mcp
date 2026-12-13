"""Portable FacetSieve v0.1, v1.0 and v1.1 offline core. Standard library only.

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
CURSOR = re.compile(r"[A-Za-z0-9._~+/=:-]{1,256}")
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


@dataclass(frozen=True, repr=False)
class _RawNumber:
    __slots__ = ("value", "source")
    value: float
    source: str


def _raw_number(token):
    # Retain the original token only for advanced response parsing. Ordinary
    # integer and untyped selections continue to use binary64 semantics.
    return _RawNumber(_number(token), token)


DECIMAL = re.compile(r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?")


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


def parse_json(text, max_depth=MAX_JSON_DEPTH, *, preserve_numbers=False):
    """Reject excessive nesting, duplicates, malformed JSON and non-finite numbers."""
    _require(type(text) is str)
    if max_depth is not None:
        _check_depth(text, max_depth)
    number = _raw_number if preserve_numbers else _number
    value = json.loads(text, object_pairs_hook=_pairs, parse_int=number,
                       parse_float=number, parse_constant=_constant)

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


def _fields(fields, version, depth=0, structured=False):
    _require(type(fields) is dict and (version == "0.1" or fields))
    _require(not structured or "__proto__" not in fields)
    return tuple(_field(k, v, version, depth, structured) for k, v in sorted(fields.items()))


def _field(name, field, version, depth, structured):
    _require(IDENTIFIER.fullmatch(name))
    if type(field) is str:
        return name, _pointer(field), None
    _require(version != "0.1" and type(field) is dict)
    kind = field.get("type")
    required = ["pointer", "type"]
    allowed = ["nullable"]
    if kind == "string":
        allowed.extend(("enum", "maxLength"))
    elif kind in ("object", "list"):
        _require(version == "1.1" and depth < 8)
        required.append("fields")
        if kind == "list":
            required.append("maxItems")
    elif kind == "decimal":
        _require(version == "1.1")
    else:
        _require(kind in ("integer", "boolean"))
    if version == "1.1":
        allowed.extend(("optional", "maxBytes"))
    _shape(field, required, allowed)
    _require(type(field.get("nullable", False)) is bool)
    _require(type(field.get("optional", False)) is bool)
    if "maxBytes" in field:
        _require(_integer(field["maxBytes"]) and field["maxBytes"] >= 1)
    if "maxItems" in field:
        _require(_integer(field["maxItems"]) and 1 <= field["maxItems"] <= 1000)
    if "fields" in field:
        field = dict(field, fields=_fields(field["fields"], version, depth + 1, structured))
    if "enum" in field:
        options = field["enum"]
        _require(type(options) is list and options)
        _require(all(type(s) is str for s in options))
        field = dict(field, enum=frozenset(options))
        _require(len(field["enum"]) == len(options))
    if "maxLength" in field:
        limit = field["maxLength"]
        _require(_integer(limit) and limit >= 0)
    return name, _pointer(field["pointer"]), field


def _uses_decimal(fields):
    return any(rule and (rule["type"] == "decimal" or
                         ("fields" in rule and _uses_decimal(rule["fields"])))
               for _, _, rule in fields)


def _select(value, path, optional=False):
    for member in path:
        _require(type(value) is dict)
        if optional and member not in value:
            return ABSENT
        _require(member in value)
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
    _advanced: bool
    _preserve_numbers: bool
    _more_path: Optional[tuple]
    _cursor_path: Optional[tuple]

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
        return self._request(input_json, 1)

    def _request(self, input_json, page, cursor=None):
        arguments = self.validate_input(input_json)
        if arguments is None:
            return {"error": "INVALID_INPUT"}
        encoded = {name: _encoded(value) for name, value in arguments.items()}
        path = "/".join(encoded[s[1:-1]] if s.startswith("{") else s for s in self._segments)
        pairs = [key + "=" + encoded[arg] for key, arg in self._bindings if arg in encoded]
        request = self._manifest["request"]
        if self._more_path:
            key = request["pagination"]["pageKey"]
            if self._cursor_path is None:
                pairs.append(key + "=" + str(page))
            elif page > 1:
                # A continuation always carries the cursor the previous response supplied.
                if cursor is None:
                    return {"error": "INVALID_INPUT"}
                pairs.append(key + "=" + _encoded(cursor))
        query = "?" + "&".join(pairs) if pairs else self._static_query
        headers = {"Accept": "application/json"}
        if self._token is not None:
            if "apiKeyEnv" in request:
                headers["X-API-Key"] = self._token
            else:
                headers["Authorization"] = "Bearer " + self._token
        return {"method": "GET", "url": "https://" + self._authority + path + query,
                "headers": headers}

    def execute(self, input_json, response_json):
        return self.execute_pages(input_json, [response_json])

    def execute_pages(self, input_json, responses):
        """Project a complete sequence. A prefix is never a successful view."""
        if self.validate_input(input_json) is None:
            return _failure("INVALID_INPUT")
        if type(responses) is not list or not responses:
            return _failure("VIEW_MISMATCH")
        pages = _Pages(self)
        for i, response in enumerate(responses):
            result = pages.push(response)
            if result is not None:
                if result["isError"] or i == len(responses) - 1:
                    return result
                break
        return _failure("VIEW_MISMATCH")

    def execute_http(self, input_json, transport):
        """Simulated transport(request, redirect='error') returns status/redirected/read_body.

        Only supplied callbacks are invoked; this module has no HTTP client.
        read_body returns bytes. Status and redirect are checked before reading.
        """
        pages = _Pages(self)
        while True:
            request = self._request(input_json, pages.number, pages.cursor)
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
            result = pages.push(text)
            if result is not None:
                return result


class _Writer:
    """A bounded compact serializer. Keep validating after any overflow."""

    def __init__(self, core):
        self.chunks = []
        self.remaining = core._manifest["view"]["maxBytes"]
        self.visits = 10000 if core._advanced else None
        self.checked_strings = set()
        self.structured = core._manifest["view"].get("structured", False)
        self.checked_strings = set()

    def append(self, text):
        if self.remaining >= 0:
            self.remaining -= len(text.encode("utf-8"))
            if self.remaining >= 0:
                self.chunks.append(text)

    def record(self, row, fields):
        _require(type(row) is dict)
        self.append("{")
        prefix = '"'
        for name, path, rule in fields:
            if self.visits is not None:
                self.visits -= 1
                _require(self.visits >= 0)
            value = _select(row, path, rule and rule.get("optional", False))
            if value is ABSENT:
                continue
            if self.remaining >= 0:
                self.append(prefix + name + '":')
            prefix = ',"'
            start = self.remaining
            self.value(value, rule)
            if rule and "maxBytes" in rule and start - self.remaining > rule["maxBytes"]:
                self.remaining = -1
        self.append("}")

    def records(self, rows, fields, limit):
        _require(type(rows) is list and len(rows) <= limit)
        self.append("[")
        for i, row in enumerate(rows):
            if i:
                self.append(",")
            self.record(row, fields)
        self.append("]")

    def value(self, value, rule):
        if value is not None and rule:
            kind = rule["type"]
            if kind == "object":
                self.record(value, rule["fields"])
                return
            if kind == "list":
                self.records(value, rule["fields"], rule["maxItems"])
                return
            if kind == "decimal":
                if isinstance(value, _RawNumber):
                    value = value.source
                _require(type(value) is str and len(value) <= 128 and DECIMAL.fullmatch(value))
        if isinstance(value, _RawNumber):
            value = value.value
        _check_scalar(value, rule)
        if self.structured and type(value) is str and value not in self.checked_strings:
            _require(not _has_surrogate(value))
            self.checked_strings.add(value)
        if self.remaining >= 0:
            if type(value) is str and len(value) + 2 > self.remaining:
                self.remaining = -1
            else:
                self.append(_scalar(value))


def _content_bytes(text_bytes, structured, many):
    # The structured list wrapper is {"items":...}. Each projection is
    # serialized twice, once as text and once as structured content.
    if not structured:
        return text_bytes
    return text_bytes * 2 + (10 if many else 0)


class _Pages:
    """One call's page cursor and bounded projected output. Never store raw pages."""

    def __init__(self, core):
        self.core = core
        self.number = 1
        self.cursor = None
        self.rows = 0
        self.parts = []
        self.size = 2 if core._list_path is not None else 0

    def push(self, response_text):
        """Return a complete result or None when one more request is needed."""
        core = self.core
        view = core._manifest["view"]
        many = core._list_path is not None
        try:
            raw = parse_json(response_text, core._max_depth, preserve_numbers=core._preserve_numbers)
            _require(many or type(raw) is dict)
        except (ValueError, TypeError, OverflowError, RecursionError):
            return _failure("INVALID_RESPONSE")

        writer = _Writer(core)
        try:
            more = _select(raw, core._more_path) if core._more_path else False
            _require(type(more) is bool)
            if many:
                rows = _select(raw, core._list_path)
                _require(type(rows) is list and self.rows + len(rows) <= view["list"]["maxItems"])
                _require(not more or self.number < core._manifest["request"]["pagination"]["maxPages"])
                if core._cursor_path is not None and more:
                    token = _select(raw, core._cursor_path)
                    _require(type(token) is str and CURSOR.fullmatch(token))
                    self.cursor = token
                writer.records(rows, core._fields, view["list"]["maxItems"])
            else:
                writer.record(raw, core._fields)
        except ValueError:
            return _failure("VIEW_MISMATCH")
        limit = view["maxBytes"]
        if writer.remaining < 0:
            return _failure("OUTPUT_TOO_LARGE")
        page = "".join(writer.chunks)
        if many:
            self.rows += len(rows)
            if rows:
                self.size += (limit - writer.remaining) - 2 + (1 if self.parts else 0)
                self.parts.append(page[1:-1])
        else:
            self.size = limit - writer.remaining
        if _content_bytes(self.size, writer.structured, many) > limit:
            return _failure("OUTPUT_TOO_LARGE")
        if more:
            self.number += 1
            return None
        text = "[" + ",".join(self.parts) + "]" if many else page
        result = _result(text)
        if writer.structured:
            projected = json.loads(text)
            result["structuredContent"] = {"items": projected} if many else projected
        return result


def _validate_schema(schema, version):
    _shape(schema, ("type", "properties", "required", "additionalProperties"))
    _require(schema["type"] == "object" and schema["additionalProperties"] is False)
    rules, required = schema["properties"], schema["required"]
    _require(type(rules) is dict and type(required) is list)
    _require(all(IDENTIFIER.fullmatch(k) for k in rules))
    _require(all(type(k) is str for k in required))
    _require(len(required) == len(set(required)) and set(required) <= rules.keys())
    _require(version != "0.1" or set(required) == rules.keys())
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
    advanced = version == "1.1"
    options = ["bearerTokenEnv"]
    if version != "0.1":
        options.append("query")
    if advanced:
        options.extend(("apiKeyEnv", "pagination"))
    _shape(request, ("method", "url"), options)
    _require(request["method"] == "GET")
    authority, segments, query, path_names = _url_parts(request["url"])
    bindings = _bindings(request, path_names, query, schema)
    token = None
    _require(not ("apiKeyEnv" in request and "bearerTokenEnv" in request))
    if "apiKeyEnv" in request or "bearerTokenEnv" in request:
        key = request.get("apiKeyEnv", request.get("bearerTokenEnv"))
        _require(type(key) is str and IDENTIFIER.fullmatch(key))
        _require(type(environment) is dict and key in environment)
        token = environment[key]
        _require(type(token) is str and re.fullmatch(r"[A-Za-z0-9._~+/\-]+=*", token))

    view = manifest["view"]
    view_options = ["list"] if version != "0.1" else []
    if advanced:
        view_options.append("structured")
    _shape(view, ("fields", "maxBytes"), view_options)
    _require(type(view.get("structured", False)) is bool)
    _require(_integer(view["maxBytes"]) and view["maxBytes"] >= 256)
    _require(not advanced or view["maxBytes"] <= 2097152)
    fields = _fields(view["fields"], version, structured=view.get("structured", False))
    list_path = None
    if "list" in view:
        spec = view["list"]
        _shape(spec, ("pointer", "maxItems"))
        _require(_integer(spec["maxItems"]) and 1 <= spec["maxItems"] <= 1000)
        list_path = () if spec["pointer"] == "" else _pointer(spec["pointer"])
    more_path = None
    cursor_path = None
    if "pagination" in request:
        pagination = request["pagination"]
        _shape(pagination, ("pageKey", "hasMore", "maxPages"), ("cursor",))
        page_key = pagination["pageKey"]
        _require(type(page_key) is str and IDENTIFIER.fullmatch(page_key))
        _require(not query and page_key not in request.get("query", {}))
        _require(_integer(pagination["maxPages"]) and 1 <= pagination["maxPages"] <= 10)
        more_path = _pointer(pagination["hasMore"])
        _require(list_path and list_path != more_path)
        if "cursor" in pagination:
            cursor_path = _pointer(pagination["cursor"])
            _require(cursor_path != more_path and cursor_path != list_path)
    max_depth = MAX_JSON_DEPTH if version != "0.1" else None
    return Core(manifest, authority, segments, query, path_names, bindings, fields,
                list_path, token, max_depth, advanced, advanced and _uses_decimal(fields), more_path, cursor_path)


def _load(text, environment, allow_bundle):
    try:
        document = parse_json(text)
        _require(type(document) is dict)
        version = document.pop("facetVersion", None)
        _require(version in ("0.1", "1.0", "1.1"))
        if "tools" not in document:
            return [_tool(document, version, environment)]
        _require(allow_bundle and version != "0.1")
        _shape(document, ("tools",))
        entries = document["tools"]
        _require(type(entries) is list and 1 <= len(entries) <= 64)
        tools = [_tool(entry, version, environment) for entry in entries]
        _require(len({entry["name"] for entry in entries}) == len(entries))
        return tools
    except (ValueError, TypeError, OverflowError, RecursionError):
        raise ManifestError() from None


def load_manifest(manifest_json, environment=None):
    """Load one tool. A bundle must use load_tools."""
    return _load(manifest_json, environment, allow_bundle=False)[0]


def load_tools(manifest_json, environment=None):
    """Load a single tool or a v1 bundle atomically in declaration order."""
    return _load(manifest_json, environment, allow_bundle=True)

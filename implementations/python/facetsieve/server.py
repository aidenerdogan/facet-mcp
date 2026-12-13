"""Register FacetSieve policies in FastMCP with explicit result accounting."""
from collections.abc import Callable
from inspect import iscoroutinefunction
from importlib.metadata import version
from weakref import WeakKeyDictionary

from fastmcp import FastMCP
from fastmcp.exceptions import DisabledError, NotFoundError
from fastmcp.tools import Tool, ToolResult
from mcp.shared.exceptions import MCPError
import mcp_types
from mcp_types.version import HANDSHAKE_PROTOCOL_VERSIONS
from pydantic import PrivateAttr

from . import Core, ManifestError, load_tools
from .runtime import Admission, native_transport


class _FacetTool(Tool):
    # Executable policy and credentials must never be part of the public model.
    _core: Core = PrivateAttr()
    _admission: Admission = PrivateAttr()
    _transport_factory: Callable = PrivateAttr()
    _on_metric: Callable | None = PrivateAttr()

    def __init__(self, core, admission, transport_factory, on_metric):
        descriptor = core.describe_tool()
        super().__init__(name=descriptor["name"], description=descriptor["description"],
                         parameters=descriptor["inputSchema"])
        self._core = core
        self._admission = admission
        self._transport_factory = transport_factory
        self._on_metric = on_metric

    def to_mcp_tool(self, **overrides):
        return mcp_types.Tool(
            name=overrides.get("name", self.name),
            description=self.description,
            input_schema=self.parameters,
        )

    async def run(self, arguments):
        result = await self._admission.execute(self._core, arguments, self._transport_factory,
                                               on_metric=self._on_metric)
        return ToolResult(content=result["content"][0]["text"], is_error=result["isError"],
                          structured_content=result.get("structuredContent"))


class _FacetServer(FastMCP):
    def _setup_handlers(self):
        # FastMCP 4.2.9 normally installs resource, prompt, and logging handlers
        # too. This tools-only server has no reason to accept those requests
        # or echo arbitrary resource URIs in protocol errors.
        register = self._mcp_server.add_request_handler
        register("tools/list", mcp_types.PaginatedRequestParams, self._list)
        register("tools/call", mcp_types.CallToolRequestParams, self._call)
        self._mcp_server.add_notification_handler(
            "notifications/initialized", mcp_types.NotificationParams, self._initialized)

    async def _initialized(self, ctx, params):
        # MCP 2.3.0 accepts either half of the handshake. Record the specific
        # initialize that this notification confirms, scoped to this connection.
        if ctx.protocol_version in HANDSHAKE_PROTOCOL_VERSIONS:
            ctx.session._connection.state["facetsieve.confirmed"] = ctx.session.client_params

    @staticmethod
    def _check_session(ctx):
        if ctx.protocol_version in HANDSHAKE_PROTOCOL_VERSIONS:
            confirmed = ctx.session._connection.state.get("facetsieve.confirmed")
            if confirmed is None or confirmed is not ctx.session.client_params:
                raise MCPError(code=mcp_types.INVALID_REQUEST, message="Session not initialized")

    async def _list(self, ctx, params):
        self._check_session(ctx)
        return await self._on_list_tools(ctx, params)

    async def _call(self, ctx, params):
        self._check_session(ctx)
        # FastMCP defaults null to {}. Only an omitted argument map may do so.
        if ctx.params is not None and "arguments" in ctx.params and not isinstance(ctx.params["arguments"], dict):
            raise MCPError(code=mcp_types.INVALID_PARAMS, message="Invalid tool call parameters")
        return await self._on_call_tool(ctx, params)

    async def call_tool(self, name, arguments=None, **kwargs):
        try:
            return await super().call_tool(name, arguments, **kwargs)
        except (NotFoundError, DisabledError):
            # Keep user-supplied unknown names out of FastMCP's error text.
            raise MCPError(code=mcp_types.INVALID_PARAMS, message="Unknown tool") from None


_admission = WeakKeyDictionary()


def _compile(server, manifest_json, environment, transport_factory, on_metric):
    if on_metric is not None and (
        not callable(on_metric) or iscoroutinefunction(on_metric)
        or iscoroutinefunction(getattr(on_metric, "__call__", None))
    ):
        raise ManifestError()
    cores = load_tools(manifest_json, environment)
    admission = _admission.setdefault(server, Admission())
    return [_FacetTool(core, admission, transport_factory, on_metric) for core in cores]


def create_server(manifest_json, environment=None, *, transport_factory=native_transport, on_metric=None):
    """Construct a ready-to-run FastMCP server from explicit configuration."""
    server = _FacetServer("FacetSieve", version=version("facetsieve"), mask_error_details=True,
                          on_duplicate="error", tasks=False)
    tools = _compile(server, manifest_json, environment, transport_factory, on_metric)
    for tool in tools:
        server.add_tool(tool)
    return server


async def register_tools(server: FastMCP, manifest_json, environment=None, *,
                         transport_factory=native_transport, on_metric=None):
    """Register before starting an existing host, refusing visible name collisions."""
    tools = _compile(server, manifest_json, environment, transport_factory, on_metric)
    existing = {item.name for item in await server.list_tools(run_middleware=False)}
    if any(tool.name in existing for tool in tools):
        raise ManifestError()
    for tool in tools:
        server.add_tool(tool)

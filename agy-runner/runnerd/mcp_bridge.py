"""Loopback Streamable HTTP MCP server (MCP 2025-03-26 JSON-RPC 2.0).

Antigravity's ACP process connects to `http://127.0.0.1:<port>/mcp/<secret>`
passed in ACP `session/new` / `session/resume` `mcpServers`. Each session gets
its own unguessable secret validated in constant time. Tool calls received on
`tools/call` invoke the session's async callback, which parks an asyncio.Future
until Anemo's worker executes the tool and posts the result on the next turn.

When a session exposes more tool schema bytes than `agy acp`'s eager customization
budget (~20k tokens / ~48-62 KB), the bridge keeps the smaller tools directly in
`tools/list` and exposes the largest overflow tools through one compact
`anemo_call_tool` proxy so no Anemo tool is ever silently evicted.
"""

import asyncio
import json
import logging
import os
import secrets
import socket
import uuid
from collections.abc import Awaitable, Callable
from contextlib import suppress
from dataclasses import dataclass
from typing import Any

import uvicorn
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse

log = logging.getLogger("agy-runner.mcp")

PROTOCOL_VERSION = "2025-03-26"
SERVER_INFO = {"name": "anemo", "version": "1"}
PROXY_TOOL_NAME = "anemo_call_tool"
# Stay well below agy acp's ~20k-token (~48-62 KB) eager MCP tool eviction limit.
DIRECT_TOOL_BUDGET_BYTES = int(os.environ.get("RUNNER_DIRECT_TOOL_BUDGET_BYTES", "38000"))

OnToolCall = Callable[[str, dict[str, Any]], Awaitable[dict[str, Any]]]


class CallCancelledError(Exception):
    """Raised when a parked MCP tool call is cancelled because its session stopped."""


def to_mcp_content(blocks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Convert Anemo tool result blocks (text/image) into MCP CallToolResult content."""
    out: list[dict[str, Any]] = []
    for b in blocks:
        if not isinstance(b, dict):
            continue
        if b.get("type") == "image":
            if isinstance(b.get("source"), dict):
                src = b["source"]
                data = str(src.get("data", ""))
                mime = str(src.get("media_type") or src.get("mimeType") or "image/png")
            else:
                data = str(b.get("data", ""))
                mime = str(b.get("media_type") or b.get("mimeType") or "image/png")
            out.append({"type": "image", "data": data, "mimeType": mime})
        else:
            out.append({"type": "text", "text": str(b.get("text", ""))})
    return out or [{"type": "text", "text": ""}]


def _normalize_tool(t: dict[str, Any]) -> dict[str, Any]:
    return {
        "name": str(t["name"]),
        "description": str(t.get("description") or t["name"]),
        "inputSchema": t.get("input_schema") or t.get("inputSchema") or {"type": "object"},
    }


def _short_summary(text: str, limit: int = 80) -> str:
    first = (text or "").strip().splitlines()[0].strip() if text else ""
    if len(first) <= limit:
        return first
    return first[: limit - 1].rstrip() + "…"


def build_listed_tools(
    tools: list[dict[str, Any]], *, budget_bytes: int = DIRECT_TOOL_BUDGET_BYTES
) -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]]]:
    """Return (mcp_tools_for_list, all_tools_by_name) bounded to `budget_bytes`."""
    normalized = [_normalize_tool(t) for t in tools]
    by_name = {t["name"]: t for t in normalized}
    total_bytes = len(json.dumps(normalized, separators=(",", ":")).encode("utf-8"))
    if total_bytes <= budget_bytes or len(normalized) <= 1:
        return normalized, by_name

    # Reserve room for the compact overflow proxy tool and keep the smallest tools direct.
    sized = sorted(
        ((len(json.dumps(t, separators=(",", ":")).encode("utf-8")), t["name"], t) for t in normalized),
        key=lambda item: (item[0], item[1]),
    )
    proxy_reserve = min(4_500, max(1_500, budget_bytes // 6))
    direct_limit = max(1_000, budget_bytes - proxy_reserve)
    direct: list[dict[str, Any]] = []
    overflow: list[dict[str, Any]] = []
    used = 0
    for size, _name, tool in sized:
        if used + size <= direct_limit:
            direct.append(tool)
            used += size
        else:
            overflow.append(tool)

    if not overflow:
        return normalized, by_name

    direct.sort(key=lambda t: t["name"])
    overflow.sort(key=lambda t: t["name"])
    catalog = "; ".join(f"{t['name']}: {_short_summary(t['description'], 60)}" for t in overflow)
    if len(catalog) > 2_500:
        catalog = ", ".join(t["name"] for t in overflow)
    proxy_tool: dict[str, Any] = {
        "name": PROXY_TOOL_NAME,
        "description": (
            "Inspect or invoke additional Anemo tools not listed directly. "
            "Call with only `name` to read the tool's full JSON schema; call with `name` "
            f"and `arguments` to run it. Available overflow tools: {catalog}"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {
                    "type": "string",
                    "enum": [t["name"] for t in overflow],
                    "description": "Exact name of the Anemo tool to inspect or invoke.",
                },
                "arguments": {
                    "type": "object",
                    "description": "Arguments for the tool. Omit to return its description and inputSchema.",
                },
            },
            "required": ["name"],
        },
    }
    log.info(
        "compacting MCP tool list for agy eager budget",
        extra={
            "ctx": {
                "total": len(normalized),
                "direct": len(direct),
                "overflow": len(overflow),
                "raw_bytes": total_bytes,
            }
        },
    )
    return [*direct, proxy_tool], by_name


@dataclass
class _Registration:
    secret: str
    listed_tools: list[dict[str, Any]]
    all_tools: dict[str, dict[str, Any]]
    on_call: OnToolCall
    mcp_session_id: str


def _rpc_result(req_id: Any, result: dict[str, Any]) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def _rpc_error(req_id: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}}


class McpBridge:
    """In-process loopback Streamable HTTP MCP server shared by all sessions."""

    def __init__(
        self,
        host: str = "127.0.0.1",
        port: int = 7201,
        *,
        direct_tool_budget_bytes: int = DIRECT_TOOL_BUDGET_BYTES,
    ) -> None:
        self.host = host
        self._requested_port = port
        self.port: int = port
        self._direct_tool_budget_bytes = direct_tool_budget_bytes
        self._regs: dict[str, _Registration] = {}
        self._sock: socket.socket | None = None
        self._server: uvicorn.Server | None = None
        self._task: asyncio.Task[None] | None = None
        self.asgi_app = self._build_app()

    @property
    def started(self) -> bool:
        return self._server is not None and self._task is not None and not self._task.done()

    def _lookup(self, secret: str) -> _Registration | None:
        # Constant-time check across all active registrations (no dict timing oracle).
        matched: _Registration | None = None
        for reg in list(self._regs.values()):
            if secrets.compare_digest(secret, reg.secret):
                matched = reg
        return matched

    def register(self, *, tools: list[dict[str, Any]], on_call: OnToolCall) -> tuple[str, str]:
        """Register a session's tool set and call handler. Returns (secret, mcp_url)."""
        secret = secrets.token_urlsafe(24)
        listed, by_name = build_listed_tools(tools, budget_bytes=self._direct_tool_budget_bytes)
        reg = _Registration(
            secret=secret,
            listed_tools=listed,
            all_tools=by_name,
            on_call=on_call,
            mcp_session_id=uuid.uuid4().hex,
        )
        self._regs[secret] = reg
        return secret, self.url_for(secret)

    def unregister(self, secret: str | None) -> None:
        if secret is not None:
            self._regs.pop(secret, None)

    def url_for(self, secret: str) -> str:
        return f"http://{self.host}:{self.port}/mcp/{secret}"

    async def start(self) -> None:
        if self.started:
            return
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((self.host, self._requested_port))
        sock.listen(128)
        sock.setblocking(False)
        self.port = int(sock.getsockname()[1])
        self._sock = sock

        config = uvicorn.Config(
            self.asgi_app,
            host=self.host,
            port=self.port,
            log_level="warning",
            access_log=False,
            lifespan="off",
        )
        server = uvicorn.Server(config)
        # Never overwrite the parent uvicorn process's signal handlers.
        server.install_signal_handlers = lambda: None  # type: ignore[method-assign]
        self._server = server
        self._task = asyncio.create_task(server.serve(sockets=[sock]))

        deadline = asyncio.get_running_loop().time() + 10.0
        while not server.started:
            if self._task.done():
                exc = self._task.exception()
                self._cleanup_socket()
                raise RuntimeError(f"MCP bridge server exited before starting: {exc}")
            if asyncio.get_running_loop().time() > deadline:
                await self.stop()
                raise RuntimeError("MCP bridge server did not start in time")
            await asyncio.sleep(0.01)

    def _cleanup_socket(self) -> None:
        sock, self._sock = self._sock, None
        if sock is not None:
            with suppress(OSError):
                sock.close()

    async def stop(self) -> None:
        server, self._server = self._server, None
        task, self._task = self._task, None
        if server is not None:
            server.should_exit = True
        if task is not None:
            try:
                await asyncio.wait_for(task, timeout=3.0)
            except TimeoutError:
                if server is not None:
                    server.force_exit = True
                task.cancel()
                with suppress(BaseException):
                    await task
            except BaseException:  # noqa: BLE001
                pass
        self._cleanup_socket()
        self._regs.clear()

    async def _handle_message(
        self, reg: _Registration, msg: Any
    ) -> dict[str, Any] | None:
        if not isinstance(msg, dict):
            return _rpc_error(None, -32600, "Invalid Request")
        method = msg.get("method")
        has_id = "id" in msg
        req_id = msg.get("id")
        params = msg.get("params") or {}

        if not isinstance(method, str):
            return _rpc_error(req_id, -32600, "Invalid Request: missing method") if has_id else None

        if method == "initialize":
            return _rpc_result(
                req_id,
                {
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": {"tools": {}},
                    "serverInfo": SERVER_INFO,
                },
            )

        if method == "notifications/initialized" or (not has_id and method.startswith("notifications/")):
            return None

        if method == "ping":
            return _rpc_result(req_id, {})

        if method == "tools/list":
            return _rpc_result(req_id, {"tools": reg.listed_tools})

        if method == "tools/call":
            if not isinstance(params, dict):
                return _rpc_error(req_id, -32602, "Invalid params")
            name = params.get("name")
            arguments = params.get("arguments")
            if arguments is None:
                arguments = {}
            if not isinstance(name, str) or not name:
                return _rpc_error(req_id, -32602, "Invalid params: missing tool name")
            if not isinstance(arguments, dict):
                return _rpc_error(req_id, -32602, "Invalid params: arguments must be an object")

            # Defensively unwrap mcp_anemo_<name> if a client sends the prefixed form.
            if name not in reg.all_tools and name != PROXY_TOOL_NAME:
                prefix = f"mcp_{SERVER_INFO['name']}_"
                if name.startswith(prefix):
                    bare = name[len(prefix) :]
                    if bare in reg.all_tools or bare == PROXY_TOOL_NAME:
                        name = bare

            if name == PROXY_TOOL_NAME:
                target = arguments.get("name")
                if not isinstance(target, str) or target not in reg.all_tools:
                    known = ", ".join(sorted(reg.all_tools))
                    return _rpc_result(
                        req_id,
                        {
                            "content": [
                                {"type": "text", "text": f"Unknown tool '{target}'. Known tools: {known}"}
                            ],
                            "isError": True,
                        },
                    )
                if "arguments" not in arguments or arguments["arguments"] is None:
                    spec = reg.all_tools[target]
                    return _rpc_result(
                        req_id,
                        {
                            "content": [
                                {
                                    "type": "text",
                                    "text": json.dumps(spec, indent=2, sort_keys=True),
                                }
                            ],
                            "isError": False,
                        },
                    )
                forwarded = arguments["arguments"]
                if not isinstance(forwarded, dict):
                    return _rpc_error(req_id, -32602, "Invalid params: proxy arguments must be an object")
                name = target
                arguments = forwarded

            try:
                result = await reg.on_call(name, arguments)
            except CallCancelledError:
                return _rpc_error(req_id, -32000, "Tool call cancelled")
            except Exception as exc:  # noqa: BLE001
                log.warning("MCP tool handler failed for %s: %s", name, exc)
                return _rpc_error(req_id, -32603, f"Internal error: {type(exc).__name__}")
            return _rpc_result(req_id, result)

        if not has_id:
            return None
        return _rpc_error(req_id, -32601, f"Method not found: {method}")

    def _build_app(self) -> FastAPI:
        bridge_app = FastAPI(title="agy-runner-mcp", docs_url=None, redoc_url=None, openapi_url=None)

        @bridge_app.post("/mcp/{secret}")
        async def mcp_post(secret: str, request: Request) -> Response:
            reg = self._lookup(secret)
            if reg is None:
                raise HTTPException(status_code=401, detail="unknown mcp session")
            try:
                payload = await request.json()
            except ValueError:
                return JSONResponse(_rpc_error(None, -32700, "Parse error"), status_code=400)

            headers = {"Mcp-Session-Id": reg.mcp_session_id}
            if isinstance(payload, list):
                if not payload:
                    return JSONResponse(_rpc_error(None, -32600, "Invalid Request"), status_code=400)
                responses = []
                for item in payload:
                    res = await self._handle_message(reg, item)
                    if res is not None:
                        responses.append(res)
                if not responses:
                    return Response(status_code=202, headers=headers)
                return JSONResponse(responses, headers=headers)

            res = await self._handle_message(reg, payload)
            if res is None:
                return Response(status_code=202, headers=headers)
            return JSONResponse(res, headers=headers)

        @bridge_app.delete("/mcp/{secret}")
        async def mcp_delete(secret: str) -> Response:
            reg = self._lookup(secret)
            if reg is None:
                raise HTTPException(status_code=401, detail="unknown mcp session")
            return Response(status_code=204)

        return bridge_app

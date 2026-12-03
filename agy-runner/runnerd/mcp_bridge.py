"""Loopback Streamable HTTP MCP server (MCP 2025-03-26 JSON-RPC 2.0).

Antigravity's ACP process connects to `http://127.0.0.1:<port>/mcp/<secret>`
configured in its per-session `.agents/mcp_config.json`. Each session gets its
own unguessable secret validated in constant time. Tool calls received on
`tools/call` invoke the session's async callback, which parks an asyncio.Future
until Anemo's worker executes the tool and posts the result on the next turn.
"""

import asyncio
import logging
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


@dataclass
class _Registration:
    secret: str
    tools: list[dict[str, Any]]
    on_call: OnToolCall
    mcp_session_id: str


def _rpc_result(req_id: Any, result: dict[str, Any]) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def _rpc_error(req_id: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}}


class McpBridge:
    """In-process loopback Streamable HTTP MCP server shared by all sessions."""

    def __init__(self, host: str = "127.0.0.1", port: int = 7201) -> None:
        self.host = host
        self._requested_port = port
        self.port: int = port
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
        reg = _Registration(
            secret=secret,
            tools=list(tools),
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
            tools = [
                {
                    "name": t["name"],
                    "description": t.get("description") or t["name"],
                    "inputSchema": t.get("input_schema") or t.get("inputSchema") or {"type": "object"},
                }
                for t in reg.tools
            ]
            return _rpc_result(req_id, {"tools": tools})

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

"""JSON-RPC 2.0 ACP client over stdio for `agy acp --disable-telemetry`.

Spawns the wrapped Antigravity CLI inside an isolated per-session workspace,
speaks ACP over newline-delimited JSON on stdin/stdout, streams session/update
notifications to a callback, and unconditionally declines any server-to-client
`session/request_permission` prompt so built-in tools never run outside Anemo.
"""

import asyncio
import collections
import contextlib
import json
import logging
from collections.abc import Callable
from pathlib import Path
from typing import Any

import launch

log = logging.getLogger("agy-runner.acp")

STOP_GRACE_S = 5.0
RPC_TIMEOUT_S = 30.0
STREAM_LIMIT_BYTES = 16 * 1024 * 1024  # 16 MiB line limit for large ACP frames


class AcpError(Exception):
    """Base error for ACP client transport or lifecycle failures."""


class AcpRpcError(AcpError):
    """A JSON-RPC error object returned by `agy acp`."""

    def __init__(self, code: int | None, message: str, data: Any = None) -> None:
        detail = message
        if isinstance(data, str) and data and data not in message:
            detail = f"{message}: {data}" if message else data
        elif isinstance(data, dict):
            extra = data.get("message") or data.get("details") or data.get("error")
            if isinstance(extra, str) and extra and extra not in message:
                detail = f"{message}: {extra}" if message else extra
        super().__init__(detail or f"ACP error {code}")
        self.code = code
        self.raw_message = message
        self.data = data


def _first_int(mapping: dict[str, Any], *keys: str) -> int | None:
    for key in keys:
        val = mapping.get(key)
        if isinstance(val, int) and not isinstance(val, bool):
            return val
    return None


def extract_usage(payload: Any) -> dict[str, int | None] | None:
    """Extract normalized token usage fields from an ACP usage_update or prompt result."""
    if not isinstance(payload, dict):
        return None
    candidates: list[dict[str, Any]] = []
    if isinstance(payload.get("usage"), dict):
        candidates.append(payload["usage"])
    meta = payload.get("_meta")
    if isinstance(meta, dict) and isinstance(meta.get("usage"), dict):
        candidates.append(meta["usage"])
    candidates.append(payload)

    for src in candidates:
        input_tokens = _first_int(src, "inputTokens", "input_tokens", "promptTokens", "prompt_tokens")
        output_tokens = _first_int(
            src, "outputTokens", "output_tokens", "completionTokens", "completion_tokens"
        )
        reasoning_tokens = _first_int(
            src, "thoughtTokens", "thoughtsTokenCount", "reasoningTokens", "reasoning_tokens"
        )
        cached_tokens = _first_int(
            src,
            "cachedReadTokens",
            "cachedInputTokens",
            "cachedTokens",
            "cached_tokens",
            "cacheReadInputTokens",
            "cache_read_input_tokens",
            "cachedContentTokenCount",
        )
        if any(v is not None for v in (input_tokens, output_tokens, reasoning_tokens, cached_tokens)):
            return {
                "input_tokens": input_tokens,
                "output_tokens": output_tokens,
                "reasoning_tokens": reasoning_tokens,
                "cached_tokens": cached_tokens,
            }
    return None


_DISALLOWED_PERMISSION_KINDS = frozenset({"execute", "edit", "delete", "read", "move"})


def _select_deny_outcome(options: Any) -> dict[str, Any]:
    """Decline a `session/request_permission` prompt: pick a reject option, or cancel."""
    if isinstance(options, list):
        preferred_kinds = ("reject_once", "reject_always")
        for kind in preferred_kinds:
            for opt in options:
                if isinstance(opt, dict) and opt.get("kind") == kind and opt.get("optionId"):
                    return {"outcome": {"outcome": "selected", "optionId": str(opt["optionId"])}}
        for opt in options:
            if not isinstance(opt, dict):
                continue
            kind = str(opt.get("kind") or "").lower()
            if kind.startswith(("reject", "deny")) and opt.get("optionId"):
                return {"outcome": {"outcome": "selected", "optionId": str(opt["optionId"])}}
    return {"outcome": {"outcome": "cancelled"}}


def _select_allow_outcome(options: Any) -> dict[str, Any]:
    """Approve an allowed `anemo` MCP or `read_url` permission prompt."""
    if isinstance(options, list):
        preferred_kinds = ("allow_once", "allow_always")
        for kind in preferred_kinds:
            for opt in options:
                if isinstance(opt, dict) and opt.get("kind") == kind and opt.get("optionId"):
                    return {"outcome": {"outcome": "selected", "optionId": str(opt["optionId"])}}
        for opt in options:
            if not isinstance(opt, dict):
                continue
            kind = str(opt.get("kind") or "").lower()
            if kind.startswith("allow") and opt.get("optionId"):
                return {"outcome": {"outcome": "selected", "optionId": str(opt["optionId"])}}
    return _select_deny_outcome(options)


def _is_allowed_permission(params: dict[str, Any], allowed_mcp_tools: frozenset[str]) -> bool:
    """True only for our `anemo` MCP bridge tools (governed by Anemo's PolicyEngine)
    or built-in `read_url` web lookup. Never approves built-in shell/file/browser tools."""
    tool_call = params.get("toolCall")
    if not isinstance(tool_call, dict):
        return False
    kind = str(tool_call.get("kind") or "").lower()
    if kind in _DISALLOWED_PERMISSION_KINDS:
        return False

    meta = tool_call.get("_meta") if isinstance(tool_call.get("_meta"), dict) else {}
    bridge = launch.BRIDGE_NAME.lower()
    server_name = str(meta.get("serverName") or meta.get("mcpServer") or "").lower()
    if server_name == bridge:
        return True

    title = str(tool_call.get("title") or "").strip()
    title_low = title.lower()
    candidates = [
        title,
        str(tool_call.get("name") or "").strip(),
        str(meta.get("toolName") or "").strip(),
        str(meta.get("mcpToolName") or "").strip(),
    ]
    mcp_prefixes = (f"mcp_{bridge}_", f"{bridge}/", f"{bridge}:", f"mcp({bridge}/")
    for cand in candidates:
        if not cand:
            continue
        low = cand.lower()
        if any(low.startswith(p) for p in mcp_prefixes):
            return True
        if kind == "other" and allowed_mcp_tools:
            first_token = cand.split()[0]
            if cand in allowed_mcp_tools or first_token in allowed_mcp_tools:
                return True

    return kind == "fetch" and not any(bad in title_low for bad in ("execute_url", "download_url", "browser"))


def _extract_chunk_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, dict):
        if content.get("type") == "text":
            return str(content.get("text") or "")
        if "text" in content and content.get("type") is None:
            return str(content.get("text") or "")
    elif isinstance(content, list):
        parts = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and item.get("type") == "text":
                parts.append(str(item.get("text") or ""))
        return "".join(parts)
    return ""


class AcpClient:
    """Async JSON-RPC 2.0 stdio client for one `agy acp --disable-telemetry` process."""

    def __init__(
        self,
        *,
        workspace: Path,
        cli_path: str | None = None,
        allowed_mcp_tools: frozenset[str] | set[str] | None = None,
        on_update: Callable[[dict[str, Any]], None] | None = None,
        on_exit: Callable[[int | None, str], None] | None = None,
        on_permission_denied: Callable[[dict[str, Any]], None] | None = None,
    ) -> None:
        self.workspace = workspace
        self._cli_path = cli_path or launch.CLI_PATH
        self._allowed_mcp_tools = frozenset(allowed_mcp_tools or ())
        self._on_update = on_update
        self._on_exit = on_exit
        self._on_permission_denied = on_permission_denied
        self._proc: asyncio.subprocess.Process | None = None
        self._stdout_task: asyncio.Task[None] | None = None
        self._stderr_task: asyncio.Task[None] | None = None
        self._write_lock = asyncio.Lock()
        self._next_id = 0
        self._pending: dict[int, asyncio.Future[Any]] = {}
        self._stderr_tail: collections.deque[str] = collections.deque(maxlen=40)
        self._stopping = False

    @property
    def alive(self) -> bool:
        return (
            self._proc is not None
            and self._proc.returncode is None
            and self._stdout_task is not None
            and not self._stdout_task.done()
        )

    @property
    def pid(self) -> int | None:
        return self._proc.pid if self._proc is not None else None

    def stderr_summary(self) -> str:
        return "\n".join(self._stderr_tail).strip()

    async def start(self) -> None:
        if self._proc is not None:
            return
        self._stopping = False
        self._proc = await asyncio.create_subprocess_exec(
            self._cli_path,
            "acp",
            "--disable-telemetry",
            cwd=str(self.workspace),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            limit=STREAM_LIMIT_BYTES,
        )
        self._stdout_task = asyncio.create_task(self._read_stdout())
        self._stderr_task = asyncio.create_task(self._read_stderr())

    async def _send_json(self, payload: dict[str, Any]) -> None:
        if self._proc is None or self._proc.stdin is None:
            raise AcpError("Antigravity CLI stdin is closed")
        raw = (json.dumps(payload, separators=(",", ":")) + "\n").encode("utf-8")
        async with self._write_lock:
            if self._proc is None or self._proc.stdin is None:
                raise AcpError("Antigravity CLI stdin is closed")
            try:
                self._proc.stdin.write(raw)
                await self._proc.stdin.drain()
            except (BrokenPipeError, ConnectionResetError, OSError) as exc:
                raise AcpError(f"Antigravity CLI write failed: {exc}") from exc

    async def _request(
        self, method: str, params: dict[str, Any], *, timeout: float | None = RPC_TIMEOUT_S
    ) -> dict[str, Any]:
        self._next_id += 1
        req_id = self._next_id
        fut: asyncio.Future[Any] = asyncio.get_running_loop().create_future()
        self._pending[req_id] = fut
        try:
            await self._send_json({"jsonrpc": "2.0", "id": req_id, "method": method, "params": params})
            if timeout is not None:
                res = await asyncio.wait_for(fut, timeout=timeout)
            else:
                res = await fut
        except BaseException:
            self._pending.pop(req_id, None)
            raise
        return res if isinstance(res, dict) else {}

    async def _notify(self, method: str, params: dict[str, Any]) -> None:
        await self._send_json({"jsonrpc": "2.0", "method": method, "params": params})

    async def initialize(self) -> dict[str, Any]:
        return await self._request(
            "initialize",
            {
                "protocolVersion": 1,
                "clientCapabilities": {},
                "clientInfo": {"name": "anemo", "version": "1"},
            },
        )

    async def session_new(
        self, cwd: Path | str, *, mcp_servers: list[dict[str, Any]] | None = None
    ) -> dict[str, Any]:
        return await self._request(
            "session/new", {"cwd": str(cwd), "mcpServers": list(mcp_servers or [])}
        )

    async def session_resume(
        self, session_id: str, cwd: Path | str, *, mcp_servers: list[dict[str, Any]] | None = None
    ) -> dict[str, Any]:
        return await self._request(
            "session/resume",
            {"sessionId": session_id, "cwd": str(cwd), "mcpServers": list(mcp_servers or [])},
        )

    async def session_set_model(self, session_id: str, model: str) -> dict[str, Any]:
        return await self._request("session/set_model", {"sessionId": session_id, "modelId": model})

    async def session_set_config_option(
        self, session_id: str, config_id: str, value: str
    ) -> dict[str, Any]:
        return await self._request(
            "session/set_config_option",
            {"sessionId": session_id, "configId": config_id, "value": value},
        )

    async def session_prompt(
        self, session_id: str, prompt_blocks: list[dict[str, Any]]
    ) -> dict[str, Any]:
        # No short timeout: a prompt stays in flight while MCP tool calls are parked.
        return await self._request(
            "session/prompt",
            {"sessionId": session_id, "prompt": prompt_blocks},
            timeout=None,
        )

    async def session_cancel(self, session_id: str) -> None:
        await self._notify("session/cancel", {"sessionId": session_id})

    async def session_close(self, session_id: str) -> dict[str, Any] | None:
        with contextlib.suppress(Exception):
            return await self._request("session/close", {"sessionId": session_id}, timeout=3.0)
        return None

    async def stop(self, force: bool = False) -> None:
        """Stop the ACP process.

        CRITICAL: When `force=True` (calls are parked or a turn is in flight), send
        SIGTERM (then SIGKILL after grace) rather than closing stdin or cancelling,
        so `agy` never records a synthetic error and fires an unwanted follow-up
        model request.
        """
        self._stopping = True
        proc, self._proc = self._proc, None
        stdout_task, self._stdout_task = self._stdout_task, None
        stderr_task, self._stderr_task = self._stderr_task, None

        if proc is not None and proc.returncode is None:
            if force:
                with contextlib.suppress(ProcessLookupError):
                    proc.terminate()
                try:
                    await asyncio.wait_for(proc.wait(), timeout=STOP_GRACE_S)
                except TimeoutError:
                    with contextlib.suppress(ProcessLookupError):
                        proc.kill()
                    with contextlib.suppress(Exception):
                        await asyncio.wait_for(proc.wait(), timeout=2.0)
            else:
                if proc.stdin is not None:
                    with contextlib.suppress(Exception):
                        proc.stdin.close()
                try:
                    await asyncio.wait_for(proc.wait(), timeout=STOP_GRACE_S)
                except TimeoutError:
                    with contextlib.suppress(ProcessLookupError):
                        proc.terminate()
                    try:
                        await asyncio.wait_for(proc.wait(), timeout=STOP_GRACE_S)
                    except TimeoutError:
                        with contextlib.suppress(ProcessLookupError):
                            proc.kill()
                        with contextlib.suppress(Exception):
                            await asyncio.wait_for(proc.wait(), timeout=2.0)

        for task in (stdout_task, stderr_task):
            if task is not None and not task.done():
                task.cancel()
                with contextlib.suppress(BaseException):
                    await task

        self._fail_pending(AcpError("Antigravity CLI stopped"))

    def _fail_pending(self, exc: Exception) -> None:
        pending = list(self._pending.values())
        self._pending.clear()
        for fut in pending:
            if not fut.done():
                fut.set_exception(exc)

    async def _read_stderr(self) -> None:
        proc = self._proc
        if proc is None or proc.stderr is None:
            return
        try:
            while True:
                raw = await proc.stderr.readline()
                if not raw:
                    break
                line = raw.decode("utf-8", errors="replace").rstrip()
                if line:
                    self._stderr_tail.append(line[:500])
                    log.debug("agy stderr: %s", line[:300])
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            log.debug("agy stderr reader ended", exc_info=True)

    async def _read_stdout(self) -> None:
        proc = self._proc
        if proc is None or proc.stdout is None:
            return
        try:
            while True:
                raw = await proc.stdout.readline()
                if not raw:
                    break
                line = raw.decode("utf-8", errors="replace").strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except ValueError:
                    log.debug("ignoring non-JSON agy stdout: %s", line[:200])
                    continue
                if not isinstance(msg, dict):
                    continue
                await self._dispatch(msg)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            log.warning("agy stdout reader failed: %s", str(exc)[:300])
        finally:
            rc: int | None = None
            if proc.returncode is None and not self._stopping:
                with contextlib.suppress(Exception):
                    rc = await asyncio.wait_for(proc.wait(), timeout=2.0)
            else:
                rc = proc.returncode
            tail = self.stderr_summary()
            err_msg = tail or f"Antigravity CLI exited unexpectedly (code {rc})"
            self._fail_pending(AcpError(err_msg))
            if not self._stopping and self._on_exit is not None:
                self._on_exit(rc, tail)

    async def _dispatch(self, msg: dict[str, Any]) -> None:
        has_id = "id" in msg
        method = msg.get("method")

        if has_id and method is None:
            # Response to one of our requests.
            req_id = msg["id"]
            fut = self._pending.pop(req_id, None)
            if fut is None or fut.done():
                return
            if "error" in msg and msg["error"] is not None:
                err = msg["error"]
                if isinstance(err, dict):
                    fut.set_exception(
                        AcpRpcError(err.get("code"), str(err.get("message") or ""), err.get("data"))
                    )
                else:
                    fut.set_exception(AcpRpcError(None, str(err)))
            else:
                fut.set_result(msg.get("result"))
            return

        if has_id and isinstance(method, str):
            # Server-to-client request.
            await self._handle_server_request(msg["id"], method, msg.get("params") or {})
            return

        if isinstance(method, str):
            # Server-to-client notification.
            self._handle_notification(method, msg.get("params") or {})

    async def _handle_server_request(
        self, req_id: Any, method: str, params: dict[str, Any]
    ) -> None:
        if method == "session/request_permission":
            tool_call = params.get("toolCall") if isinstance(params.get("toolCall"), dict) else {}
            if _is_allowed_permission(params, self._allowed_mcp_tools):
                outcome = _select_allow_outcome(params.get("options"))
                log.info(
                    "approved allowed ACP permission request",
                    extra={
                        "ctx": {
                            "tool": tool_call.get("title"),
                            "kind": tool_call.get("kind"),
                        }
                    },
                )
            else:
                outcome = _select_deny_outcome(params.get("options"))
                log.info(
                    "declined ACP permission request",
                    extra={
                        "ctx": {
                            "tool": tool_call.get("title"),
                            "kind": tool_call.get("kind"),
                        }
                    },
                )
                if self._on_permission_denied is not None:
                    self._on_permission_denied(params)
            with contextlib.suppress(AcpError):
                await self._send_json({"jsonrpc": "2.0", "id": req_id, "result": outcome})
            return

        # Never execute filesystem/terminal or other server-initiated actions.
        with contextlib.suppress(AcpError):
            await self._send_json(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32601, "message": f"Method not supported: {method}"},
                }
            )

    def _handle_notification(self, method: str, params: dict[str, Any]) -> None:
        if method != "session/update" or self._on_update is None:
            return
        if not isinstance(params, dict):
            return
        update = params.get("update")
        if not isinstance(update, dict):
            update = params
        kind = update.get("sessionUpdate") or update.get("type")

        if kind == "agent_message_chunk":
            text = _extract_chunk_text(update.get("content")) or _extract_chunk_text(update.get("text"))
            if text:
                self._on_update({"type": "text", "text": text})
        elif kind == "agent_thought_chunk":
            text = _extract_chunk_text(update.get("content")) or _extract_chunk_text(update.get("text"))
            if text:
                self._on_update({"type": "thinking", "text": text})
        elif kind == "usage_update":
            usage = extract_usage(update)
            if usage is not None:
                self._on_update({"type": "usage", **usage})
        else:
            log.debug("ignoring ACP session/update kind=%s", kind)

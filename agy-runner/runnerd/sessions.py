"""Antigravity ACP sessions: one `agy acp` process per active Anemo session.

Antigravity acts strictly as a model. When it wants an Anemo tool, it calls the
per-session loopback Streamable HTTP MCP bridge (`mcp_bridge.py`), which parks an
asyncio.Future and emits a `tool_call` event to Anemo's worker. After a short
batch window for parallel tool calls, the runner ends the HTTP response with
`reason="tool_use"` while keeping `session/prompt` and the MCP calls parked.

On the worker's next turn (`tool_results`), the runner resolves the parked MCP
futures so the exact same `session/prompt` continues seamlessly. If the process
was evicted or restarted while parked, it was stopped with SIGTERM (never stdin
close or cancel, so no unwanted model request is sent); on the next turn the
session resumes via `session/resume` and the orphaned tool results are delivered
as a user message after a `calls_gone` note.
"""

import asyncio
import collections
import contextlib
import hashlib
import json
import logging
import time
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import launch
from acp_client import AcpClient, AcpError, AcpRpcError, extract_usage
from mcp_bridge import PROXY_TOOL_NAME, CallCancelledError, McpBridge, to_mcp_content

log = logging.getLogger("agy-runner")

DRAIN_TIMEOUT_S = 30.0
PARKED_CANCEL_TIMEOUT_S = 5.0
EXIT = "_exit"
USAGE_KEYS = ("input_tokens", "output_tokens", "reasoning_tokens", "cached_tokens")

LOGIN_COMMAND = "docker compose exec -it agy-runner agy acp --login"


def digest(value: Any) -> str:
    raw = value if isinstance(value, str) else json.dumps(value, sort_keys=True)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


@dataclass(frozen=True)
class ProcessConfig:
    """What a running ACP process is configured for. Changes trigger a restart + resume."""

    model: str
    effort: str | None
    tools_hash: str


class RunnerError(Exception):
    def __init__(self, message: str, kind: str = "unknown", retryable: bool = False) -> None:
        super().__init__(message)
        self.kind = kind
        self.retryable = retryable


_QUOTA_MARKERS = (
    "quota",
    "resource_exhausted",
    "429",
    "credits balance",
    "spend-cap",
    "weekly quota",
    "individual quota",
)
_AUTH_MARKERS = (
    "authentication required",
    "-32000",
    "authentication expired",
    "please sign in",
    "not logged in",
)
_RATE_LIMIT_MARKERS = (
    "rate limit",
    "503",
    "overloaded",
    "temporarily unavailable",
)
_INVALID_MODEL_MARKERS = (
    "not recognized as a known model",
    "invalid model",
)


def classify_error(text: str, code: int | None = None) -> RunnerError:
    """Classify an ACP or CLI error into a structured RunnerError for Anemo's worker."""
    msg = (text or "").strip()
    low = msg.lower()

    if any(m in low for m in _QUOTA_MARKERS):
        return RunnerError(
            msg or "Google AI subscription (Antigravity) quota or credits limit reached.",
            "usage_limit",
            retryable=False,
        )
    if code == -32000 or any(m in low for m in _AUTH_MARKERS):
        return RunnerError(
            f"Antigravity CLI is not signed in. Run `{LOGIN_COMMAND}`.",
            "auth",
            retryable=False,
        )
    if any(m in low for m in _RATE_LIMIT_MARKERS):
        return RunnerError(
            msg or "Antigravity service is rate limited or temporarily unavailable.",
            "rate_limit",
            retryable=True,
        )
    if any(m in low for m in _INVALID_MODEL_MARKERS):
        return RunnerError(msg or "Invalid Antigravity model.", "invalid", retryable=False)
    if code == -32002 or "-32002" in low or "not found" in low:
        return RunnerError(msg or "Antigravity session not found.", "resume_failed", retryable=False)
    return RunnerError(msg or "Antigravity CLI reported an error.", "unknown", retryable=True)


def _to_acp_prompt(blocks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Convert Anemo message content blocks into ACP session/prompt content blocks."""
    out: list[dict[str, Any]] = []
    for b in blocks:
        if b.get("type") == "text":
            out.append({"type": "text", "text": str(b.get("text", ""))})
        elif b.get("type") == "image":
            if isinstance(b.get("source"), dict):
                src = b["source"]
                out.append(
                    {
                        "type": "image",
                        "mimeType": str(src.get("media_type") or src.get("mimeType") or "image/png"),
                        "data": str(src.get("data", "")),
                    }
                )
            else:
                out.append(
                    {
                        "type": "image",
                        "mimeType": str(b.get("media_type") or b.get("mimeType") or "image/png"),
                        "data": str(b.get("data", "")),
                    }
                )
    return out


_EFFORT_FALLBACKS: dict[str, tuple[str, ...]] = {
    "max": ("max", "xhigh", "high"),
    "xhigh": ("xhigh", "max", "high"),
    "high": ("high",),
    "medium": ("medium", "med", "default"),
    "low": ("low", "minimal"),
    "off": ("off", "none", "minimal", "low"),
}


def _iter_option_values(raw_options: Any) -> list[str]:
    values: list[str] = []
    if not isinstance(raw_options, list):
        return values
    for item in raw_options:
        if isinstance(item, str):
            values.append(item)
        elif isinstance(item, dict):
            if isinstance(item.get("value"), str):
                values.append(item["value"])
            elif isinstance(item.get("options"), list):
                values.extend(_iter_option_values(item["options"]))
    return values


def _resolve_effort_option(
    config_options: list[dict[str, Any]], effort: str
) -> tuple[str, str] | None:
    """Find the thinking/effort config option returned by ACP session/new or session/resume."""
    effort_categories = {"thought_level", "thinking_level", "reasoning_effort", "effort", "thinking"}
    effort_keywords = ("thought", "thinking", "effort", "reasoning")
    for opt in config_options:
        if not isinstance(opt, dict):
            continue
        opt_id = opt.get("id")
        if not isinstance(opt_id, str) or not opt_id:
            continue
        category = str(opt.get("category") or "").lower()
        name = str(opt.get("name") or "").lower()
        id_low = opt_id.lower()
        if category not in effort_categories and not any(
            kw in id_low or kw in name for kw in effort_keywords
        ):
            continue
        valid = _iter_option_values(opt.get("options"))
        if not valid:
            return opt_id, effort
        by_lower = {v.lower(): v for v in valid}
        candidates = _EFFORT_FALLBACKS.get(effort.lower(), (effort.lower(),))
        for cand in candidates:
            if cand in by_lower:
                return opt_id, by_lower[cand]
        return opt_id, effort
    return None


class Session:
    """One Antigravity ACP session and (while warm) its CLI process."""

    def __init__(self, key: str, bridge: McpBridge) -> None:
        self.key = key
        self.bridge = bridge
        self.lock = asyncio.Lock()
        self.client: AcpClient | None = None
        self.workspace: Path | None = None
        self.mcp_secret: str | None = None
        self.config: ProcessConfig | None = None
        self.agy_session_id: str | None = None
        self.tools: list[dict[str, Any]] = []
        self._config_options: list[dict[str, Any]] = []
        self.events: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self._buffered: collections.deque[dict[str, Any]] = collections.deque()
        self._prompt_task: asyncio.Task[None] | None = None
        # Tool calls emitted to Anemo awaiting results: call_id -> tool_name.
        self.awaiting: dict[str, str] = {}
        self.parked: dict[str, asyncio.Future[dict[str, Any]]] = {}
        # Results delivered before an MCP call parked (defensive parity with claude-runner).
        self.early: dict[str, dict[str, Any]] = {}
        self.in_turn = False
        self.last_used = time.monotonic()

    @property
    def alive(self) -> bool:
        return self.client is not None and self.client.alive

    # -- callbacks from MCP bridge & ACP client ---------------------------------

    async def _on_mcp_call(self, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        call_id = f"agy_{uuid.uuid4().hex[:16]}"
        if call_id in self.early:
            return self.early.pop(call_id)
        future: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()
        self.parked[call_id] = future
        self.awaiting[call_id] = name
        self.events.put_nowait({"type": "tool_call", "id": call_id, "name": name, "input": arguments})
        try:
            return await future
        finally:
            self.parked.pop(call_id, None)

    def _on_acp_update(self, event: dict[str, Any]) -> None:
        self.events.put_nowait(event)

    def _on_acp_exit(self, returncode: int | None, stderr_tail: str) -> None:
        self.events.put_nowait(
            {
                "type": EXIT,
                "returncode": returncode,
                "message": stderr_tail or f"Antigravity CLI stopped unexpectedly (code {returncode}).",
            }
        )

    # -- process lifecycle ------------------------------------------------------

    async def ensure(
        self,
        *,
        config: ProcessConfig,
        tools: list[dict[str, Any]],
        system: str,
        agy_session_id: str | None,
    ) -> dict[str, Any]:
        """Ensure an ACP process is ready for this turn. Returns the `session` event."""
        reason: str | None = None
        if self.alive:
            if agy_session_id != self.agy_session_id:
                reason = "other session"
            elif self.config != config:
                assert self.config is not None
                if self.config.tools_hash != config.tools_hash:
                    reason = "tools changed"
                elif self.config.model != config.model:
                    reason = "model changed"
                else:
                    reason = "effort changed"
            else:
                return {
                    "type": "session",
                    "agy_session_id": self.agy_session_id,
                    "start": "warm",
                    "model": config.model,
                }
            log.info("restarting agy session", extra={"ctx": {"key": self.key, "reason": reason}})
            await self.stop(reason)

        home = Path(launch.HOME)
        work_root = Path(launch.WORK_ROOT)
        launch.ensure_settings(home, work_root)

        if self.mcp_secret is not None:
            self.bridge.unregister(self.mcp_secret)
            self.mcp_secret = None
        secret, mcp_url = self.bridge.register(tools=tools, on_call=self._on_mcp_call)
        self.mcp_secret = secret
        self.workspace = launch.prepare_workspace(work_root, self.key, system, mcp_url, tools)

        self.tools = list(tools)
        self.config = config
        self.events = asyncio.Queue()
        self._buffered.clear()
        self.awaiting.clear()
        self.parked.clear()
        self.early.clear()
        self.in_turn = False
        self._prompt_task = None

        mcp_servers: list[dict[str, Any]] = (
            [
                {
                    "type": "http",
                    "name": launch.BRIDGE_NAME,
                    "url": mcp_url,
                    "headers": [],
                }
            ]
            if tools
            else []
        )
        allowed_mcp_tools = {str(t["name"]) for t in tools} | {PROXY_TOOL_NAME}
        client = AcpClient(
            workspace=self.workspace,
            cli_path=launch.CLI_PATH,
            allowed_mcp_tools=allowed_mcp_tools,
            on_update=self._on_acp_update,
            on_exit=self._on_acp_exit,
        )
        resuming = bool(agy_session_id)
        try:
            await client.start()
            await client.initialize()
            if agy_session_id:
                res = await client.session_resume(
                    agy_session_id, self.workspace, mcp_servers=mcp_servers
                )
                session_id = str(res.get("sessionId") or agy_session_id)
                start_kind = "resumed"
            else:
                res = await client.session_new(self.workspace, mcp_servers=mcp_servers)
                session_id = str(res.get("sessionId") or uuid.uuid4())
                start_kind = "new"
            self._config_options = list(res.get("configOptions") or [])
            if config.model:
                await client.session_set_model(session_id, config.model)
            if config.effort:
                matched = _resolve_effort_option(self._config_options, config.effort)
                if matched is not None:
                    await client.session_set_config_option(session_id, matched[0], matched[1])
        except AcpRpcError as exc:
            await client.stop(force=True)
            self.bridge.unregister(self.mcp_secret)
            self.mcp_secret = None
            if resuming and (exc.code == -32002 or "not found" in str(exc).lower()):
                raise RunnerError(str(exc), kind="resume_failed", retryable=False) from exc
            raise classify_error(str(exc), exc.code) from exc
        except Exception as exc:  # noqa: BLE001
            tail = client.stderr_summary()
            await client.stop(force=True)
            self.bridge.unregister(self.mcp_secret)
            self.mcp_secret = None
            if isinstance(exc, RunnerError):
                raise
            detail = tail or str(exc)
            classified = classify_error(detail, None)
            if classified.kind != "unknown":
                raise classified from exc
            raise RunnerError(
                f"Antigravity CLI did not start: {detail[:500]}", kind="start", retryable=True
            ) from exc

        self.client = client
        self.agy_session_id = session_id
        return {
            "type": "session",
            "agy_session_id": self.agy_session_id,
            "start": start_kind,
            "restart_reason": reason,
            "model": config.model,
        }

    async def stop(self, reason: str = "") -> None:
        """Stop the ACP process.

        If any tool calls are parked or a turn is active, kills the process via
        SIGTERM (force=True) BEFORE cancelling parked MCP futures so `agy` never
        sees a synthetic tool error and never fires an unwanted model request.
        """
        busy = bool(self.parked or self.awaiting or self.in_turn)
        client, self.client = self.client, None
        prompt_task, self._prompt_task = self._prompt_task, None
        secret, self.mcp_secret = self.mcp_secret, None

        if client is not None:
            if not busy and self.agy_session_id:
                await client.session_close(self.agy_session_id)
            await client.stop(force=busy)

        for future in list(self.parked.values()):
            if not future.done():
                future.set_exception(CallCancelledError())
        self.parked.clear()

        if prompt_task is not None and not prompt_task.done():
            prompt_task.cancel()
            with contextlib.suppress(BaseException):
                await prompt_task

        self.bridge.unregister(secret)
        self.awaiting.clear()
        self.early.clear()
        self.in_turn = False
        if client is not None:
            log.info("agy process stopped", extra={"ctx": {"key": self.key, "reason": reason}})

    # -- turn execution ---------------------------------------------------------

    async def _run_prompt(self, prompt_blocks: list[dict[str, Any]]) -> None:
        client = self.client
        session_id = self.agy_session_id
        if client is None or session_id is None:
            self.events.put_nowait({"type": EXIT, "message": "Antigravity CLI is not running."})
            return
        try:
            result = await client.session_prompt(session_id, prompt_blocks)
        except AcpRpcError as exc:
            self.events.put_nowait(
                {"type": "_prompt_error", "code": exc.code, "message": str(exc)}
            )
        except asyncio.CancelledError:
            raise
        except AcpError as exc:
            self.events.put_nowait({"type": EXIT, "message": str(exc)})
        except Exception as exc:  # noqa: BLE001
            self.events.put_nowait({"type": "_prompt_error", "code": None, "message": str(exc)})
        else:
            self.events.put_nowait({"type": "_prompt_done", "result": result})

    def _drain_stale_events(self) -> None:
        self._buffered.clear()
        while not self.events.empty():
            with contextlib.suppress(asyncio.QueueEmpty):
                self.events.get_nowait()

    async def send_message(self, content: list[dict[str, Any]]) -> None:
        """Start a new ACP session/prompt turn with user content blocks."""
        assert self.client is not None
        if self.in_turn or self.awaiting or self.parked:
            await self.interrupt()
        self._drain_stale_events()
        self.in_turn = True
        prompt_blocks = _to_acp_prompt(content)
        self._prompt_task = asyncio.create_task(self._run_prompt(prompt_blocks))

    def deliver_results(self, results: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Resolve parked MCP tool calls. Returns results whose calls are gone."""
        gone: list[dict[str, Any]] = []
        delivered: list[str] = []
        for r in results:
            call_id = r["tool_use_id"]
            mcp_result = {
                "content": to_mcp_content(r.get("content") or []),
                "isError": bool(r.get("is_error")),
            }
            future = self.parked.pop(call_id, None)
            if future is not None and not future.done():
                future.set_result(mcp_result)
                delivered.append(call_id)
            elif call_id in self.awaiting:
                self.early[call_id] = mcp_result
                delivered.append(call_id)
            else:
                gone.append(r)
            self.awaiting.pop(call_id, None)

        if gone and delivered:
            target = self.early.get(delivered[-1])
            if target is not None:
                target["content"].append({"type": "text", "text": "\n\n" + render_gone(gone)})
                gone = []
        return gone

    async def interrupt(self) -> None:
        """Cancel the active ACP prompt turn without triggering a follow-up request."""
        client = self.client
        session_id = self.agy_session_id
        if client is None or session_id is None:
            return
        with contextlib.suppress(AcpError):
            await client.session_cancel(session_id)
        prompt_task = self._prompt_task
        if prompt_task is not None and not prompt_task.done():
            timeout = PARKED_CANCEL_TIMEOUT_S if self.parked else DRAIN_TIMEOUT_S
            try:
                await asyncio.wait_for(asyncio.shield(prompt_task), timeout=timeout)
            except TimeoutError:
                await self.stop("interrupt did not end the turn")
                return
            except BaseException:  # noqa: BLE001
                pass
        for future in list(self.parked.values()):
            if not future.done():
                future.set_exception(CallCancelledError())
        self.parked.clear()
        self.awaiting.clear()
        self.early.clear()
        self.in_turn = False

    async def _next_event(self, timeout: float | None = None) -> dict[str, Any] | None:
        if self._buffered:
            return self._buffered.popleft()
        if timeout is None:
            return await self.events.get()
        try:
            return await asyncio.wait_for(self.events.get(), timeout=timeout)
        except TimeoutError:
            return None

    async def stream(self) -> AsyncIterator[dict[str, Any]]:
        """Yield runner events until a tool call batch parks or the ACP prompt ends."""
        last_usage: dict[str, int | None] | None = None
        emitted_text = False
        emitted_tools = False
        while True:
            ev = await self._next_event()
            if ev is None:
                continue
            kind = ev["type"]

            if kind in ("text", "thinking"):
                if kind == "text":
                    emitted_text = True
                yield ev
            elif kind == "usage":
                last_usage = {k: ev.get(k) for k in USAGE_KEYS}
                yield {"type": "usage", **last_usage}
            elif kind == "tool_call":
                emitted_tools = True
                yield ev
                # Short batch window to collect parallel MCP tool calls from this step.
                deadline = time.monotonic() + launch.TOOL_BATCH_S
                terminal: dict[str, Any] | None = None
                while True:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        break
                    nxt = await self._next_event(timeout=remaining)
                    if nxt is None:
                        break
                    nk = nxt["type"]
                    if nk == "tool_call":
                        emitted_tools = True
                        yield nxt
                        deadline = time.monotonic() + launch.TOOL_BATCH_S
                    elif nk in ("text", "thinking"):
                        if nk == "text":
                            emitted_text = True
                        yield nxt
                    elif nk == "usage":
                        last_usage = {k: nxt.get(k) for k in USAGE_KEYS}
                        yield {"type": "usage", **last_usage}
                    else:
                        terminal = nxt
                        break
                if terminal is not None:
                    self._buffered.appendleft(terminal)
                    continue
                if self.parked or self.awaiting:
                    yield {
                        "type": "end",
                        "reason": "tool_use",
                        "agy_session_id": self.agy_session_id,
                    }
                    return
            elif kind == "_prompt_done":
                self.in_turn = False
                self._prompt_task = None
                self.awaiting.clear()
                res = ev.get("result") or {}
                usage = extract_usage(res)
                if usage is not None and usage != last_usage:
                    yield {"type": "usage", **usage}
                reason = str(res.get("stopReason") or res.get("stop_reason") or "end_turn")
                if not emitted_text and not emitted_tools:
                    log.warning(
                        "agy prompt ended without text or tool calls",
                        extra={"ctx": {"key": self.key, "stop_reason": reason}},
                    )
                yield {"type": "end", "reason": reason, "agy_session_id": self.agy_session_id}
                return
            elif kind == "_prompt_error":
                self.in_turn = False
                self._prompt_task = None
                self.awaiting.clear()
                problem = classify_error(str(ev.get("message") or ""), ev.get("code"))
                yield {
                    "type": "error",
                    "message": str(problem),
                    "kind": problem.kind,
                    "retryable": problem.retryable,
                }
                return
            elif kind == EXIT:
                self.in_turn = False
                self._prompt_task = None
                self.awaiting.clear()
                self.client = None
                msg = str(ev.get("message") or "Antigravity CLI stopped unexpectedly.")
                classified = classify_error(msg, None)
                if classified.kind != "unknown":
                    yield {
                        "type": "error",
                        "message": str(classified),
                        "kind": classified.kind,
                        "retryable": classified.retryable,
                    }
                else:
                    yield {
                        "type": "error",
                        "message": msg[:500],
                        "kind": "process_exit",
                        "retryable": True,
                    }
                return


def render_gone(results: list[dict[str, Any]]) -> str:
    """Render tool results whose parked calls were lost across a process restart."""
    parts = []
    for r in results:
        text = "\n".join(
            str(b.get("text", "")) if b.get("type") != "image" else "[image]"
            for b in r.get("content") or []
        )
        label = "Error from" if r.get("is_error") else "Result of"
        parts.append(f"{label} {r.get('name') or 'tool'} ({r['tool_use_id']}):\n{text}")
    return (
        "[The tool calls above were completed by the system after an interruption. "
        "Their results:]\n\n" + "\n\n".join(parts)
    )

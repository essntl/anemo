"""agy-runner: lets Anemo use a Google AI subscription through the Antigravity CLI.

Only the worker talks to it (an internal Docker network plus a token, like
claude-runner and sandbox/execd). It holds the Antigravity ACP sessions; the
worker treats each one as a model whose tool calls come back to Anemo through
the loopback MCP bridge (see sessions.py and mcp_bridge.py).

API (all but /health need `Authorization: Bearer <token>`):
  POST   /sessions/{key}/turn       one model step of a session -> NDJSON events
  POST   /sessions/{key}/interrupt  cancel an in-flight turn
  DELETE /sessions/{key}            end the session's process
  GET    /models                    discovered models from `agy models`
  GET    /health                    {logged_in, cli_version, quota}

The token is random per start and written to RUNNER_TOKEN_FILE, a volume only
this container (read-write) and the worker (read-only) mount.

The login: `docker compose exec -it agy-runner agy acp --login`. The CLI keeps
it in ~/.gemini/ (the agy-config volume, mounted in this container only). This
service never reads, copies or logs antigravity-oauth-token.
"""

import asyncio
import json
import logging
import os
import re
import secrets
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

import launch
from mcp_bridge import McpBridge
from sessions import LOGIN_COMMAND, ProcessConfig, RunnerError, Session, digest, render_gone

log = logging.getLogger("agy-runner")
logging.basicConfig(
    level=os.environ.get("LOG_LEVEL", "INFO"), format="%(levelname)s %(name)s %(message)s"
)

TOKEN_FILE = os.environ.get("RUNNER_TOKEN_FILE", "/run/agy-runner/token")
MAX_PROCESSES = int(os.environ.get("RUNNER_MAX_PROCESSES", "4"))
LOCK_WAIT_S = float(os.environ.get("RUNNER_LOCK_WAIT_S", "30"))
HEALTH_CACHE_S = float(os.environ.get("RUNNER_HEALTH_CACHE_S", "60.0"))

_ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
_VERSION_RE = re.compile(r"\b(\d+\.\d+\.\d+(?:[.-][0-9A-Za-z.]+)?)\b")
_MODEL_SLUG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:\[\]/-]*$")

_token = os.environ.get("RUNNER_TOKEN") or secrets.token_urlsafe(32)
_bridge = McpBridge(host=launch.MCP_HOST, port=launch.MCP_PORT)
_sessions: dict[str, Session] = {}
_health: tuple[float, dict[str, Any]] | None = None
_cleanups: set[asyncio.Task[None]] = set()


def _write_token() -> None:
    if os.environ.get("RUNNER_TOKEN"):
        return  # tests pass the token directly
    path = Path(TOKEN_FILE)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(_token, encoding="utf-8")
    tmp.chmod(0o600)  # the worker runs as the same user (PUID) and mounts this read-only
    tmp.replace(path)


async def _ensure_bridge() -> McpBridge:
    if not _bridge.started:
        await _bridge.start()
    return _bridge


async def _evict_idle() -> None:
    while True:
        await asyncio.sleep(30)
        now = time.monotonic()
        for key, s in list(_sessions.items()):
            if not s.lock.locked() and now - s.last_used > launch.IDLE_S:
                # Parked calls are stopped with SIGTERM (force=True): no extra request.
                await s.stop("idle")
                _sessions.pop(key, None)


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    _write_token()
    work_root = Path(launch.WORK_ROOT)
    work_root.mkdir(parents=True, exist_ok=True)
    launch.ensure_settings(Path(launch.HOME), work_root)
    await _ensure_bridge()
    task = asyncio.create_task(_evict_idle())
    yield
    task.cancel()
    with suppress(BaseException):
        await task
    await asyncio.gather(*(s.stop("shutdown") for s in _sessions.values()), return_exceptions=True)
    _sessions.clear()
    await _bridge.stop()


app = FastAPI(title="agy-runner", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


def _check_auth(request: Request) -> None:
    given = request.headers.get("authorization", "")
    if not secrets.compare_digest(given, f"Bearer {_token}"):
        raise HTTPException(status_code=401, detail="bad token")


class ToolIn(BaseModel):
    name: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_.-]+$")
    description: str = ""
    input_schema: dict[str, Any] = Field(default_factory=lambda: {"type": "object"})


class ToolResultIn(BaseModel):
    tool_use_id: str = Field(min_length=1, max_length=200)
    name: str = ""
    content: list[dict[str, Any]] = Field(default_factory=list)  # text / image blocks
    is_error: bool = False


class MessageInput(BaseModel):
    type: Literal["message"] = "message"
    content: list[dict[str, Any]] = Field(min_length=1)
    uuid: str | None = None


class ResultsInput(BaseModel):
    type: Literal["tool_results"] = "tool_results"
    results: list[ToolResultIn] = Field(min_length=1)


class TurnIn(BaseModel):
    model: str = Field(min_length=1, max_length=200, pattern=r"^[A-Za-z0-9_.:\[\]/-]+$")
    effort: Literal["off", "low", "medium", "high", "xhigh", "max"] | None = None
    system: str = ""
    tools: list[ToolIn] = Field(default_factory=list)
    agy_session_id: str | None = Field(None, min_length=1, max_length=200, pattern=r"^[A-Za-z0-9_.:-]+$")
    input: MessageInput | ResultsInput = Field(discriminator="type")


def _clean_content(blocks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Only text and base64 images reach the CLI."""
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
                        "source": {
                            "type": "base64",
                            "media_type": str(src.get("media_type") or src.get("mimeType") or "image/png"),
                            "data": str(src.get("data", "")),
                        },
                    }
                )
            elif "data" in b:
                out.append(
                    {
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": str(b.get("media_type") or b.get("mimeType") or "image/png"),
                            "data": str(b.get("data", "")),
                        },
                    }
                )
    if not out:
        raise HTTPException(status_code=400, detail="no text or image content")
    return out


def _line(event: dict[str, Any]) -> bytes:
    return (json.dumps(event, separators=(",", ":")) + "\n").encode("utf-8")


async def _make_room() -> None:
    """Keep at most MAX_PROCESSES warm processes by evicting LRU idle sessions."""
    warm = [s for s in _sessions.values() if s.alive and not s.lock.locked()]
    warm.sort(key=lambda s: s.last_used)
    while len([s for s in _sessions.values() if s.alive]) >= MAX_PROCESSES and warm:
        victim = warm.pop(0)
        await victim.stop("too many processes")


async def _interrupt_then_release(session: Session) -> None:
    try:
        await session.interrupt()
    except Exception:  # noqa: BLE001 - the session lock must always be released
        log.warning("interrupt failed", extra={"ctx": {"key": session.key}}, exc_info=True)
        with suppress(Exception):
            await session.stop("interrupt failed")
    finally:
        session.lock.release()


async def _turn_events(session: Session, body: TurnIn) -> AsyncIterator[bytes]:
    tools = [t.model_dump() for t in sorted(body.tools, key=lambda t: t.name)]
    config = ProcessConfig(
        model=body.model,
        effort=body.effort,
        tools_hash=digest(tools),
    )
    try:
        await asyncio.wait_for(session.lock.acquire(), LOCK_WAIT_S)
    except TimeoutError:
        yield _line(
            {
                "type": "error",
                "kind": "busy",
                "retryable": True,
                "message": "This Antigravity session is busy with another request.",
            }
        )
        return
    finished = False
    try:
        await _ensure_bridge()
        session.last_used = time.monotonic()
        if not session.alive:
            await _make_room()
        try:
            yield _line(
                await session.ensure(
                    config=config,
                    tools=tools,
                    system=body.system,
                    agy_session_id=body.agy_session_id,
                )
            )
        except RunnerError as exc:
            yield _line(
                {
                    "type": "error",
                    "message": str(exc),
                    "kind": exc.kind,
                    "retryable": exc.retryable,
                }
            )
            return
        if isinstance(body.input, MessageInput):
            await session.send_message(_clean_content(body.input.content))
        else:
            gone = session.deliver_results([r.model_dump() for r in body.input.results])
            if gone:
                yield _line({"type": "note", "calls_gone": [g["tool_use_id"] for g in gone]})
                await session.send_message([{"type": "text", "text": render_gone(gone)}])
        # From here on the session has the input; a retry must not send it again.
        yield _line({"type": "accepted"})
        async for event in session.stream():
            yield _line(event)
            if event["type"] in ("end", "error"):
                finished = True
    except Exception as exc:  # noqa: BLE001 - the worker gets a readable error
        log.exception("turn failed", extra={"ctx": {"key": session.key}})
        yield _line(
            {
                "type": "error",
                "message": f"agy-runner: {type(exc).__name__}: {exc}"[:500],
                "kind": "runner",
                "retryable": True,
            }
        )
    finally:
        session.last_used = time.monotonic()
        if not finished and session.alive and session.in_turn and not session.parked:
            task = asyncio.create_task(_interrupt_then_release(session))
            _cleanups.add(task)
            task.add_done_callback(_cleanups.discard)
        else:
            session.lock.release()


@app.post("/sessions/{key}/turn")
async def turn(key: str, body: TurnIn, request: Request) -> StreamingResponse:
    _check_auth(request)
    if not 1 <= len(key) <= 200:
        raise HTTPException(status_code=400, detail="bad session key")
    session = _sessions.setdefault(key, Session(key, _bridge))
    return StreamingResponse(_turn_events(session, body), media_type="application/x-ndjson")


@app.post("/sessions/{key}/interrupt", status_code=204)
async def interrupt(key: str, request: Request) -> None:
    _check_auth(request)
    session = _sessions.get(key)
    if session is not None and session.alive:
        await session.interrupt()


@app.delete("/sessions/{key}", status_code=204)
async def close(key: str, request: Request) -> None:
    _check_auth(request)
    session = _sessions.pop(key, None)
    if session is not None:
        await session.stop("closed")


# -- CLI probing (/health, /models) --------------------------------------------


def _strip_ansi(text: str) -> str:
    return _ANSI_RE.sub("", text)


def parse_version(text: str) -> str | None:
    clean = _strip_ansi(text).strip()
    if not clean:
        return None
    m = _VERSION_RE.search(clean)
    if m:
        return m.group(1)
    return clean.split()[0]


def parse_usage(code: int, stdout: str, stderr: str = "") -> tuple[bool, dict[str, Any] | None]:
    """Parse `agy usage --output-format json` into (logged_in, quota).

    Defensively handles both `command.data.groups` and top-level `groups` (or
    `data.groups`). Returns `(False, None)` when not logged in or unparseable.
    """
    if code != 0:
        return False, None
    clean = _strip_ansi(stdout).strip()
    if not clean:
        return False, None
    data: Any = None
    try:
        data = json.loads(clean)
    except ValueError:
        idx = clean.find("{")
        if idx != -1:
            with suppress(ValueError):
                data = json.loads(clean[idx:])
    if not isinstance(data, dict):
        return False, None

    if data.get("error") or data.get("logged_in") is False or data.get("loggedIn") is False:
        return False, None
    cmd = data.get("command")
    if isinstance(cmd, dict) and (cmd.get("error") or cmd.get("status") == "error"):
        return False, None

    groups: Any = None
    if isinstance(cmd, dict) and isinstance(cmd.get("data"), dict):
        groups = cmd["data"].get("groups")
    if groups is None and isinstance(data.get("data"), dict):
        groups = data["data"].get("groups")
    if groups is None:
        groups = data.get("groups")

    if isinstance(groups, list):
        return True, {"groups": groups}
    return True, None


def parse_models(text: str) -> list[dict[str, str]]:
    """Parse `agy models` output lines of the form `<slug>  <display name>`."""
    clean = _strip_ansi(text)
    models: list[dict[str, str]] = []
    seen: set[str] = set()
    header_slugs = {"model", "models", "slug", "id", "key", "model_key"}
    header_names = {"name", "display name", "display_name", "description", "label"}

    for raw_line in clean.splitlines():
        line = raw_line.strip()
        if not line or line.endswith(":"):
            continue
        if set(line) <= set("-=_─━ "):
            continue
        # Strip optional active/bullet prefix such as `* `, `> `, `• `, `- `.
        for prefix in ("* ", "> ", "• ", "- "):
            if line.startswith(prefix):
                line = line[len(prefix) :].strip()
                break
        parts = re.split(r"\s{2,}|\t+", line, maxsplit=1)
        if len(parts) != 2:
            continue
        slug, display = parts[0].strip(), parts[1].strip()
        if not slug or not display:
            continue
        if slug.lower() in header_slugs and display.lower() in header_names:
            continue
        if not _MODEL_SLUG_RE.fullmatch(slug):
            continue
        if slug in seen:
            continue
        seen.add(slug)
        models.append({"model_key": slug, "display_name": display})
    return models


async def _cli(*args: str, timeout: float = 20.0) -> tuple[int, str, str]:
    work_root = Path(launch.WORK_ROOT)
    work_root.mkdir(parents=True, exist_ok=True)
    proc = await asyncio.create_subprocess_exec(
        launch.CLI_PATH,
        *args,
        cwd=str(work_root),
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        out, err = await asyncio.wait_for(proc.communicate(), timeout)
    except TimeoutError:
        with suppress(ProcessLookupError):
            proc.kill()
        with suppress(Exception):
            await proc.wait()
        return -1, "", "timed out"
    return (
        proc.returncode or 0,
        out.decode("utf-8", errors="replace"),
        err.decode("utf-8", errors="replace"),
    )


@app.get("/health")
async def health() -> dict[str, Any]:
    """Whether the CLI is signed in, its version, and quota summary (cached 60 s)."""
    global _health
    if _health is not None and time.monotonic() - _health[0] < HEALTH_CACHE_S:
        return _health[1]
    _, version_out, _ = await _cli("--version")
    code, usage_out, usage_err = await _cli("usage", "--output-format", "json")
    logged_in, quota = parse_usage(code, usage_out, usage_err)
    result: dict[str, Any] = {
        "logged_in": logged_in,
        "cli_version": parse_version(version_out),
        "quota": quota,
    }
    _health = (time.monotonic(), result)
    return result


@app.get("/models")
async def models(request: Request) -> dict[str, Any]:
    """Discover available Antigravity models via `agy models`."""
    _check_auth(request)
    code, out, err = await _cli("models")
    combined = f"{out}\n{err}".lower()
    if code != 0 or any(
        m in combined for m in ("not logged in", "please sign in", "authentication required", "authentication expired")
    ):
        raise HTTPException(
            status_code=503,
            detail=f"Antigravity CLI is not signed in. Run `{LOGIN_COMMAND}`.",
        )
    return {"models": parse_models(out)}

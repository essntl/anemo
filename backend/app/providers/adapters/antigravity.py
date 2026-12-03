"""Google AI subscription through Antigravity ACP (provider type "antigravity").

Antigravity runs in the agy-runner container through the official ACP interface
(`agy acp`) and runs its own agent loop. Anemo's instructions go into the session's
workspace rules (`AGENTS.md`), and Anemo's tools connect as an MCP server
(`.agents/mcp_config.json`). When the model calls an Anemo tool, the runner parks
the MCP call and yields a ToolCall here so Anemo's runtime runs it through
ToolExecutor and PolicyEngine (allow / ask / deny), then returns the result on the
next request.

Strict Antigravity Terms §6 guardrails:
- Never runs stateless one-off requests (requires `session_key`; the router also
  excludes `antigravity` models from titles, memory, summaries and other one-shots).
- Never extracts or handles OAuth credentials (login lives only in `agy-config`).
- Keeps a minimal session ledger in Postgres (`agy_sessions`) so each turn sends
  only the new user message or the new tool results.
"""

import hashlib
import json
import logging
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any

from app import agy_runner_client as runner
from app.providers.antigravity_models import subscription_models
from app.providers.base import (
    ChatRequest,
    DiscoveredModel,
    Done,
    EmbedResult,
    ImageBlock,
    Message,
    ProviderConfig,
    ProviderError,
    ProviderEvent,
    ReasoningDelta,
    ReasoningEffort,
    StopReason,
    TextBlock,
    TextDelta,
    ToolCall,
    ToolResultBlock,
    ToolUseBlock,
    TranscriptionResult,
    Usage,
)

log = logging.getLogger(__name__)

STATE_VERSION = 1
MAX_CATCHUP_CHARS = 400_000

_STOP: dict[str, StopReason] = {
    "end_turn": "end",
    "stop_sequence": "end",
    "tool_use": "tool_use",
    "max_tokens": "max_tokens",
    "refusal": "refusal",
    "cancelled": "end",
}


def runner_effort(effort: ReasoningEffort | None) -> str | None:
    """Antigravity thinking level for a reasoning effort: no 'off', so map to 'low'."""
    return "low" if effort == "off" else effort


def _fp(blocks: list[Any]) -> str:
    raw = json.dumps([b.model_dump() for b in blocks], sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode()).hexdigest()[:24]


def _hash(value: Any) -> str:
    raw = value if isinstance(value, str) else json.dumps(value, sort_keys=True, default=str)
    return hashlib.sha256((raw or "").encode()).hexdigest()[:24]


def _has_results(m: Message) -> bool:
    return any(isinstance(b, ToolResultBlock) for b in m.content)


def to_input_blocks(blocks: list[Any]) -> list[dict[str, Any]]:
    """Text and images for a prompt sent to agy-runner."""
    out: list[dict[str, Any]] = []
    for b in blocks:
        if isinstance(b, TextBlock) and b.text:
            out.append({"type": "text", "text": b.text})
        elif isinstance(b, ImageBlock):
            out.append(
                {
                    "type": "image",
                    "source": {"type": "base64", "media_type": b.media_type, "data": b.data},
                }
            )
    return out


def _render_message(m: Message) -> str:
    parts: list[str] = []
    for b in m.content:
        if isinstance(b, TextBlock):
            parts.append(b.text)
        elif isinstance(b, ImageBlock):
            parts.append("[image]")
        elif isinstance(b, ToolUseBlock):
            parts.append(f"[tool call {b.name} ({b.id}): {json.dumps(b.input, default=str)}]")
        elif isinstance(b, ToolResultBlock):
            label = "error" if b.is_error else "result"
            parts.append(f"[tool {label} ({b.tool_use_id}): {b.content}]")
    return "\n".join(p for p in parts if p)


def render_catchup(messages: list[Message], *, cut: bool = True) -> str:
    """Messages the session has not seen, rendered as context before the new message."""
    rendered = [f"[{m.role}]\n{_render_message(m)}" for m in messages]
    omitted = 0
    if cut:
        while rendered and sum(len(r) for r in rendered) > MAX_CATCHUP_CHARS:
            rendered.pop(0)
            omitted += 1
    head = (
        "<earlier_conversation>\n"
        "These messages of this conversation were exchanged without you (another mode "
        "or model answered them, or your earlier session could not be continued). They "
        "are context for the message after this block, not new requests.\n"
    )
    if omitted:
        head += f"({omitted} older messages are left out to save space.)\n"
    return head + "\n\n" + "\n\n".join(rendered) + "\n</earlier_conversation>"


@dataclass
class Plan:
    kind: str  # "message" | "results"
    content: list[dict[str, Any]] = field(default_factory=list)
    results: list[dict[str, Any]] = field(default_factory=list)
    new_session: bool = False
    add: list[dict[str, Any]] = field(default_factory=list)
    run: dict[str, Any] = field(default_factory=dict)


def _entries_for(m: Message, *, catchup: bool) -> list[dict[str, Any]]:
    if m.role == "assistant" and not catchup:
        return [{"r": "own", "done": True}]
    return [{"r": "u" if m.role == "user" else "a", "fp": _fp(m.content), "n": len(m.content)}]


def match(messages: list[Message], ledger: list[dict[str, Any]]) -> tuple[int, bool]:
    """Match `messages` against what the session already saw. Returns (matched_idx, fits)."""
    i = k = 0
    while i < len(messages) and k < len(ledger):
        m, e = messages[i], ledger[k]
        if e["r"] == "own":
            if m.role == "assistant":
                i += 1
                k += 1
                continue
            if not e.get("done"):
                k += 1
                continue
            return i, False
        want = "u" if m.role == "user" else "a"
        if e["r"] != want or e["fp"] != _fp(m.content):
            return i, False
        i += 1
        k += 1
    while k < len(ledger) and ledger[k]["r"] == "own" and not ledger[k].get("done"):
        k += 1
    return i, k == len(ledger)


def plan(state: dict[str, Any], req: ChatRequest) -> Plan:
    """Compute the delta to send for `req`, given what the session has seen. Pure."""
    msgs = req.messages
    j = max((i for i, m in enumerate(msgs) if m.role == "user" and not _has_results(m)), default=0)
    conv, tail = msgs[: j + 1], msgs[j + 1 :]
    ledger: list[dict[str, Any]] = list(state.get("ledger") or [])
    run = dict(state.get("run") or {})
    has_session = bool(state.get("agy_session_id"))

    new_session = not has_session
    if new_session:
        ledger, run = [], {}
    else:
        _, fits = match(conv, ledger)
        if not fits:
            # Edited or removed history: start a fresh session cleanly.
            new_session, ledger, run = True, [], {}

    if not new_session and not tail and not run.get("pending"):
        matched_i, _ = match(conv, ledger)
        last_own = next((e for e in reversed(ledger) if e["r"] == "own"), None)
        if matched_i == len(conv) and last_own is not None and last_own.get("done"):
            # Regenerating an answer: start a fresh session without the old answer.
            new_session, ledger, run = True, [], {}

    used_i = match(conv, ledger)[0] if ledger else 0
    unseen = conv[used_i:]

    if unseen:
        before, new = unseen[:-1], unseen[-1]
        blocks: list[dict[str, Any]] = []
        if before:
            blocks.append({"type": "text", "text": render_catchup(before)})
        blocks.extend(to_input_blocks(new.content))
        if tail:
            blocks.append({"type": "text", "text": render_catchup(tail, cut=False)})
        add = [e for m in before for e in _entries_for(m, catchup=True)]
        add.append({"r": "u", "fp": _fp(new.content), "n": len(new.content)})
        add.append({"r": "own", "done": False})
        return Plan(
            kind="message",
            content=blocks,
            new_session=new_session,
            add=add,
            run={"input_fp": _fp(new.content), "tail": len(tail), "pending": []},
        )

    # Newest user message was already sent: check if we have the matching tool results.
    accounted = int(run.get("tail", 0)) if run.get("input_fp") == _fp(conv[-1].content) else 0
    new_tail = tail[accounted:]
    pending = list(run.get("pending") or [])
    if (
        len(new_tail) == 2
        and new_tail[0].role == "assistant"
        and pending
        and {b.id for b in new_tail[0].content if isinstance(b, ToolUseBlock)} == set(pending)
    ):
        results_msg = new_tail[1]
        by_id = {b.tool_use_id: b for b in results_msg.content if isinstance(b, ToolResultBlock)}
        if set(by_id) == set(pending):
            names = {b.id: b.name for b in new_tail[0].content if isinstance(b, ToolUseBlock)}
            extra = [b for b in results_msg.content if not isinstance(b, ToolResultBlock)]
            results: list[dict[str, Any]] = [
                {
                    "tool_use_id": cid,
                    "name": names.get(cid, ""),
                    "content": [{"type": "text", "text": by_id[cid].content}],
                    "is_error": by_id[cid].is_error,
                }
                for cid in pending
            ]
            for b in extra:
                if isinstance(b, TextBlock) and b.text:
                    results[-1]["content"].append({"type": "text", "text": b.text})
                elif isinstance(b, ImageBlock):
                    results[-1]["content"].append(
                        {"type": "image", "media_type": b.media_type, "data": b.data}
                    )
            return Plan(
                kind="results",
                results=results,
                new_session=new_session,
                run={**run, "tail": len(tail), "pending": []},
            )

    # Fallback model handled earlier tool steps or an earlier attempt failed before finishing:
    # start a fresh session with the full conversation rendered cleanly (no synthetic prompts).
    before_all, last_user = conv[:-1], conv[-1]
    blocks = []
    if before_all:
        blocks.append({"type": "text", "text": render_catchup(before_all)})
    blocks.extend(to_input_blocks(last_user.content))
    if tail:
        blocks.append({"type": "text", "text": render_catchup(tail, cut=False)})
    add = [e for m in before_all for e in _entries_for(m, catchup=True)]
    add.append({"r": "u", "fp": _fp(last_user.content), "n": len(last_user.content)})
    add.append({"r": "own", "done": False})
    return Plan(
        kind="message",
        content=blocks,
        new_session=True,
        add=add,
        run={"input_fp": _fp(last_user.content), "tail": len(tail), "pending": []},
    )


class StateStore:
    """Where the Antigravity session ledger is kept: Postgres (agy_sessions). Tests swap it."""

    async def load(self, key: str) -> dict[str, Any]:
        from app.core.db import get_sessionmaker
        from app.features.providers.models import AgySession

        async with get_sessionmaker()() as db:
            row = await db.get(AgySession, key)
            if row is None:
                return {}
            return {**row.state, "agy_session_id": row.agy_session_id, "model": row.model}

    async def save(self, key: str, state: dict[str, Any]) -> None:
        from sqlalchemy import func
        from sqlalchemy.dialects.postgresql import insert

        from app.core.db import get_sessionmaker
        from app.features.providers.models import AgySession

        values = {
            "session_key": key,
            "agy_session_id": state.get("agy_session_id"),
            "model": state.get("model") or "",
            "state": {k: v for k, v in state.items() if k not in ("agy_session_id", "model")},
        }
        stmt = insert(AgySession).values(**values)
        stmt = stmt.on_conflict_do_update(
            index_elements=["session_key"],
            set_={k: stmt.excluded[k] for k in ("agy_session_id", "model", "state")}
            | {"updated_at": func.now()},
        )
        async with get_sessionmaker()() as db:
            await db.execute(stmt)
            await db.commit()


store: StateStore = StateStore()


def _error(event: dict[str, Any]) -> ProviderError:
    kind = event.get("kind") or "unknown"
    status = {
        "usage_limit": 429,
        "rate_limit": 429,
        "auth": 401,
        "invalid": 400,
        "server": 500,
    }.get(kind)
    retryable = bool(event.get("retryable")) and kind != "usage_limit"
    err = ProviderError(
        event.get("message") or "Antigravity reported an error", retryable=retryable, status=status
    )
    err.kind = kind  # type: ignore[attr-defined]
    return err


class _Retry(Exception):
    """Resume failed before input was accepted: retry once with a new session."""


class AntigravityAdapter:
    """Drives Antigravity ACP sessions through the agy-runner container."""

    def __init__(self, cfg: ProviderConfig) -> None:
        self.cfg = cfg

    async def stream_chat(self, req: ChatRequest) -> AsyncIterator[ProviderEvent]:
        if not req.session_key:
            # Strict Antigravity Terms §6(b): never use agy as a stateless raw model proxy.
            raise ProviderError(
                "Antigravity subscription models require a session and cannot be used for "
                "one-off background requests.",
                retryable=False,
            )
        async for ev in self._session_turn(req):
            yield ev

    async def _session_turn(self, req: ChatRequest) -> AsyncIterator[ProviderEvent]:
        assert req.session_key is not None
        key = req.session_key
        state = await store.load(key)
        if state.get("v") != STATE_VERSION:
            state = {}

        tools: list[dict[str, Any]] = [
            {"name": t.name, "description": t.description, "input_schema": t.input_schema}
            for t in sorted(req.tools, key=lambda t: t.name)
        ]
        system = req.system or ""
        sys_hash = _hash(system)

        # New model or changed system rules (AGENTS.md is read on session start) -> fresh session.
        if state.get("agy_session_id") and (
            state.get("model") != req.model or state.get("system_hash") != sys_hash
        ):
            state = {}

        for attempt in (0, 1):
            p = plan(state, req)
            if p.new_session:
                state = {"v": STATE_VERSION, "model": req.model, "system_hash": sys_hash}
            turn = _Turn(state, p, req.model, sys_hash)
            body: dict[str, Any] = {
                "model": req.model,
                "effort": runner_effort(req.reasoning_effort),
                "system": system,
                "tools": tools,
                "agy_session_id": None if p.new_session else state.get("agy_session_id"),
                "input": (
                    {"type": "tool_results", "results": p.results}
                    if p.kind == "results"
                    else {"type": "message", "content": p.content}
                ),
            }
            try:
                async for out in self._events(key, body, turn, can_retry=attempt == 0):
                    yield out
                return
            except _Retry:
                state = {}

    async def _events(
        self, key: str, body: dict[str, Any], turn: "_Turn", *, can_retry: bool
    ) -> AsyncIterator[ProviderEvent]:
        done = False
        try:
            async for ev in runner.turn(key, body):
                kind = ev.get("type")
                if kind == "session":
                    turn.on_session(ev)
                elif kind == "accepted":
                    turn.on_accepted()
                    await store.save(key, turn.state)
                elif kind == "text":
                    if ev.get("text"):
                        yield TextDelta(text=ev["text"])
                elif kind == "thinking":
                    if ev.get("text"):
                        yield ReasoningDelta(text=ev["text"])
                elif kind == "tool_call":
                    turn.on_tool_call(ev["id"])
                    yield ToolCall(id=ev["id"], name=ev["name"], arguments=ev.get("input") or {})
                elif kind == "usage":
                    yield Usage(
                        input_tokens=ev.get("input_tokens"),
                        output_tokens=ev.get("output_tokens"),
                        reasoning_tokens=ev.get("reasoning_tokens"),
                        cached_tokens=ev.get("cached_tokens"),
                        meta={"agy_session_id": turn.state.get("agy_session_id")},
                    )
                elif kind == "note":
                    if ev.get("calls_gone"):
                        log.info(
                            "antigravity session resumed after parked calls were evicted",
                            extra={"ctx": {"session_key": key, "calls": ev["calls_gone"]}},
                        )
                elif kind == "end":
                    done = True
                    reason = _STOP.get(ev.get("reason") or "end_turn", "end")
                    turn.on_end(reason, ev.get("agy_session_id"))
                    await store.save(key, turn.state)
                    yield Done(stop_reason=reason)
                elif kind == "error":
                    done = True
                    if ev.get("kind") == "resume_failed" and not turn.accepted and can_retry:
                        raise _Retry()
                    raise _error(ev)
        except runner.RunnerUnavailable as exc:
            done = True
            raise ProviderError(str(exc), retryable=False) from exc
        finally:
            if not done and turn.accepted:
                try:
                    await runner.interrupt(key)
                except Exception:  # noqa: BLE001 - best effort on cancel
                    log.debug("interrupt on cancel failed", exc_info=True)
            if turn.accepted:
                await store.save(key, turn.state)

    async def embed(self, model: str, texts: list[str]) -> EmbedResult:
        raise ProviderError(
            "Google AI subscription (Antigravity) does not support embeddings. "
            "Configure another provider for embeddings.",
            retryable=False,
        )

    async def transcribe(
        self,
        model: str,
        audio: bytes,
        *,
        filename: str,
        content_type: str,
        language: str | None = None,
        prompt: str | None = None,
    ) -> TranscriptionResult:
        raise ProviderError(
            "Google AI subscription (Antigravity) does not support speech to text.",
            retryable=False,
        )

    async def list_models(self) -> list[DiscoveredModel]:
        return await subscription_models()


class _Turn:
    """Applies runner events to one session's persisted state."""

    def __init__(self, state: dict[str, Any], p: Plan, model: str, system_hash: str) -> None:
        self.state: dict[str, Any] = {
            **state,
            "v": STATE_VERSION,
            "model": model,
            "system_hash": system_hash,
            "ledger": list(state.get("ledger") or []),
            "run": dict(state.get("run") or {}),
        }
        self.plan = p
        self.accepted = False
        self.pending: list[str] = []

    def on_session(self, ev: dict[str, Any]) -> None:
        if ev.get("agy_session_id"):
            self.state["agy_session_id"] = ev["agy_session_id"]

    def on_accepted(self) -> None:
        self.accepted = True
        self.state["ledger"].extend(self.plan.add)
        self.state["run"] = dict(self.plan.run)
        self.state["last_at"] = time.time()

    def on_tool_call(self, call_id: str) -> None:
        self.pending.append(call_id)
        self.state["run"]["pending"] = list(self.pending)

    def on_end(self, reason: StopReason, session_id: str | None = None) -> None:
        if session_id:
            self.state["agy_session_id"] = session_id
        self.state["last_at"] = time.time()
        if reason == "tool_use":
            self.state["run"]["pending"] = list(self.pending)
            return
        self.state["run"] = {}
        for entry in reversed(self.state["ledger"]):
            if entry.get("r") == "own":
                entry["done"] = True
                break

"""A stand-in for the agy-runner container so the antigravity adapter and runtime
can be tested without a Google sign-in or running container.
"""

import uuid
from collections import deque
from collections.abc import AsyncIterator
from typing import Any

from app import agy_runner_client
from app.providers.adapters import antigravity


def say(text: str) -> list[dict[str, Any]]:
    return [{"type": "text", "text": text}]


def call(name: str, call_id: str | None = None, **args: Any) -> dict[str, Any]:
    return {
        "type": "tool_call",
        "id": call_id or f"agy_{uuid.uuid4().hex[:10]}",
        "name": name,
        "input": args,
    }


class MemoryStore(antigravity.StateStore):
    def __init__(self) -> None:
        self.rows: dict[str, dict[str, Any]] = {}

    async def load(self, key: str) -> dict[str, Any]:
        return dict(self.rows.get(key, {}))

    async def save(self, key: str, state: dict[str, Any]) -> None:
        self.rows[key] = dict(state)


class FakeAgyRunner:
    def __init__(self) -> None:
        self.replies: deque[list[dict[str, Any]]] = deque()
        self.bodies: list[dict[str, Any]] = []
        self.keys: list[str] = []
        self.parked: dict[str, set[str]] = {}
        self.sessions: set[str] = set()
        self.interrupts: list[str] = []
        self.fail_next: dict[str, Any] | None = None
        self.fail_starts: deque[dict[str, Any]] = deque()

    def evict_all(self) -> None:
        """Simulates idle eviction: processes stop and parked calls vanish."""
        self.parked.clear()

    async def turn(self, key: str, body: dict[str, Any]) -> AsyncIterator[dict[str, Any]]:
        self.bodies.append(body)
        self.keys.append(key)
        if self.fail_starts:
            yield self.fail_starts.popleft()
            return
        sid = body.get("agy_session_id")
        if sid and sid in self.sessions:
            restarted = sid not in self.parked
        else:
            restarted, sid = False, str(uuid.uuid4())
        self.sessions.add(sid)
        yield {"type": "session", "agy_session_id": sid, "restarted": restarted, "reason": None}
        parked = self.parked.setdefault(sid, set())
        data = body["input"]
        if data["type"] == "message":
            parked.clear()
        else:
            ids = [r["tool_use_id"] for r in data["results"]]
            gone = [i for i in ids if i not in parked]
            if gone:
                yield {"type": "note", "calls_gone": gone}
            parked.clear()
        yield {"type": "accepted"}
        if self.fail_next is not None:
            event, self.fail_next = self.fail_next, None
            yield event
            return
        reply = self.replies.popleft() if self.replies else say("ok")
        calls = []
        for ev in reply:
            if ev["type"] == "tool_call":
                calls.append(ev["id"])
            yield ev
        yield {
            "type": "usage",
            "input_tokens": 120,
            "output_tokens": 25,
            "reasoning_tokens": 10,
            "cached_tokens": 0 if len(self.bodies) == 1 else 90,
            "model": body["model"],
        }
        if calls:
            parked.update(calls)
            yield {"type": "end", "reason": "tool_use", "agy_session_id": sid}
        else:
            yield {"type": "end", "reason": "end_turn", "agy_session_id": sid}

    async def interrupt(self, key: str) -> None:
        self.interrupts.append(key)

    def install(self, monkeypatch: Any, *, memory_store: bool = False) -> MemoryStore | None:
        monkeypatch.setattr(agy_runner_client, "turn", self.turn)
        monkeypatch.setattr(agy_runner_client, "interrupt", self.interrupt)
        if memory_store:
            mem = MemoryStore()
            monkeypatch.setattr(antigravity, "store", mem)
            return mem
        return None

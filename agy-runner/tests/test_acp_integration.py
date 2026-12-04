"""End-to-end integration tests for agy-runner against fake_agy.py.

Uses `httpx.AsyncClient(transport=httpx.ASGITransport(app=app.app))` with the
real loopback Streamable HTTP MCP bridge on an ephemeral port (`RUNNER_MCP_PORT=0`)
and `cli_exec.py` wrapping `tests/fake_agy.py` so the full production stack
(auth, env allowlisting, settings.json, workspace prep, ACP stdio, MCP HTTP tool
parking, resume, permission decline, error classification, interrupt) is tested.
"""

import asyncio
import json
import sys
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import httpx
import pytest
import pytest_asyncio

import app
import launch
from mcp_bridge import McpBridge

ROOT = Path(__file__).resolve().parents[1]
FAKE_AGY = ROOT / "tests" / "fake_agy.py"
TOKEN = "test-agy-runner-token"

TOOLS = [
    {
        "name": "read_file",
        "description": "Read a workspace file.",
        "input_schema": {
            "type": "object",
            "properties": {"path": {"type": "string"}},
            "required": ["path"],
        },
    },
    {
        "name": "write_note",
        "description": "Write a note.",
        "input_schema": {
            "type": "object",
            "properties": {"text": {"type": "string"}},
            "required": ["text"],
        },
    },
]

DECOY_ENV = {
    "GEMINI_API_KEY": "decoy-gemini-key",
    "GOOGLE_API_KEY": "decoy-google-key",
    "GOOGLE_APPLICATION_CREDENTIALS": "/tmp/decoy-adc.json",
    "AGY_LLM_GATEWAY_URL": "http://decoy.invalid",
    "ANTHROPIC_API_KEY": "sk-ant-decoy",
    "OPENAI_API_KEY": "sk-openai-decoy",
    "APP_SECRET_KEY": "decoy-app-secret",
    "DATABASE_URL": "postgresql://decoy",
    "POSTGRES_PASSWORD": "decoy-pg",
}


class Harness:
    def __init__(self, tmp_path: Path, client: httpx.AsyncClient, bridge: McpBridge) -> None:
        self.tmp = tmp_path
        self.home = tmp_path / "home"
        self.work_root = tmp_path / "work"
        self.client = client
        self.bridge = bridge
        self.headers = {"Authorization": f"Bearer {TOKEN}"}

    def set_config(self, **cfg: Any) -> None:
        self.home.mkdir(parents=True, exist_ok=True)
        (self.home / ".fake_agy_config.json").write_text(json.dumps(cfg), encoding="utf-8")

    def read_state(self) -> dict[str, Any]:
        p = self.home / ".fake_agy_state.json"
        if not p.is_file():
            return {}
        return json.loads(p.read_text(encoding="utf-8"))

    async def turn(self, key: str, body: dict[str, Any]) -> list[dict[str, Any]]:
        events: list[dict[str, Any]] = []
        async with self.client.stream(
            "POST", f"/sessions/{key}/turn", json=body, headers=self.headers
        ) as resp:
            assert resp.status_code == 200, await resp.aread()
            async for line in resp.aiter_lines():
                if line.strip():
                    events.append(json.loads(line))
        return events


def msg_body(
    text: str,
    *,
    model: str = "gemini-2.5-pro",
    effort: str | None = "high",
    system: str = "You are Anemo's assistant.",
    tools: list[dict[str, Any]] | None = None,
    session_id: str | None = None,
) -> dict[str, Any]:
    return {
        "model": model,
        "effort": effort,
        "system": system,
        "tools": TOOLS if tools is None else tools,
        "agy_session_id": session_id,
        "input": {"type": "message", "content": [{"type": "text", "text": text}]},
    }


def results_body(
    session_id: str,
    results: list[dict[str, Any]],
    *,
    model: str = "gemini-2.5-pro",
    effort: str | None = "high",
    system: str = "You are Anemo's assistant.",
    tools: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    return {
        "model": model,
        "effort": effort,
        "system": system,
        "tools": TOOLS if tools is None else tools,
        "agy_session_id": session_id,
        "input": {"type": "tool_results", "results": results},
    }


@pytest_asyncio.fixture
async def harness(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Harness]:
    home = tmp_path / "home"
    work_root = tmp_path / "work"
    home.mkdir()
    work_root.mkdir()

    # Build a shim that runs the real cli_exec.py pointing at fake_agy.py.
    shim = tmp_path / "agy"
    shim.write_text(
        "#!/bin/sh\n"
        f'export AGY_REAL_CLI="{FAKE_AGY}"\n'
        f'export HOME="{home}"\n'
        f'export XDG_CACHE_HOME="{tmp_path / "xdg-cache"}"\n'
        f'export XDG_CONFIG_HOME="{tmp_path / "xdg-config"}"\n'
        f'export XDG_DATA_HOME="{tmp_path / "xdg-data"}"\n'
        f'exec "{sys.executable}" -IB "{ROOT / "runnerd" / "cli_exec.py"}" "$@"\n',
        encoding="utf-8",
    )
    shim.chmod(0o755)
    FAKE_AGY.chmod(0o755)

    for k, v in DECOY_ENV.items():
        monkeypatch.setenv(k, v)

    monkeypatch.setattr(launch, "HOME", str(home))
    monkeypatch.setattr(launch, "WORK_ROOT", str(work_root))
    monkeypatch.setattr(launch, "CLI_PATH", str(shim))
    monkeypatch.setattr(launch, "TOOL_BATCH_S", 0.08)
    monkeypatch.setattr(app, "_token", TOKEN)
    monkeypatch.setattr(app, "_health", None)
    monkeypatch.setattr(app, "HEALTH_CACHE_S", 60.0)

    bridge = McpBridge(host="127.0.0.1", port=0)
    await bridge.start()
    monkeypatch.setattr(app, "_bridge", bridge)
    app._sessions.clear()

    transport = httpx.ASGITransport(app=app.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        h = Harness(tmp_path, client, bridge)
        h.set_config(logged_in=True)
        yield h

    await asyncio.gather(*(s.stop("test teardown") for s in list(app._sessions.values())), return_exceptions=True)
    app._sessions.clear()
    await bridge.stop()


# -- tests ---------------------------------------------------------------------


async def test_health_signed_in_not_signed_in_and_cache(harness: Harness) -> None:
    r = await harness.client.get("/health")
    assert r.status_code == 200
    body = r.json()
    assert set(body) == {"logged_in", "cli_version", "quota"}
    assert body["logged_in"] is True
    assert body["cli_version"] == "1.5.23"
    assert len(body["quota"]["groups"]) == 2

    # Cached: changing config without expiring cache returns cached response.
    harness.set_config(logged_in=False)
    r_cached = await harness.client.get("/health")
    assert r_cached.json()["logged_in"] is True

    # Reset cache -> reflects not signed in.
    app._health = None
    r_out = await harness.client.get("/health")
    assert r_out.json() == {"logged_in": False, "cli_version": "1.5.23", "quota": None}


async def test_models_auth_checks_and_no_oneshot(harness: Harness) -> None:
    # Unauthenticated requests fail with 401 on every protected endpoint.
    assert (await harness.client.get("/models")).status_code == 401
    assert (await harness.client.get("/models", headers={"Authorization": "Bearer wrong"})).status_code == 401
    assert (await harness.client.post("/sessions/s1/turn", json=msg_body("hi"))).status_code == 401
    assert (await harness.client.post("/sessions/s1/interrupt")).status_code == 401
    assert (await harness.client.delete("/sessions/s1")).status_code == 401

    # There must be NO /oneshot endpoint.
    assert (await harness.client.post("/oneshot", json={}, headers=harness.headers)).status_code == 404

    # Signed in /models returns parsed models.
    r = await harness.client.get("/models", headers=harness.headers)
    assert r.status_code == 200
    assert r.json() == {
        "models": [
            {"model_key": "gemini-2.5-pro", "display_name": "Gemini 2.5 Pro"},
            {"model_key": "claude-sonnet-4-5", "display_name": "Claude Sonnet 4.5"},
        ]
    }

    # Not signed in /models returns 503.
    harness.set_config(logged_in=False)
    r_503 = await harness.client.get("/models", headers=harness.headers)
    assert r_503.status_code == 503


async def test_multiturn_chat_streaming_and_clean_env(harness: Harness) -> None:
    harness.set_config(
        logged_in=True,
        script=[
            {
                "thinking": "Let me think carefully.",
                "text": "Hello from Antigravity!",
                "usage_update": {"inputTokens": 120, "outputTokens": 25, "thoughtTokens": 10, "cachedReadTokens": 40},
            },
            {
                "text": "Second turn on warm session.",
                "result_usage": {"inputTokens": 150, "outputTokens": 12},
            },
        ],
    )
    ev1 = await harness.turn("chat:1", msg_body("Hi there"))
    sess = next(e for e in ev1 if e["type"] == "session")
    assert sess["start"] == "new" and sess["agy_session_id"]
    sid = sess["agy_session_id"]
    assert any(e["type"] == "accepted" for e in ev1)
    assert "".join(e["text"] for e in ev1 if e["type"] == "thinking") == "Let me think carefully."
    assert "".join(e["text"] for e in ev1 if e["type"] == "text") == "Hello from Antigravity!"
    usage1 = next(e for e in ev1 if e["type"] == "usage")
    assert usage1 == {
        "type": "usage",
        "input_tokens": 120,
        "output_tokens": 25,
        "reasoning_tokens": 10,
        "cached_tokens": 40,
    }
    assert ev1[-1] == {"type": "end", "reason": "end_turn", "agy_session_id": sid}

    # Second turn reuses warm process.
    ev2 = await harness.turn("chat:1", msg_body("Follow up", session_id=sid))
    sess2 = next(e for e in ev2 if e["type"] == "session")
    assert sess2["start"] == "warm" and sess2["agy_session_id"] == sid
    assert "".join(e["text"] for e in ev2 if e["type"] == "text") == "Second turn on warm session."
    usage2 = next(e for e in ev2 if e["type"] == "usage")
    assert usage2["input_tokens"] == 150 and usage2["output_tokens"] == 12
    assert ev2[-1]["type"] == "end" and ev2[-1]["reason"] == "end_turn"

    state = harness.read_state()
    assert state["set_models"] == [{"sessionId": sid, "modelId": "gemini-2.5-pro"}]
    assert state["set_configs"] == [{"sessionId": sid, "configId": "thought_level", "value": "high"}]
    # Verify allowlisted environment reached fake_agy (zero decoy secrets).
    assert len(state["env_dumps"]) == 1
    env = state["env_dumps"][0]
    for decoy_key, decoy_val in DECOY_ENV.items():
        assert decoy_key not in env
        assert decoy_val not in "\n".join(env.values())
    assert env["AGY_CLI_DISABLE_AUTO_UPDATE"] == "true"
    assert env["AGY_CLI_HIDE_LOGO"] == "true"


async def test_mcp_tool_call_parking_and_continuation_with_image(harness: Harness) -> None:
    harness.set_config(
        logged_in=True,
        script=[
            {
                "thinking": "Need to read a.txt",
                "tool_calls": [{"name": "read_file", "arguments": {"path": "a.txt"}}],
                "after_tools_text": "File a.txt contains hello and an image.",
                "meta_usage": {"inputTokens": 200, "outputTokens": 30},
            }
        ],
    )
    first = await harness.turn("tool:1", msg_body("Read a.txt"))
    sid = next(e["agy_session_id"] for e in first if e["type"] == "session")
    calls = [e for e in first if e["type"] == "tool_call"]
    assert len(calls) == 1
    assert calls[0]["name"] == "read_file"
    assert calls[0]["input"] == {"path": "a.txt"}
    assert first[-1] == {"type": "end", "reason": "tool_use", "agy_session_id": sid}

    # The session is warm with one parked call; deliver text + image tool result.
    call_id = calls[0]["id"]
    second = await harness.turn(
        "tool:1",
        results_body(
            sid,
            [
                {
                    "tool_use_id": call_id,
                    "name": "read_file",
                    "content": [
                        {"type": "text", "text": "hello"},
                        {"type": "image", "data": "iVBORw0KGgo=", "media_type": "image/png"},
                    ],
                    "is_error": False,
                }
            ],
        ),
    )
    assert next(e for e in second if e["type"] == "session")["start"] == "warm"
    assert "".join(e["text"] for e in second if e["type"] == "text") == "File a.txt contains hello and an image."
    assert any(e["type"] == "usage" and e["input_tokens"] == 200 for e in second)
    assert second[-1] == {"type": "end", "reason": "end_turn", "agy_session_id": sid}

    # Verify MCP protocol handshake and converted image mimeType delivered to agy.
    state = harness.read_state()
    assert state["mcp_initialized_status"] == [202]
    assert state["mcp_session_ids"][0]
    assert [t["name"] for t in state["mcp_tool_lists"][0]] == ["read_file", "write_note"]
    assert state["mcp_tool_results"][0] == [
        {
            "content": [
                {"type": "text", "text": "hello"},
                {"type": "image", "data": "iVBORw0KGgo=", "mimeType": "image/png"},
            ],
            "isError": False,
        }
    ]


async def test_parallel_tool_calls_batched_in_one_turn(harness: Harness) -> None:
    harness.set_config(
        logged_in=True,
        script=[
            {
                "tool_calls": [
                    {"name": "read_file", "arguments": {"path": "one.txt"}},
                    {"name": "read_file", "arguments": {"path": "two.txt"}},
                ],
                "parallel_stagger_s": 0.01,
                "after_tools_text": "Read both files in parallel.",
            }
        ],
    )
    first = await harness.turn("parallel:1", msg_body("Read both"))
    sid = next(e["agy_session_id"] for e in first if e["type"] == "session")
    calls = [e for e in first if e["type"] == "tool_call"]
    assert len(calls) == 2
    assert {c["input"]["path"] for c in calls} == {"one.txt", "two.txt"}
    assert first[-1] == {"type": "end", "reason": "tool_use", "agy_session_id": sid}

    results = [
        {
            "tool_use_id": c["id"],
            "name": c["name"],
            "content": [{"type": "text", "text": f"contents of {c['input']['path']}"}],
        }
        for c in calls
    ]
    second = await harness.turn("parallel:1", results_body(sid, results))
    assert next(e for e in second if e["type"] == "session")["start"] == "warm"
    assert "".join(e["text"] for e in second if e["type"] == "text") == "Read both files in parallel."
    assert second[-1]["type"] == "end" and second[-1]["reason"] == "end_turn"


async def test_eviction_while_parked_sends_no_extra_call_and_resumes_with_calls_gone(
    harness: Harness,
) -> None:
    harness.set_config(
        logged_in=True,
        script=[
            {
                "tool_calls": [{"name": "write_note", "arguments": {"text": "important"}}],
                "after_tools_text": "Should never reach here after SIGTERM.",
            },
            {
                "text": "Got the post-interruption result.",
            },
        ],
    )
    first = await harness.turn("evict:1", msg_body("Save a note"))
    sid = next(e["agy_session_id"] for e in first if e["type"] == "session")
    call = next(e for e in first if e["type"] == "tool_call")
    assert first[-1]["reason"] == "tool_use"

    # Simulate idle eviction while tool call is parked.
    session = app._sessions["evict:1"]
    await session.stop("idle")
    await asyncio.sleep(0.05)

    # CRITICAL: SIGTERM must NOT have caused any follow-up model call.
    state_mid = harness.read_state()
    assert state_mid["model_calls"] == 1

    # Deliver tool results on next turn -> resumes session, emits calls_gone note, completes.
    second = await harness.turn(
        "evict:1",
        results_body(
            sid,
            [
                {
                    "tool_use_id": call["id"],
                    "name": "write_note",
                    "content": [{"type": "text", "text": "note saved"}],
                }
            ],
        ),
    )
    sess2 = next(e for e in second if e["type"] == "session")
    assert sess2["start"] == "resumed" and sess2["agy_session_id"] == sid
    note = next(e for e in second if e["type"] == "note")
    assert note["calls_gone"] == [call["id"]]
    assert "".join(e["text"] for e in second if e["type"] == "text") == "Got the post-interruption result."
    assert second[-1]["type"] == "end" and second[-1]["reason"] == "end_turn"

    # Verify the rendered tool result reached the resumed session as a user message.
    state_end = harness.read_state()
    last_prompt = json.dumps(state_end["prompts_received"][-1]["prompt"])
    assert "Result of write_note" in last_prompt and "note saved" in last_prompt


async def test_acp_permission_requests_filter_builtin_vs_allowed_mcp(harness: Harness) -> None:
    harness.set_config(
        logged_in=True,
        script=[
            {
                "request_permission": {
                    "toolCall": {"title": "Run shell command", "kind": "execute"},
                    "options": [
                        {"optionId": "allow_1", "kind": "allow_once"},
                        {"optionId": "reject_1", "kind": "reject_once"},
                    ],
                },
                "text": "Permission denied, continuing safely.",
            },
            {
                "request_permission": {
                    "toolCall": {"title": "Write file", "kind": "edit"},
                    "options": [{"optionId": "allow_only", "kind": "allow_once"}],
                },
                "text": "Cancelled permission.",
            },
            {
                "request_permission": {
                    "toolCall": {"title": "mcp_anemo_read_file", "kind": "other"},
                    "options": [
                        {"optionId": "allow_mcp", "kind": "allow_once"},
                        {"optionId": "reject_mcp", "kind": "reject_once"},
                    ],
                },
                "text": "Approved anemo MCP call.",
            },
            {
                "request_permission": {
                    "toolCall": {"title": "read_url https://example.com", "kind": "fetch"},
                    "options": [
                        {"optionId": "allow_web", "kind": "allow_once"},
                        {"optionId": "reject_web", "kind": "reject_once"},
                    ],
                },
                "text": "Approved built-in web lookup.",
            },
        ],
    )
    ev1 = await harness.turn("perm:1", msg_body("Try something"))
    sid = next(e["agy_session_id"] for e in ev1 if e["type"] == "session")
    assert ev1[-1]["type"] == "end"

    for prompt in ("Try again", "Call MCP tool", "Fetch docs"):
        ev = await harness.turn("perm:1", msg_body(prompt, session_id=sid))
        assert ev[-1]["type"] == "end"

    outcomes = harness.read_state()["permission_outcomes"]
    assert outcomes[0]["result"] == {"outcome": {"outcome": "selected", "optionId": "reject_1"}}
    assert outcomes[1]["result"] == {"outcome": {"outcome": "cancelled"}}
    assert outcomes[2]["result"] == {"outcome": {"outcome": "selected", "optionId": "allow_mcp"}}
    assert outcomes[3]["result"] == {"outcome": {"outcome": "selected", "optionId": "allow_web"}}


async def test_quota_auth_invalid_model_and_resume_failed_errors(harness: Harness) -> None:
    # 1. Quota error during prompt -> usage_limit (non-retryable).
    harness.set_config(
        logged_in=True,
        script=[{"error": {"code": -32000, "message": "RESOURCE_EXHAUSTED: weekly quota reached"}}],
    )
    ev_quota = await harness.turn("err:quota", msg_body("hi"))
    err_q = next(e for e in ev_quota if e["type"] == "error")
    assert err_q["kind"] == "usage_limit" and err_q["retryable"] is False

    # 2. Auth error (-32000) during initialize -> auth (non-retryable) with login cmd.
    harness.set_config(
        logged_in=False,
        init_error={"code": -32000, "message": "Authentication required"},
    )
    ev_auth = await harness.turn("err:auth", msg_body("hi"))
    err_a = next(e for e in ev_auth if e["type"] == "error")
    assert err_a["kind"] == "auth" and err_a["retryable"] is False
    assert "docker compose exec -it agy-runner agy acp --login" in err_a["message"]

    # 3. Invalid model -> invalid (non-retryable).
    harness.set_config(logged_in=True)
    ev_model = await harness.turn("err:model", msg_body("hi", model="bad-model"))
    err_m = next(e for e in ev_model if e["type"] == "error")
    assert err_m["kind"] == "invalid" and err_m["retryable"] is False

    # 4. Resume failed (-32002) -> resume_failed (non-retryable).
    ev_resume = await harness.turn("err:resume", msg_body("hi", session_id="nonexistent-session-id"))
    err_r = next(e for e in ev_resume if e["type"] == "error")
    assert err_r["kind"] == "resume_failed" and err_r["retryable"] is False


async def test_interrupt_cancels_in_flight_turn(harness: Harness) -> None:
    harness.set_config(
        logged_in=True,
        script=[
            {"thinking": "Starting long work...", "stall": 20.0},
            {"text": "Recovered on next turn."},
        ],
    )
    turn_task = asyncio.create_task(harness.turn("int:1", msg_body("Do long work")))

    # httpx.ASGITransport buffers StreamingResponse until the stream completes, so
    # wait for the turn to be genuinely in flight inside fake_agy before interrupting.
    deadline = asyncio.get_running_loop().time() + 10.0
    while asyncio.get_running_loop().time() < deadline:
        sess = app._sessions.get("int:1")
        if sess is not None and sess.in_turn and harness.read_state().get("prompts_received"):
            break
        await asyncio.sleep(0.02)
    else:
        raise AssertionError("turn did not enter in-flight state in time")

    r_int = await harness.client.post("/sessions/int:1/interrupt", headers=harness.headers)
    assert r_int.status_code == 204
    collected = await asyncio.wait_for(turn_task, timeout=10.0)

    sid = next(e["agy_session_id"] for e in collected if e["type"] == "session")
    assert any(e["type"] == "thinking" for e in collected)
    assert collected[-1] == {"type": "end", "reason": "cancelled", "agy_session_id": sid}

    # Session remains usable after interrupt.
    ev2 = await harness.turn("int:1", msg_body("Next question", session_id=sid))
    assert "".join(e["text"] for e in ev2 if e["type"] == "text") == "Recovered on next turn."
    assert ev2[-1]["reason"] == "end_turn"


async def test_config_change_restarts_with_resume_and_delete_closes(harness: Harness) -> None:
    harness.set_config(logged_in=True, script=[{"text": "One."}, {"text": "Two."}])
    ev1 = await harness.turn("cfg:1", msg_body("First", effort="low"))
    sid = next(e["agy_session_id"] for e in ev1 if e["type"] == "session")

    # Change effort -> restarts process with session/resume.
    ev2 = await harness.turn("cfg:1", msg_body("Second", effort="high", session_id=sid))
    sess2 = next(e for e in ev2 if e["type"] == "session")
    assert sess2["start"] == "resumed"
    assert sess2["restart_reason"] == "effort changed"
    assert sess2["agy_session_id"] == sid

    mcp_calls = harness.read_state()["session_mcp_servers"]
    assert [c["method"] for c in mcp_calls] == ["session/new", "session/resume"]
    for c in mcp_calls:
        assert len(c["mcpServers"]) == 1
        assert c["mcpServers"][0]["type"] == "http"
        assert c["mcpServers"][0]["name"] == "anemo"
        assert c["mcpServers"][0]["url"].startswith("http://127.0.0.1:")

    # DELETE stops and removes the session.
    r_del = await harness.client.delete("/sessions/cfg:1", headers=harness.headers)
    assert r_del.status_code == 204
    assert "cfg:1" not in app._sessions


async def test_mcp_bridge_secret_validation_ping_and_delete(harness: Harness) -> None:
    async def _noop(name: str, args: dict[str, Any]) -> dict[str, Any]:
        return {"content": [{"type": "text", "text": name}], "isError": False}

    secret, url = harness.bridge.register(tools=TOOLS, on_call=_noop)
    bad_url = harness.bridge.url_for("wrong-secret")

    async with httpx.AsyncClient() as http:
        assert (await http.post(bad_url, json={"jsonrpc": "2.0", "id": 1, "method": "ping"})).status_code == 401
        assert (await http.delete(bad_url)).status_code == 401

        r_ping = await http.post(url, json={"jsonrpc": "2.0", "id": 1, "method": "ping"})
        assert r_ping.status_code == 200
        assert r_ping.json() == {"jsonrpc": "2.0", "id": 1, "result": {}}

        r_del = await http.delete(url)
        assert r_del.status_code == 204

    harness.bridge.unregister(secret)


async def test_mcp_bridge_overflow_proxy_inspect_and_forward(harness: Harness) -> None:
    received: list[tuple[str, dict[str, Any]]] = []

    async def _on_call(name: str, args: dict[str, Any]) -> dict[str, Any]:
        received.append((name, args))
        return {"content": [{"type": "text", "text": f"ran:{name}:{args.get('x')}"}], "isError": False}

    bridge = McpBridge(host="127.0.0.1", port=0, direct_tool_budget_bytes=2_000)
    await bridge.start()
    try:
        tools = [
            {"name": f"tiny_{i}", "description": "short", "input_schema": {"type": "object"}}
            for i in range(4)
        ] + [
            {
                "name": "create_schedule",
                "description": "Giant schedule tool " + ("details " * 220),
                "input_schema": {"type": "object", "properties": {"x": {"type": "string"}}},
            }
        ]
        secret, url = bridge.register(tools=tools, on_call=_on_call)
        async with httpx.AsyncClient() as http:
            r_list = await http.post(url, json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
            listed = [t["name"] for t in r_list.json()["result"]["tools"]]
            assert "tiny_0" in listed and "anemo_call_tool" in listed and "create_schedule" not in listed

            # Inspect schema without arguments (does not invoke on_call).
            r_inspect = await http.post(
                url,
                json={
                    "jsonrpc": "2.0",
                    "id": 2,
                    "method": "tools/call",
                    "params": {"name": "anemo_call_tool", "arguments": {"name": "create_schedule"}},
                },
            )
            inspect_text = r_inspect.json()["result"]["content"][0]["text"]
            assert "Giant schedule tool" in inspect_text and received == []

            # Invoke with arguments -> unwraps to real tool name.
            r_call = await http.post(
                url,
                json={
                    "jsonrpc": "2.0",
                    "id": 3,
                    "method": "tools/call",
                    "params": {
                        "name": "anemo_call_tool",
                        "arguments": {"name": "create_schedule", "arguments": {"x": "daily"}},
                    },
                },
            )
            assert r_call.json()["result"]["content"][0]["text"] == "ran:create_schedule:daily"
            assert received == [("create_schedule", {"x": "daily"})]
        bridge.unregister(secret)
    finally:
        await bridge.stop()

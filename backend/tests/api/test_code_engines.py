"""API tests for Code tab multi-engine support (Claude Code + Antigravity)."""

from typing import Any

from tests.api.test_code_control import (  # noqa: F401
    KEY,
    STARTED,
    FakeSend,
    device_side,
    error_code,
)
from tests.api.test_devices import add
from tests.api.test_devices_ws import roundtrip, welcomed
from tests.conftest import requires_db

pytestmark = requires_db


async def _connect(
    authed: Any,
    name: str = "DevBox",
    *,
    capabilities: list[str] | None = None,
    code_engines: list[str] | None = None,
):
    device = await add(authed, name, trust="trusted")
    ws, _ = await welcomed(
        device["token"],
        capabilities=capabilities
        if capabilities is not None
        else ["code.commands", "code.options", "code.engines"],
    )
    frame: dict[str, Any] = {
        "type": "device.offer",
        "control": True,
        "shell": False,
        "code": True,
        "code_start": True,
        "code_input": True,
    }
    if code_engines is not None:
        frame["code_engines"] = code_engines
    await ws.send(frame)
    await roundtrip(ws)
    return device, ws


async def test_devices_report_code_engines_and_legacy_fallback(authed):
    dev_oc, ws_oc = await _connect(
        authed,
        "OpenCodePC",
        capabilities=["code.commands", "code.options", "code.engines", "code.opencode"],
        code_engines=["claude", "antigravity", "opencode"],
    )
    dev_new, ws_new = await _connect(authed, "NewPC", code_engines=["claude", "antigravity"])
    dev_old, ws_old = await _connect(authed, "OldPC", capabilities=["code.commands"])
    try:
        devs = {d["id"]: d for d in (await authed.get("/api/code/devices")).json()}
        assert devs[dev_oc["id"]]["engines"] == ["claude", "antigravity", "opencode"]
        assert devs[dev_oc["id"]]["opencode_supported"] is True
        assert devs[dev_new["id"]]["engines"] == ["claude", "antigravity"]
        assert devs[dev_new["id"]]["engines_known"] is True
        assert devs[dev_new["id"]]["opencode_supported"] is False
        assert devs[dev_old["id"]]["engines"] == ["claude"]
        assert devs[dev_old["id"]]["engines_known"] is False
        assert devs[dev_old["id"]]["opencode_supported"] is False
    finally:
        await ws_oc.disconnect()
        await ws_new.disconnect()
        await ws_old.disconnect()


async def test_start_and_follow_up_antigravity_job(authed, device_side: FakeSend):  # noqa: F811
    device, ws = await _connect(authed, "AgyPC", code_engines=["claude", "antigravity"])
    try:
        # Save default engine in settings
        r = await authed.put(
            "/api/settings/code",
            json={
                "engine": "antigravity",
                "agy_defaults": {device["id"]: {"model": "gemini-4-neon-high", "effort": "high"}},
            },
        )
        assert r.status_code == 200, r.text
        assert r.json()["engine"] == "antigravity"

        # Starting without explicit engine uses the saved default (antigravity) + agy_defaults
        r = await authed.post(
            "/api/code/jobs",
            json={"device_id": device["id"], "project": "anemo", "prompt": "Add tests"},
        )
        assert r.status_code == 201, r.text
        job = r.json()
        assert job["engine"] == "antigravity"
        action, fields, _ = device_side.sent[-1]
        assert action == "code_start"
        assert fields["engine"] == "antigravity"
        assert fields["model"] == "gemini-4-neon-high"
        assert fields["effort"] == "high"
        assert "input" not in fields
        assert "subagent_model" not in fields

        # Reject subagent_model on antigravity
        bad = await authed.post(
            "/api/code/jobs",
            json={
                "device_id": device["id"],
                "engine": "antigravity",
                "project": "anemo",
                "prompt": "x",
                "subagent_model": "haiku",
            },
        )
        assert bad.status_code == 409 and error_code(bad) == "options_unsupported"

        # Ingest Antigravity events -> session_id, model, tokens, done state
        await ws.send(
            {
                "type": "code.events",
                "job_id": KEY,
                "events": [
                    {
                        "seq": 1,
                        "event": {
                            "event": "init",
                            "conversation_id": "agy-sess-1",
                            "init": {"model": "gemini-4-neon-high"},
                        },
                    },
                    {
                        "seq": 2,
                        "event": {
                            "event": "result",
                            "result": {
                                "conversation_id": "agy-sess-1",
                                "status": "SUCCESS",
                                "response": "Done!",
                                "duration_seconds": 3.0,
                                "num_turns": 1,
                                "usage": {
                                    "input_tokens": 500,
                                    "output_tokens": 80,
                                    "cache_read_tokens": 200,
                                },
                            },
                        },
                    },
                ],
            }
        )
        assert await ws.json() == {"type": "code.ack", "job_id": KEY, "seq": 2}
        detail = (await authed.get(f"/api/code/jobs/{job['id']}")).json()["job"]
        assert detail["state"] == "done"
        assert detail["session_id"] == "agy-sess-1"
        assert detail["result_text"] == "Done!"
        assert detail["tokens"]["input"] == 500

        # Follow-up inherits engine="antigravity" even if default changes back to claude
        await authed.put("/api/settings/code", json={"engine": "claude"})
        device_side.answers["code_start"] = {**STARTED, "job_id": "20261124-102000-st02"}
        fu = await authed.post(f"/api/code/jobs/{job['id']}/follow-up", json={"prompt": "Now lint"})
        assert fu.status_code == 201, fu.text
        assert fu.json()["engine"] == "antigravity"
        _, fu_fields, _ = device_side.sent[-1]
        assert fu_fields["engine"] == "antigravity"
        assert fu_fields["resume_session"] == "agy-sess-1"
    finally:
        await ws.disconnect()


async def test_antigravity_engine_validation_and_commands(authed, device_side: FakeSend):  # noqa: F811
    old_dev, old_ws = await _connect(
        authed, "OldPC", capabilities=["code.commands", "code.options"]
    )
    agy_dev, agy_ws = await _connect(authed, "AgyPC", code_engines=["antigravity"])
    try:
        # Old Desktop cannot start antigravity
        r = await authed.post(
            "/api/code/jobs",
            json={
                "device_id": old_dev["id"],
                "engine": "antigravity",
                "project": "anemo",
                "prompt": "hi",
            },
        )
        assert r.status_code == 409 and error_code(r) == "engine_unsupported"

        # Computer with only agy cannot start claude
        r = await authed.post(
            "/api/code/jobs",
            json={
                "device_id": agy_dev["id"],
                "engine": "claude",
                "project": "anemo",
                "prompt": "hi",
            },
        )
        assert r.status_code == 409 and error_code(r) == "engine_unsupported"

        # Disallowed command for antigravity
        r = await authed.post(
            "/api/code/commands",
            json={"command": "context", "engine": "antigravity", "device_id": agy_dev["id"]},
        )
        assert r.status_code == 422

        # Antigravity /usage command stores engine="antigravity" in code_usage
        device_side.answers["code_command"] = {
            "command": "usage",
            "text": (
                '{"groups":[{"id":"gemini","buckets":['
                '{"id":"gemini-5h","remaining_fraction":0.7,"reset_time":"2026-12-03T18:00:00Z"}'
                "]}]}"
            ),
        }
        cmd = await authed.post(
            "/api/code/commands",
            json={"command": "usage", "engine": "antigravity", "device_id": agy_dev["id"]},
        )
        assert cmd.status_code == 200, cmd.text
        data = cmd.json()
        assert data["engine"] == "antigravity"
        assert data["usage"]["engine"] == "antigravity"
        assert data["usage"]["windows"][0]["name"] == "gemini-5h"
        assert data["usage"]["windows"][0]["utilization"] == 0.3
    finally:
        await old_ws.disconnect()
        await agy_ws.disconnect()


async def test_opencode_job_ingest_validation_and_models(authed, device_side: FakeSend):  # noqa: F811
    old_dev, old_ws = await _connect(
        authed,
        "Desktop112",
        capabilities=["code.commands", "code.options", "code.engines"],
        code_engines=["claude"],
    )
    oc_dev, oc_ws = await _connect(
        authed,
        "LocalRig",
        capabilities=["code.commands", "code.options", "code.engines", "code.opencode"],
        code_engines=["claude", "opencode"],
    )
    try:
        # Desktop without code.opencode capability cannot run OpenCode
        bad_old = await authed.post(
            "/api/code/jobs",
            json={
                "device_id": old_dev["id"],
                "engine": "opencode",
                "project": "anemo",
                "prompt": "hi",
            },
        )
        assert bad_old.status_code == 409 and error_code(bad_old) == "engine_unsupported"
        assert "1.13.0" in bad_old.json()["error"]["message"]

        # Reject subagent_model on OpenCode
        bad_sub = await authed.post(
            "/api/code/jobs",
            json={
                "device_id": oc_dev["id"],
                "engine": "opencode",
                "project": "anemo",
                "prompt": "hi",
                "subagent_model": "haiku",
            },
        )
        assert bad_sub.status_code == 409 and error_code(bad_sub) == "options_unsupported"

        # Save opencode defaults and start a local Ollama model job
        saved = await authed.put(
            "/api/settings/code",
            json={
                "engine": "opencode",
                "opencode_defaults": {
                    oc_dev["id"]: {"model": "ollama/qwen3-coder:30b", "effort": "high"}
                },
            },
        )
        assert saved.status_code == 200, saved.text
        assert saved.json()["engine"] == "opencode"

        started = await authed.post(
            "/api/code/jobs",
            json={"device_id": oc_dev["id"], "project": "anemo", "prompt": "Run local fix"},
        )
        assert started.status_code == 201, started.text
        job = started.json()
        assert job["engine"] == "opencode"
        assert job["model"] == "ollama/qwen3-coder:30b"
        action, fields, _ = device_side.sent[-1]
        assert action == "code_start"
        assert fields["engine"] == "opencode"
        assert fields["model"] == "ollama/qwen3-coder:30b"
        assert fields["effort"] == "high"
        assert fields["max_turns"] is None
        assert "input" not in fields
        assert "opencode_proxy" not in fields

        # Ingest OpenCode NDJSON events and completion job frame
        await oc_ws.send(
            {
                "type": "code.events",
                "job_id": KEY,
                "events": [
                    {"seq": 1, "event": {"type": "step_start", "sessionID": "ses_oc_01"}},
                    {
                        "seq": 2,
                        "event": {
                            "type": "tool_use",
                            "sessionID": "ses_oc_01",
                            "part": {
                                "callID": "c1",
                                "tool": "bash",
                                "state": {
                                    "status": "completed",
                                    "input": {"command": "git checkout -b fix/local"},
                                    "output": "Switched to a new branch 'fix/local'",
                                },
                            },
                        },
                    },
                    {
                        "seq": 3,
                        "event": {
                            "type": "step_finish",
                            "sessionID": "ses_oc_01",
                            "part": {
                                "reason": "tool-calls",
                                "cost": 0.0,
                                "tokens": {"input": 300, "output": 40, "cache": {"read": 100}},
                            },
                        },
                    },
                    {
                        "seq": 4,
                        "event": {
                            "type": "text",
                            "sessionID": "ses_oc_01",
                            "part": {"text": "Fixed locally with Qwen."},
                        },
                    },
                    {
                        "seq": 5,
                        "event": {
                            "type": "step_finish",
                            "sessionID": "ses_oc_01",
                            "part": {
                                "reason": "stop",
                                "cost": 0.0,
                                "tokens": {"input": 100, "output": 20, "cache": {"read": 200}},
                            },
                        },
                    },
                ],
            }
        )
        assert await oc_ws.json() == {"type": "code.ack", "job_id": KEY, "seq": 5}
        await oc_ws.send(
            {
                "type": "code.job",
                "job": {
                    "id": KEY,
                    "engine": "opencode",
                    "device_job_dir": "/tmp/jobs/" + KEY,
                    "project": "anemo",
                    "dir": "/tmp/anemo",
                    "prompt": "Run local fix",
                    "state": "done",
                    "started": "2026-12-07T10:00:00Z",
                    "ended": "2026-12-07T10:00:12Z",
                },
            }
        )
        assert await oc_ws.json() == {"type": "code.ack", "job_id": KEY, "seq": 5}

        detail = (await authed.get(f"/api/code/jobs/{job['id']}")).json()["job"]
        assert detail["state"] == "done"
        assert detail["session_id"] == "ses_oc_01"
        assert detail["branch"] == "fix/local"
        assert detail["num_turns"] == 2
        assert detail["result_text"] == "Fixed locally with Qwen."
        assert detail["tokens"] == {
            "input": 400,
            "output": 60,
            "cache_read": 300,
            "cache_creation": 0,
            "requests": 2,
        }

        # Disallowed command for opencode
        bad_cmd = await authed.post(
            "/api/code/commands",
            json={"command": "usage", "engine": "opencode", "device_id": oc_dev["id"]},
        )
        assert bad_cmd.status_code == 422

        # Model discovery endpoint queries `opencode models` on the computer
        device_side.answers["code_command"] = {
            "command": "models",
            "text": "ollama/qwen3-coder:30b\nopenai/gpt-5.2\n",
        }
        models_res = await authed.get(f"/api/code/opencode/models?device_id={oc_dev['id']}")
        assert models_res.status_code == 200, models_res.text
        models_data = models_res.json()
        assert models_data["device_error"] is None
        assert [m["id"] for m in models_data["device_models"]] == [
            "ollama/qwen3-coder:30b",
            "openai/gpt-5.2",
        ]
        assert models_data["device_models"][0]["local"] is True
        assert models_data["device_models"][1]["local"] is False
    finally:
        await old_ws.disconnect()
        await oc_ws.disconnect()


async def test_opencode_anemo_provider_llm_proxy_lifecycle(
    authed,
    client,
    device_side: FakeSend,  # noqa: F811
):
    # Configure an enabled fake provider + model in Anemo Providers
    prov = await authed.post(
        "/api/providers",
        json={"name": "Lab Fake", "type": "fake"},
    )
    assert prov.status_code == 201, prov.text
    prov_id = prov.json()["id"]
    mod = await authed.post(
        "/api/models",
        json={"provider_id": prov_id, "model_key": "coder-v1", "display_name": "Coder V1"},
    )
    assert mod.status_code == 201, mod.text

    # Listing OpenCode models exposes the Anemo provider model without needing a device
    listed = (await authed.get("/api/code/opencode/models")).json()
    anemo_ids = [m["id"] for m in listed["anemo_models"]]
    assert "anemo/lab-fake/coder-v1" in anemo_ids

    device, ws = await _connect(
        authed,
        "ProxyPC",
        capabilities=["code.commands", "code.options", "code.engines", "code.opencode"],
        code_engines=["opencode"],
    )
    try:
        # Start an OpenCode job using the Anemo provider model
        started = await authed.post(
            "/api/code/jobs",
            json={
                "device_id": device["id"],
                "engine": "opencode",
                "project": "anemo",
                "prompt": "Write code via proxy",
                "model": "anemo/lab-fake/coder-v1",
            },
        )
        assert started.status_code == 201, started.text
        job = started.json()
        _, fields, _ = device_side.sent[-1]
        proxy = fields["opencode_proxy"]
        assert proxy["protocol"] == "openai"
        assert proxy["path"] == "/api/code/llm-proxy/openai/v1"
        assert proxy["model_id"] == "lab-fake/coder-v1"
        token = proxy["token"]
        assert len(token) >= 32

        # Unauthenticated or bad token -> 401
        no_auth = await client.post("/api/code/llm-proxy/openai/v1/chat/completions", json={})
        assert no_auth.status_code == 401
        bad_auth = await client.post(
            "/api/code/llm-proxy/openai/v1/chat/completions",
            headers={"Authorization": "Bearer not-a-real-token"},
            json={"messages": [{"role": "user", "content": "hi"}]},
        )
        assert bad_auth.status_code == 401

        # Wrong protocol endpoint -> 403
        wrong_proto = await client.post(
            "/api/code/llm-proxy/anthropic/v1/messages",
            headers={"x-api-key": token},
            json={"messages": [{"role": "user", "content": "hi"}]},
        )
        assert wrong_proto.status_code == 403

        # Valid OpenAI models & chat completions (model locked to granted model_key!)
        auth_hdr = {"Authorization": f"Bearer {token}"}
        m_resp = await client.get("/api/code/llm-proxy/openai/v1/models", headers=auth_hdr)
        assert m_resp.status_code == 200
        assert m_resp.json()["data"][0]["id"] == "lab-fake/coder-v1"

        chat_resp = await client.post(
            "/api/code/llm-proxy/openai/v1/chat/completions",
            headers=auth_hdr,
            json={
                "model": "attempt-escalation-model",
                "messages": [{"role": "user", "content": "hello"}],
            },
        )
        assert chat_resp.status_code == 200, chat_resp.text
        body = chat_resp.json()
        assert body["model"] == "coder-v1"
        assert "hello" in body["choices"][0]["message"]["content"]

        # Streaming completion works too
        stream_resp = await client.post(
            "/api/code/llm-proxy/openai/v1/chat/completions",
            headers=auth_hdr,
            json={
                "model": "lab-fake/coder-v1",
                "stream": True,
                "messages": [{"role": "user", "content": "stream me"}],
            },
        )
        assert stream_resp.status_code == 200
        assert "data: [DONE]" in stream_resp.text

        # Record session and finish the job -> proxy token is immediately revoked!
        await ws.send(
            {
                "type": "code.events",
                "job_id": KEY,
                "events": [{"seq": 1, "event": {"type": "step_start", "sessionID": "ses_proxy_1"}}],
            }
        )
        assert await ws.json() == {"type": "code.ack", "job_id": KEY, "seq": 1}
        await ws.send(
            {
                "type": "code.job",
                "job": {
                    "id": KEY,
                    "engine": "opencode",
                    "device_job_dir": "/tmp/jobs/" + KEY,
                    "project": "anemo",
                    "dir": "/tmp/anemo",
                    "prompt": "Write code via proxy",
                    "state": "done",
                    "started": "2026-12-07T10:00:00Z",
                    "ended": "2026-12-07T10:00:05Z",
                },
            }
        )
        assert await ws.json() == {"type": "code.ack", "job_id": KEY, "seq": 1}

        revoked = await client.post(
            "/api/code/llm-proxy/openai/v1/chat/completions",
            headers=auth_hdr,
            json={"messages": [{"role": "user", "content": "after done"}]},
        )
        assert revoked.status_code == 401

        # Follow-up inherits `anemo/lab-fake/coder-v1` and mints a fresh working proxy token
        device_side.answers["code_start"] = {**STARTED, "job_id": "20261207-100500-oc02"}
        fu = await authed.post(
            f"/api/code/jobs/{job['id']}/follow-up",
            json={"prompt": "Add edge case"},
        )
        assert fu.status_code == 201, fu.text
        fu_job = fu.json()
        _, fu_fields, _ = device_side.sent[-1]
        fu_token = fu_fields["opencode_proxy"]["token"]
        assert fu_token != token
        ok_fu = await client.get(
            "/api/code/llm-proxy/openai/v1/models",
            headers={"Authorization": f"Bearer {fu_token}"},
        )
        assert ok_fu.status_code == 200

        # Cancelling the follow-up immediately revokes its fresh token
        device_side.answers["code_cancel"] = {"state": "cancelled"}
        cancelled = await authed.post(f"/api/code/jobs/{fu_job['id']}/cancel")
        assert cancelled.status_code == 200
        revoked_fu = await client.get(
            "/api/code/llm-proxy/openai/v1/models",
            headers={"Authorization": f"Bearer {fu_token}"},
        )
        assert revoked_fu.status_code == 401
    finally:
        await ws.disconnect()

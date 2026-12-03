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
    dev_new, ws_new = await _connect(authed, "NewPC", code_engines=["claude", "antigravity"])
    dev_old, ws_old = await _connect(authed, "OldPC", capabilities=["code.commands"])
    try:
        devs = {d["id"]: d for d in (await authed.get("/api/code/devices")).json()}
        assert devs[dev_new["id"]]["engines"] == ["claude", "antigravity"]
        assert devs[dev_new["id"]]["engines_known"] is True
        assert devs[dev_old["id"]]["engines"] == ["claude"]
        assert devs[dev_old["id"]]["engines_known"] is False
    finally:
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

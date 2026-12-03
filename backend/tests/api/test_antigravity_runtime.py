"""End-to-end runtime & API tests for the Google AI subscription (Antigravity) provider.

Verifies:
- Provider creation rejects credentials (no URL/key/headers).
- /api/providers/antigravity/status and Test button reflect agy-runner status & quota.
- Router enforces allowed_tasks: Antigravity models work for chat/agent/automation,
  and are excluded from background one-shot tasks (title, memory, summarization, etc.).
- Agent runs keep Anemo in charge: PolicyEngine, approvals across idle eviction,
  workspace guard, sorted tools, and unknown-cost usage records.
"""

import json
import uuid
from pathlib import Path

import pytest
from sqlalchemy import select

from app import agy_runner_client
from app.core.config import get_settings
from app.core.db import get_sessionmaker
from app.core.redis import get_redis
from app.features.providers.models import AgySession
from app.features.usage.models import UsageRecord
from app.providers.router import NoModelAvailable, RouteRequest, resolve
from app.runtime.dispatch import execute_run
from tests.api.test_agent import run_status, timeline
from tests.conftest import requires_db
from tests.fake_agy_runner import FakeAgyRunner, call, say

pytestmark = requires_db


@pytest.fixture
def fake(monkeypatch) -> FakeAgyRunner:
    runner = FakeAgyRunner()
    runner.install(monkeypatch)
    return runner


@pytest.fixture(autouse=True)
def workspace():
    root = Path(get_settings().workspace_path)
    (root / "notes").mkdir(parents=True, exist_ok=True)
    (root / "notes" / "old.md").write_text("old")
    (root.parent / "outside-secret.txt").write_text("TOP SECRET")
    yield root


async def setup(client, **levels) -> tuple[str, str]:
    r = await client.post("/api/providers", json={"name": "Google AI Pro", "type": "antigravity"})
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    found = (await client.get(f"/api/providers/{pid}/discover")).json()
    assert "gemini-4-neon-high" in [m["model_key"] for m in found]
    models = (
        await client.post(
            f"/api/providers/{pid}/models/import", json={"model_keys": ["gemini-4-neon-high"]}
        )
    ).json()
    mid = models[0]["id"]
    await client.put("/api/settings/models", json={"chat": mid})
    if levels:
        r = await client.put("/api/settings/permissions", json={"levels": levels})
        assert r.status_code == 200, r.text
    cid = (await client.post("/api/conversations", json={})).json()["id"]
    return cid, mid


async def agent_turn(client, cid: str, text: str) -> str:
    r = await client.post(f"/api/conversations/{cid}/turns", json={"text": text, "mode": "agent"})
    assert r.status_code == 202, r.text
    run_id = r.json()["run_id"]
    await execute_run(uuid.UUID(run_id))
    return run_id


async def test_antigravity_provider_rejects_credentials_and_reports_status(authed):
    bad = await authed.post(
        "/api/providers",
        json={"name": "Bad", "type": "antigravity", "api_key": "should-fail"},
    )
    assert bad.status_code == 400 and bad.json()["error"]["code"] == "no_credentials_here"

    r = await authed.post("/api/providers", json={"name": "Google AI", "type": "antigravity"})
    assert r.status_code == 201
    pid = r.json()["id"]

    # Default: runner not running
    st = (await authed.get("/api/providers/antigravity/status")).json()
    assert st["state"] == "not_running"
    assert "agy acp --login" in st["login_command"]
    assert "--profile antigravity" in st["start_command"]
    tested = (await authed.post(f"/api/providers/{pid}/test")).json()
    assert not tested["ok"] and "agy-runner" in tested["message"]

    # Signed in with quota buckets
    await get_redis().set(
        agy_runner_client.STATUS_KEY,
        json.dumps(
            {
                "running": True,
                "logged_in": True,
                "cli_version": "1.5.23",
                "quota": {
                    "groups": [
                        {
                            "id": "gemini",
                            "name": "Gemini",
                            "buckets": [
                                {
                                    "id": "gemini-5h",
                                    "name": "5-hour",
                                    "window": "5h",
                                    "remaining_fraction": 0.75,
                                    "reset_time": "2026-12-03T18:00:00Z",
                                }
                            ],
                        }
                    ]
                },
            }
        ),
        ex=60,
    )
    st = (await authed.get("/api/providers/antigravity/status")).json()
    assert st["state"] == "signed_in" and st["cli_version"] == "1.5.23"
    assert st["quota"]["groups"][0]["buckets"][0]["remaining_fraction"] == 0.75
    tested = (await authed.post(f"/api/providers/{pid}/test")).json()
    assert tested["ok"] and "1.5.23" in tested["message"]


async def test_router_blocks_antigravity_for_background_one_shots(authed):
    _, mid = await setup(authed)
    async with get_sessionmaker()() as db:
        for allowed_task in ("chat", "agent", "automation"):
            resolved = await resolve(db, RouteRequest(task=allowed_task))
            assert [m.model_id for m in resolved] == [uuid.UUID(mid)]
        for blocked_task in ("title", "memory", "summarization", "background", "inline"):
            with pytest.raises(NoModelAvailable):
                await resolve(db, RouteRequest(task=blocked_task))


async def test_approval_round_trip_after_eviction(authed, fake: FakeAgyRunner):
    cid, _ = await setup(authed, **{"fs.delete": "ask"})
    fake.replies.append([*say("Deleting."), call("delete_path", "agy_del", path="notes/old.md")])
    run_id = await agent_turn(authed, cid, "delete notes/old.md")
    assert await run_status(authed, run_id) == "waiting_approval"
    assert (Path(get_settings().workspace_path) / "notes" / "old.md").exists()

    fake.evict_all()
    [approval] = (await authed.get("/api/approvals")).json()
    assert "notes/old.md" in approval["summary"]
    await authed.post(f"/api/approvals/{approval['id']}", json={"decision": "approve"})
    fake.replies.append(say("Deleted."))
    await execute_run(uuid.UUID(run_id))
    assert await run_status(authed, run_id) == "completed"

    assert not (Path(get_settings().workspace_path) / "notes" / "old.md").exists()
    [c] = (await timeline(authed, run_id))["tool_calls"]
    assert c["tool_name"] == "delete_path" and c["status"] == "succeeded"
    assert c["approval"]["status"] == "approved"
    sent = fake.bodies[-1]["input"]
    assert sent["type"] == "tool_results" and sent["results"][0]["tool_use_id"] == "agy_del"
    assert fake.bodies[0]["agy_session_id"] is None
    assert fake.bodies[-1]["agy_session_id"] in fake.sessions

    async with get_sessionmaker()() as db:
        row = await db.get(AgySession, f"conv:{cid}:agent")
        assert row is not None and row.agy_session_id == fake.bodies[-1]["agy_session_id"]
        records = list(
            await db.scalars(select(UsageRecord).where(UsageRecord.run_id == uuid.UUID(run_id)))
        )
    assert len(records) == 2
    assert all(r.cost_usd is None and r.cost_source == "unknown" for r in records)


async def test_permissions_and_sorted_tools(authed, fake: FakeAgyRunner):
    cid, _ = await setup(authed, **{"shell.exec": "deny", "fs.read": "autonomous"})
    fake.replies.append([call("read_file", "t_out", path="../outside-secret.txt")])
    fake.replies.append(say("Cannot read outside workspace."))
    run_id = await agent_turn(authed, cid, "read secret")
    assert await run_status(authed, run_id) == "completed"
    names = [t["name"] for t in fake.bodies[0]["tools"]]
    assert names == sorted(names)
    assert "run_shell" not in names
    [c] = (await timeline(authed, run_id))["tool_calls"]
    assert c["status"] == "denied"
    assert "TOP SECRET" not in str(fake.bodies)

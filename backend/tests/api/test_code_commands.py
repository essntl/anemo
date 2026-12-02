"""Claude Code commands, cache hit rates, effort and sub-agent models for Code jobs
(docs/specs/45-code-commands.md)."""

from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import update

from app.core.db import get_sessionmaker
from app.features.code_sessions import cache, commands, parse
from app.features.code_sessions.models import CodeJob
from app.features.devices import relay
from tests.api.test_code_control import KEY, STARTED, FakeSend, error_code, offer, row
from tests.api.test_code_sessions import announce, init, result, send
from tests.api.test_devices import add
from tests.api.test_devices_ws import PATH
from tests.api.test_extension_events import WsClient
from tests.conftest import requires_db

pytestmark = requires_db

CAPS = ["code.commands", "code.options"]


@pytest.fixture
def device_side(monkeypatch: pytest.MonkeyPatch) -> FakeSend:
    fake = FakeSend()
    monkeypatch.setattr(relay, "send", fake)
    return fake


# What Claude Code 2.1.330 printed for /usage on the VM (2 Dec 2026).
USAGE_TEXT = """You are currently using your subscription to power your Claude Code usage

Current session: 25% used · resets Dec 3, 12am (Europe/Berlin)
Current week (all models): 72% used · resets Dec 5, 3pm (Europe/Berlin)
Current week (Fable): 0% used · resets Dec 5, 3pm (Europe/Berlin)

What's contributing to your usage?
Approximate · sessions on this machine only · shares overlap

Last 24h · 798 requests · 3 sessions
  96%  Check which models your subagents use · share covers whole sessions, not only subagents
  92%  Start fresh when you switch tasks · run /clear
  Top subagents: Explore 1%

Last 7d · 10869 requests · 46 sessions
  89%  Start fresh when you switch tasks · run /clear
  Top skills: /emil:choreograph 2%, /claude-api 2%
"""


async def computer(  # type: ignore[no-untyped-def]
    authed, name: str = "PC", *, capabilities: list[str] | None = None
) -> tuple[dict, Any]:
    """A trusted computer that lets Anemo start jobs, saying `capabilities` in its hello."""
    device = await add(authed, name, trust="trusted")
    ws = WsClient(PATH, {})
    await ws.connect()
    await ws.send(
        {
            "type": "hello",
            "token": device["token"],
            "kind": "computer",
            "version": "1.11.0",
            "last_id": None,
            "capabilities": CAPS if capabilities is None else capabilities,
        }
    )
    assert (await ws.json())["type"] == "welcome"
    await offer(ws)
    return device, ws


# -- /usage, read ----------------------------------------------------------------------------


def test_usage_text_becomes_windows_and_contributing_blocks():
    now = datetime(2026, 12, 2, 14, 0, tzinfo=UTC)
    limit, blocks = commands.parse_usage(USAGE_TEXT, now, ZoneInfo("UTC"))
    assert limit is not None
    assert [(w.name, w.utilization, w.status) for w in limit.windows] == [
        ("five_hour", 0.25, "allowed"),
        ("seven_day", 0.72, "allowed"),
        ("seven_day_fable", 0.0, "allowed"),
    ]
    # 12am Berlin on Dec 3 is 23:00 UTC on Dec 2.
    assert limit.windows[0].resets_at == datetime(2026, 12, 2, 23, 0, tzinfo=UTC)
    assert limit.windows[1].resets_at == datetime(2026, 12, 5, 14, 0, tzinfo=UTC)
    assert (limit.limit_type, limit.status) == ("seven_day", "allowed")
    assert [b.title for b in blocks] == [
        "Last 24h · 798 requests · 3 sessions",
        "Last 7d · 10869 requests · 46 sessions",
    ]
    assert blocks[0].lines[0] == (
        "96% Check which models your subagents use · share covers whole sessions, not only "
        "subagents"
    )
    assert blocks[1].lines == [
        "89% Start fresh when you switch tasks · run /clear",
        "Top skills: /emil:choreograph 2%, /claude-api 2%",
    ]


def test_usage_text_at_the_limit_and_text_that_doesnt_read():
    now = datetime(2026, 12, 2, 14, 0, tzinfo=UTC)
    limit, _ = commands.parse_usage(
        "Current session: 100% used · resets 6pm\nCurrent week (Opus): 40% used",
        now,
        ZoneInfo("UTC"),
    )
    assert limit is not None
    assert [(w.name, w.status) for w in limit.windows] == [
        ("five_hour", "rejected"),
        ("seven_day_opus", "allowed"),
    ]
    assert (limit.limit_type, limit.status) == ("five_hour", "rejected")
    assert limit.windows[0].resets_at == datetime(2026, 12, 2, 18, 0, tzinfo=UTC)
    assert limit.windows[1].resets_at is None
    assert commands.parse_usage("Not logged in", now, ZoneInfo("UTC")) == (None, [])


# -- running commands ------------------------------------------------------------------------


async def test_usage_runs_on_the_computer_and_feeds_the_meter(authed, device_side):
    device, ws = await computer(authed)
    device_side.answers["code_command"] = {"command": "usage", "text": USAGE_TEXT}
    r = await authed.post("/api/code/commands", json={"command": "usage"})
    assert r.status_code == 200, r.text
    out = r.json()
    action, fields, timeout = device_side.sent[-1]
    assert (action, fields) == ("code_command", {"command": "usage"})
    assert timeout > 30  # the computer gives Claude Code 30 s
    assert (out["device_id"], out["device_name"], out["text"]) == (device["id"], "PC", USAGE_TEXT)
    assert [b["title"][:8] for b in out["contributing"]] == ["Last 24h", "Last 7d "]
    assert [w["name"] for w in out["usage"]["windows"]] == [
        "five_hour",
        "seven_day",
        "seven_day_fable",
    ]
    (kept,) = (await authed.get("/api/code/usage")).json()["usage"]
    assert kept["device_id"] == device["id"] and kept["job_id"] is None
    assert kept["windows"][1]["utilization"] == 0.72
    await ws.disconnect()


async def test_context_of_a_job_runs_against_its_session(authed, device_side):
    device, ws = await computer(authed)
    await announce(ws, KEY)
    await send(ws, (1, init("s-ctx")), key=KEY)
    job_id = (await authed.get("/api/code/jobs")).json()["jobs"][0]["id"]
    device_side.answers["code_command"] = {"command": "context", "text": "## Context Usage"}
    r = await authed.post("/api/code/commands", json={"command": "context", "job_id": job_id})
    assert r.status_code == 200, r.text
    assert r.json()["text"] == "## Context Usage" and r.json()["usage"] is None
    _, fields, _ = device_side.sent[-1]
    assert fields == {"command": "context", "job_id": KEY, "session": "s-ctx"}
    # Only /context runs against a job.
    r = await authed.post("/api/code/commands", json={"command": "usage", "job_id": job_id})
    assert (r.status_code, error_code(r)) == (422, "command_job")
    await ws.disconnect()


async def test_only_allowlisted_commands_run(authed, device_side):
    _, ws = await computer(authed)
    for command in ("compact", "/usage", "clear", "usage --dangerously-skip-permissions", ""):
        r = await authed.post("/api/code/commands", json={"command": command})
        assert r.status_code == 422, command
    assert device_side.sent == []
    await ws.disconnect()


async def test_which_computer_runs_a_command(authed, device_side):
    r = await authed.post("/api/code/commands", json={"command": "mcp"})
    assert (r.status_code, error_code(r)) == (409, "no_computer")
    old, old_ws = await computer(authed, "Old", capabilities=[])
    r = await authed.post("/api/code/commands", json={"command": "mcp"})
    assert (r.status_code, error_code(r)) == (409, "no_computer")
    r = await authed.post("/api/code/commands", json={"command": "mcp", "device_id": old["id"]})
    assert (r.status_code, error_code(r)) == (409, "commands_unsupported")
    new, new_ws = await computer(authed, "New")
    listed = {
        d["name"]: (d["commands"], d["options"])
        for d in (await authed.get("/api/code/devices")).json()
    }
    assert listed == {"New": (True, True), "Old": (False, False)}
    device_side.answers["code_command"] = {"command": "mcp", "text": "No MCP servers configured."}
    r = await authed.post("/api/code/commands", json={"command": "mcp"})
    assert r.status_code == 200 and r.json()["device_id"] == new["id"]
    # Failures of the computer keep their sentence.
    device_side.answers["code_command"] = relay.ActionFailed("/mcp didn't answer within 30 s.")
    r = await authed.post("/api/code/commands", json={"command": "mcp"})
    assert (r.status_code, error_code(r)) == (422, "device_failed")
    assert r.json()["error"]["message"] == "/mcp didn't answer within 30 s."
    for ws in (old_ws, new_ws):
        await ws.disconnect()


# -- effort and the sub-agent model ----------------------------------------------------------


async def test_a_job_starts_with_effort_and_a_sub_agent_model(authed, device_side):
    device, ws = await computer(authed)
    body = {"device_id": device["id"], "project": "anemo", "prompt": "Fix it"}
    r = await authed.post(
        "/api/code/jobs", json={**body, "effort": "xhigh", "subagent_model": "haiku"}
    )
    assert r.status_code == 201, r.text
    assert (r.json()["effort"], r.json()["subagent_model"]) == ("xhigh", "haiku")
    _, fields, _ = device_side.sent[-1]
    assert (fields["effort"], fields["subagent_model"]) == ("xhigh", "haiku")
    stored = await row()
    assert (stored.effort, stored.subagent_model) == ("xhigh", "haiku")
    for bad in ({"effort": "ultra"}, {"subagent_model": "claude-opus-5-5"}, {"effort": "high "}):
        r = await authed.post("/api/code/jobs", json={**body, **bad})
        assert r.status_code == 422, bad
    await ws.disconnect()


async def test_the_computers_defaults_and_claude_codes_own(authed, device_side):
    device, ws = await computer(authed)
    defaults = {device["id"]: {"model": "sonnet", "effort": "low", "subagent_model": "haiku"}}
    r = await authed.put("/api/settings/code", json={"defaults": defaults})
    assert r.status_code == 200, r.text
    body = {"device_id": device["id"], "project": "anemo", "prompt": "Fix it"}
    assert (await authed.post("/api/code/jobs", json=body)).status_code == 201
    _, fields, _ = device_side.sent[-1]
    assert (fields["model"], fields["effort"], fields["subagent_model"]) == (
        "sonnet",
        "low",
        "haiku",
    )
    # "" is Claude Code's own default, over the computer's.
    explicit = {**body, "model": "", "effort": "", "subagent_model": "opus"}
    device_side.answers["code_start"] = {**STARTED, "job_id": "20261124-101600-st02"}
    assert (await authed.post("/api/code/jobs", json=explicit)).status_code == 201
    _, fields, _ = device_side.sent[-1]
    assert fields["model"] is None and "effort" not in fields
    assert fields["subagent_model"] == "opus"
    bad = {device["id"]: {"effort": "ultra"}}
    assert (await authed.put("/api/settings/code", json={"defaults": bad})).status_code == 422
    await ws.disconnect()


async def test_an_older_desktop_gets_no_options(authed, device_side):
    device, ws = await computer(authed, capabilities=[])
    body = {"device_id": device["id"], "project": "anemo", "prompt": "Fix it"}
    r = await authed.post("/api/code/jobs", json={**body, "effort": "high"})
    assert (r.status_code, error_code(r)) == (409, "options_unsupported")
    assert "1.11.0" in r.json()["error"]["message"]
    assert device_side.sent == []
    # The computer's defaults are left out: the job runs with its own settings.
    defaults = {device["id"]: {"model": "opus", "effort": "max", "subagent_model": "sonnet"}}
    await authed.put("/api/settings/code", json={"defaults": defaults})
    assert (await authed.post("/api/code/jobs", json=body)).status_code == 201
    _, fields, _ = device_side.sent[-1]
    assert fields["model"] == "opus" and "effort" not in fields and "subagent_model" not in fields
    await ws.disconnect()


async def test_follow_ups_keep_the_threads_options_unless_changed(authed, device_side):
    device, ws = await computer(authed)
    body = {"device_id": device["id"], "project": "anemo", "prompt": "Fix it"}
    r = await authed.post(
        "/api/code/jobs", json={**body, "effort": "high", "subagent_model": "sonnet"}
    )
    job_id = r.json()["id"]
    await announce(ws, KEY, state="done")
    await send(ws, (1, init("s-1")), key=KEY)
    device_side.answers["code_start"] = {**STARTED, "job_id": "20261124-101600-st02"}
    r = await authed.post(f"/api/code/jobs/{job_id}/follow-up", json={"prompt": "More"})
    assert r.status_code == 201, r.text
    _, fields, _ = device_side.sent[-1]
    assert (fields["effort"], fields["subagent_model"]) == ("high", "sonnet")
    await announce(ws, "20261124-101600-st02", state="done")
    await send(ws, (1, init("s-1")), key="20261124-101600-st02")
    device_side.answers["code_start"] = {**STARTED, "job_id": "20261124-101700-st03"}
    r = await authed.post(
        f"/api/code/jobs/{job_id}/follow-up",
        json={"prompt": "Again", "effort": "low", "model": "haiku"},
    )
    assert r.status_code == 201, r.text
    _, fields, _ = device_side.sent[-1]
    assert (fields["model"], fields["effort"], fields["subagent_model"]) == (
        "haiku",
        "low",
        "sonnet",
    )
    await ws.disconnect()


async def test_a_message_with_other_options_restarts_the_job_resumed(authed, device_side):
    device, ws = await computer(authed)
    body = {"device_id": device["id"], "project": "anemo", "prompt": "Fix it"}
    job_id = (await authed.post("/api/code/jobs", json=body)).json()["id"]
    await send(ws, (1, init("s-1")), key=KEY)
    device_side.answers["code_start"] = {**STARTED, "job_id": "20261124-101600-st02"}
    r = await authed.post(
        f"/api/code/jobs/{job_id}/messages", json={"prompt": "Think harder", "effort": "max"}
    )
    assert r.status_code == 201, r.text
    actions = [a for a, _, _ in device_side.sent]
    assert actions[-2:] == ["code_cancel", "code_start"]
    _, fields, _ = device_side.sent[-1]
    assert (fields["prompt"], fields["resume_session"], fields["effort"]) == (
        "Think harder",
        "s-1",
        "max",
    )
    assert (await authed.get(f"/api/code/jobs/{job_id}")).json()["messages"][0]["state"] == (
        "followed_up"
    )
    await ws.disconnect()


# -- cache hit rates -------------------------------------------------------------------------


def test_the_hit_rate_formula():
    assert cache.hit_rate(0, 0, 0) is None
    assert cache.hit_rate(100, 800, 100) == 0.8


def test_a_result_says_how_many_requests_it_took():
    usage = {"input_tokens": 10, "cache_read_input_tokens": 900, "iterations": [{}, {}, {}]}
    tokens = parse._tokens(usage, 14)
    assert tokens is not None and tokens.requests == 3
    tokens = parse._tokens({"input_tokens": 10}, 14)
    assert tokens is not None and tokens.requests == 14 and tokens.as_json()["requests"] == 14
    tokens = parse._tokens({"input_tokens": 10})
    assert tokens is not None and "requests" not in tokens.as_json()


async def test_cache_stats_of_the_last_day_and_week(authed):
    _, ws = await computer(authed)
    keys = ["20261124-090000-ca01", "20261124-090000-ca02", "20261124-090000-ca03"]
    for key in keys:
        await announce(ws, key, state="done")
    tokens = [
        {"input": 100, "output": 5, "cache_read": 8_000, "cache_creation": 1_900, "requests": 4},
        {"input": 500, "output": 5, "cache_read": 0, "cache_creation": 4_500},
        {"input": 1, "output": 1, "cache_read": 999_999, "cache_creation": 0, "requests": 1},
    ]
    now = datetime.now(UTC)
    ended = [now - timedelta(hours=2), now - timedelta(days=3), now - timedelta(days=9)]
    async with get_sessionmaker()() as db:
        for key, counts, at in zip(keys, tokens, ended, strict=True):
            await db.execute(
                update(CodeJob).where(CodeJob.job_key == key).values(tokens=counts, ended_at=at)
            )
        await db.commit()
    r = await authed.get("/api/code/cache")
    assert r.status_code == 200, r.text
    day, week = r.json()["windows"]
    assert (day["name"], day["jobs"], day["hit_rate"], day["avg_context"]) == ("24h", 1, 0.8, 2_500)
    assert (week["name"], week["jobs"], week["input"], week["cache_read"]) == ("7d", 2, 600, 8_000)
    assert week["cache_creation"] == 6_400 and week["requests"] == 4
    assert week["hit_rate"] == 8_000 / 15_000
    assert week["avg_context"] == 2_500  # only the job that says its requests
    await ws.disconnect()


async def test_a_jobs_tokens_say_its_requests(authed):
    _, ws = await computer(authed)
    await announce(ws, KEY)
    usage = {
        "input_tokens": 50,
        "output_tokens": 10,
        "cache_read_input_tokens": 4_000,
        "cache_creation_input_tokens": 950,
        "iterations": [{}, {}],
    }
    await send(ws, (1, init()), (2, result(usage=usage)), key=KEY)
    (job,) = (await authed.get("/api/code/jobs")).json()["jobs"]
    assert job["tokens"] == {
        "input": 50,
        "output": 10,
        "cache_read": 4_000,
        "cache_creation": 950,
        "requests": 2,
    }
    assert (job["effort"], job["subagent_model"]) == (None, None)
    await ws.disconnect()

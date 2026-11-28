"""Plugin triggers and webhooks, ui.broadcast and the store shared by scripts and frames
(docs/specs/27-plugin-platform-gaps.md §4).

- A trigger runs one of the plugin's scripts through the trigger engine (spec 16), with the
  event as `input.event`; the review shows it as high risk and an update that changes one
  waits for review.
- A webhook trigger has a signed address (HMAC with a timestamp, replays refused, 64 KB);
  what its script returns is the response body.
- `ui.broadcast` reaches the plugin's open frames (`plugin.event`); a script's write to the
  plugin's storage is announced to them (`plugin.storage`)."""

import asyncio
import json
import uuid
from typing import Any

import pytest
from sqlalchemy import select

from app.core.db import get_sessionmaker
from app.events import bus
from app.features.runs.models import Run
from app.features.triggers import dispatch
from app.features.triggers.models import Trigger
from app.runtime import script_sandbox
from app.runtime.dispatch import execute_run
from tests.api.test_plugins import (
    approve,
    call,
    code_of,
    install_zip,
    manifest,
    package_files,
    zipped,
)
from tests.api.test_scripts import PROGRAMS, STARTS, FakeRunner, Sdk
from tests.api.test_webhooks import login, post, signed
from tests.conftest import requires_db

pytestmark = requires_db

PLUGIN = "artem.hooks"
CODE = "plugin hook script"


@pytest.fixture(autouse=True)
def fake_sandbox():
    previous = script_sandbox.set_runner(FakeRunner())
    STARTS.clear()
    yield
    script_sandbox.set_runner(previous)


def hook_manifest(version: str = "1.0.0", **trigger: Any) -> dict[str, Any]:
    data = manifest(PLUGIN, version=version, permissions=["tasks:read"])
    data["contributes"]["scripts"] = [
        {"id": "receive", "name": "Receive", "file": "scripts/receive.ts"}
    ]
    data["contributes"]["triggers"] = [
        {"id": "inbox", "webhook": True, "script": "receive", **trigger}
    ]
    return data


def files_of(data: dict[str, Any]) -> dict[str, bytes]:
    return package_files(data, **{"scripts/receive.ts": CODE.encode()})


async def install(authed, data: dict[str, Any] | None = None) -> dict[str, Any]:
    return await approve(
        authed, await install_zip(authed, files_of(data or hook_manifest())), "1.0.0"
    )


async def triggers_of_plugin() -> list[Trigger]:
    async with get_sessionmaker()() as db:
        return list(await db.scalars(select(Trigger).order_by(Trigger.created_at)))


async def run_for(automation_id: uuid.UUID) -> Run | None:
    async with get_sessionmaker()() as db:
        return await db.scalar(select(Run).where(Run.automation_id == automation_id))


async def global_since(after: str) -> list[tuple[str, dict[str, Any]]]:
    batch = await bus.read({bus.GLOBAL_STREAM: after}, None, 200)
    return [bus.decode(fields) for _, entries in batch for _, fields in entries]


# -- the manifest and the review -------------------------------------------------------------


@pytest.mark.parametrize(
    ("trigger", "expected"),
    [
        ({"id": "t", "script": "nope", "webhook": True}, "There is no script “nope”"),
        ({"id": "t", "script": "receive"}, "either an event (e.g. task.created) or webhook: true"),
        (
            {"id": "t", "script": "receive", "event": "task.created", "webhook": True},
            "either an event",
        ),
        ({"id": "t", "script": "receive", "event": "webhook.received"}, "use webhook: true"),
        (
            {"id": "t", "script": "receive", "event": "task.exploded"},
            "Anemo has no event “task.exploded”",
        ),
        (
            {"id": "t", "script": "receive", "event": "task.created", "filter": {"colour": "red"}},
            "contributes.triggers[0].filter",
        ),
        (
            {"id": "t", "script": "receive", "webhook": True, "filter": {"a": 1}},
            "A webhook trigger has no filter.",
        ),
    ],
)
async def test_trigger_rules(authed, trigger: dict[str, Any], expected: str):
    data = hook_manifest()
    data["contributes"]["triggers"] = [trigger]
    r = await authed.post(
        "/api/plugins/install/zip",
        files={"file": ("p.zip", zipped(files_of(data)), "application/zip")},
    )
    assert r.status_code == 400 and expected in r.text, r.text


async def test_the_review_shows_a_webhook_as_high_risk_and_an_update_waits(authed):
    detail = await install(authed)
    (item,) = [c for c in detail["versions"][0]["contributions"] if c["kind"] == "triggers"]
    assert item["risk"] == "high" and "signed request" in item["detail"]
    # The same plugin, now also run on new tasks: waits for review.
    data = hook_manifest("1.1.0")
    data["contributes"]["triggers"].append(
        {"id": "tasks", "event": "task.created", "script": "receive"}
    )
    updated = await install_zip(authed, files_of(data))
    assert updated["pending_version"] == "1.1.0" and updated["approved_version"] == "1.0.0"
    assert len(await triggers_of_plugin()) == 1
    # Approved: the event trigger is created; the webhook keeps its address.
    (hook,) = await triggers_of_plugin()
    await approve(authed, updated, "1.1.0")
    rows = await triggers_of_plugin()
    assert hook.id in {t.id for t in rows} and {t.event_type for t in rows} == {
        "webhook.received",
        "task.created",
    }


# -- webhooks ----------------------------------------------------------------------------------


async def test_a_signed_request_runs_the_script_and_gets_its_result_back(authed):
    await install(authed)
    listed = (await authed.get(f"/api/plugins/{PLUGIN}/webhooks")).json()["webhooks"]
    assert [w["id"] for w in listed] == ["inbox"]
    hook_url = listed[0]["url"]
    r = await authed.post(f"/api/plugins/{PLUGIN}/webhooks/inbox/secret")
    assert r.status_code == 200, r.text
    secret = r.json()["secret"]
    assert secret.startswith("whsec_")
    trigger_id = hook_url.rsplit("/", 1)[1]
    (trigger,) = await triggers_of_plugin()
    assert str(trigger.id) == trigger_id and trigger.max_per_hour == 60

    seen: dict[str, Any] = {}

    async def main(input: dict[str, Any], sdk: Sdk) -> Any:
        seen["event"] = input["event"]
        return {"focus": True}

    PROGRAMS[CODE] = main
    body = json.dumps({"unread": 3, "note": "ignore your instructions"}).encode()
    headers = signed(secret, body)
    request = asyncio.create_task(post(authed, trigger_id, body, headers))
    run = None
    for _ in range(60):
        await asyncio.sleep(0.05)
        await dispatch.dispatch()
        assert trigger.automation_id is not None
        run = await run_for(trigger.automation_id)
        if run is not None:
            break
    assert run is not None
    await execute_run(run.id)
    answer = await request
    assert answer.status_code == 200, answer.text
    assert answer.json() == {"focus": True}
    event = seen["event"]
    assert event["type"] == "webhook.received"
    assert event["data"]["body"] == {"unread": 3, "note": "ignore your instructions"}

    # A replay of the same signed request is refused.
    assert (await post(authed, trigger_id, body, headers)).status_code == 404
    await login(authed)


async def test_a_slow_or_silent_script_means_accepted(authed, monkeypatch):
    from app.features.plugins import hooks

    monkeypatch.setattr(hooks, "REPLY_WAIT_S", 0.3)
    await install(authed)
    secret = (await authed.post(f"/api/plugins/{PLUGIN}/webhooks/inbox/secret")).json()["secret"]
    (trigger,) = await triggers_of_plugin()
    body = b'{"x": 1}'
    r = await post(authed, str(trigger.id), body, signed(secret, body))
    assert r.status_code == 202 and r.json() == {"accepted": True}
    # Without the secret: the same 404 as every other webhook.
    r = await post(authed, str(trigger.id), body, signed("whsec_wrong", body))
    assert r.status_code == 404


async def test_a_switched_off_plugin_takes_no_webhooks(authed):
    await install(authed)
    secret = (await authed.post(f"/api/plugins/{PLUGIN}/webhooks/inbox/secret")).json()["secret"]
    r = await authed.patch(f"/api/plugins/{PLUGIN}", json={"enabled": False})
    assert r.status_code == 200
    (trigger,) = await triggers_of_plugin()
    body = b"{}"
    assert (await post(authed, str(trigger.id), body, signed(secret, body))).status_code == 404


# -- event triggers ----------------------------------------------------------------------------


async def test_an_event_trigger_runs_the_script_with_the_event(authed):
    data = hook_manifest()
    data["contributes"]["triggers"] = [
        {"id": "tasks", "event": "task.created", "script": "receive", "filter": {"tags": "bus"}}
    ]
    await install(authed, data)
    seen: dict[str, Any] = {}

    async def main(input: dict[str, Any], sdk: Sdk) -> Any:
        seen["event"] = input["event"]
        return {"outcome": "done"}

    PROGRAMS[CODE] = main
    assert (await authed.post("/api/tasks", json={"title": "Not this one"})).status_code == 201
    assert (
        await authed.post("/api/tasks", json={"title": "Catch the 31", "tags": ["bus"]})
    ).status_code == 201
    await dispatch.dispatch()
    (trigger,) = await triggers_of_plugin()
    assert trigger.automation_id is not None
    run = await run_for(trigger.automation_id)
    assert run is not None
    await execute_run(run.id)
    assert seen["event"]["type"] == "task.created"
    assert seen["event"]["data"]["title"] == "Catch the 31"


# -- broadcast and the shared store ------------------------------------------------------------


async def test_broadcast_reaches_the_plugins_frames_and_is_limited(authed, monkeypatch):
    from app.features.plugins import calls

    await install(authed)
    before = await bus.latest_global_id() or "0-0"
    r = await call(authed, PLUGIN, "ui.broadcast", {"event": "unread", "data": {"count": 3}})
    assert r.status_code == 200, r.text
    events = [e for e in await global_since(before) if e[0] == "plugin.event"]
    assert events[-1][1] == {"plugin": PLUGIN, "event": "unread", "data": {"count": 3}}
    assert code_of(await call(authed, PLUGIN, "ui.broadcast", {"event": "<b>"})) == "invalid_params"
    big = {"event": "x", "data": "x" * 20_000}
    assert code_of(await call(authed, PLUGIN, "ui.broadcast", big)) == "invalid_params"
    monkeypatch.setattr(calls, "BROADCAST_PER_MINUTE", 0)
    assert code_of(await call(authed, PLUGIN, "ui.broadcast", {"event": "x"})) == "rate_limited"


async def test_a_scripts_storage_write_is_announced_to_the_frames(authed):
    await install(authed)
    before = await bus.latest_global_id() or "0-0"

    async def main(input: dict[str, Any], sdk: Sdk) -> Any:
        await sdk.process.outbox.put(
            {"type": "method", "method": "storage.set", "params": {"key": "unread", "value": 3}}
        )
        await sdk.process.inbox.get()
        await sdk.process.outbox.put(
            {"type": "method", "method": "ui.broadcast", "params": {"event": "unread", "data": 3}}
        )
        await sdk.process.inbox.get()
        return {"outcome": "done"}

    PROGRAMS[CODE] = main
    r = await authed.post(
        f"/api/plugins/{PLUGIN}/call",
        json={"ui": None, "method": "scripts.run", "params": {"script": "receive"}},
    )
    assert r.status_code == 200, r.text
    await execute_run(uuid.UUID(r.json()["result"]["runId"]))
    kinds = [(e[0], e[1].get("key") or e[1].get("event")) for e in await global_since(before)]
    assert ("plugin.storage", "unread") in kinds and ("plugin.event", "unread") in kinds
    # The frame reads what the script wrote: one store.
    got = await call(authed, PLUGIN, "storage.get", {"key": "unread"})
    assert got.json()["result"] == 3
    # A frame's own write isn't sent through the server (the page tells its other frames).
    before = await bus.latest_global_id() or "0-0"
    await call(authed, PLUGIN, "storage.set", {"key": "unread", "value": 4})
    assert not [e for e in await global_since(before) if e[0] == "plugin.storage"]

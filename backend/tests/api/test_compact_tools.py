"""Compact toolset (`use_tool` proxy) and expanded profile tool groups end to end."""

import json
import uuid

import pytest

from app.core.db import get_sessionmaker
from app.providers.adapters.fake import FakeAdapter
from app.providers.base import Done, TextDelta, ToolCall
from app.runtime.dispatch import execute_run
from app.runtime.request_size import first_request
from tests.api.test_agent import (
    agent_turn,
    run_status,
    script,
    timeline,
    tool_results_sent_to_model,
)
from tests.conftest import requires_db

pytestmark = requires_db


@pytest.fixture(autouse=True)
def _clear_scripts():
    FakeAdapter.scripts.clear()
    yield


def _use_tool(target: str, arguments: dict | None = None) -> ToolCall:
    payload: dict = {"name": target}
    if arguments is not None:
        payload["arguments"] = arguments
    return ToolCall(id=f"c_{uuid.uuid4().hex[:8]}", name="use_tool", arguments=payload)


async def _setup_compact(client, *, compact_tools: bool = True, **permission_levels):
    pid = (await client.post("/api/providers", json={"name": "Local", "type": "fake"})).json()["id"]
    mid = (
        await client.post(
            "/api/models",
            json={
                "provider_id": pid,
                "model_key": "scripted",
                "capabilities": {"tools": True},
                "context_window": 256_000,
                "compact_tools": compact_tools,
            },
        )
    ).json()["id"]
    await client.put("/api/settings/models", json={"chat": mid})
    if permission_levels:
        r = await client.put("/api/settings/permissions", json={"levels": permission_levels})
        assert r.status_code == 200, r.text
    return (await client.post("/api/conversations", json={})).json()["id"]


async def test_compact_tools_inspect_execute_and_preserve_prompt_prefix(authed):
    cid = await _setup_compact(authed, compact_tools=True)
    script(
        "add a task to buy coffee",
        [_use_tool("create_task"), Done("tool_use")],
        [_use_tool("create_task", {"title": "Buy coffee"}), Done("tool_use")],
        [TextDelta("Added Buy coffee."), Done("end")],
    )
    before_reqs = len(FakeAdapter.requests)
    run_id = await agent_turn(authed, cid, "add a task to buy coffee")
    assert await run_status(authed, run_id) == "completed"

    reqs = FakeAdapter.requests[before_reqs:]
    assert len(reqs) == 3
    # Every step receives the exact same tool list so prompt caching stays hot.
    assert reqs[0].tools == reqs[1].tools == reqs[2].tools
    sent_names = {t.name for t in reqs[0].tools}
    assert "use_tool" in sent_names
    assert "create_task" not in sent_names
    assert "read_file" in sent_names

    # request_size.first_request agrees with the compact specs actually sent.
    async with get_sessionmaker()() as db:
        size = await first_request(db, uuid.UUID(run_id))
    assert sorted(p.name for p in size.tools) == sorted(sent_names)

    # Step 1 returned the full standalone schema for create_task.
    results = tool_results_sent_to_model()
    schema_payload = json.loads(results[0])
    assert schema_payload["name"] == "create_task"
    assert "title" in schema_payload["input_schema"]["properties"]

    # Step 2 unwrapped to the real tool name on the timeline and actually created the task.
    calls = (await timeline(authed, run_id))["tool_calls"]
    assert [c["tool_name"] for c in calls] == ["use_tool", "create_task"]
    assert all(c["status"] == "succeeded" for c in calls)
    tasks = (await authed.get("/api/tasks")).json()
    assert any(t["title"] == "Buy coffee" for t in tasks)


async def test_compact_tools_respects_approvals_and_validation_hints(authed):
    cid = await _setup_compact(authed, compact_tools=True, **{"tasks.write": "ask"})
    script(
        "make an approved task",
        # Bad args first -> validation error should hint to inspect via use_tool.
        [_use_tool("create_task", {}), Done("tool_use")],
        [_use_tool("create_task", {"title": "Approved task"}), Done("tool_use")],
        [TextDelta("Created after approval."), Done("end")],
    )
    run_id = await agent_turn(authed, cid, "make an approved task")
    assert await run_status(authed, run_id) == "waiting_approval"

    calls = (await timeline(authed, run_id))["tool_calls"]
    assert [c["tool_name"] for c in calls] == ["create_task", "create_task"]
    assert calls[0]["status"] == "failed"
    assert "use_tool" in (calls[0]["result"] or "")
    assert calls[1]["status"] == "waiting_approval"

    approval_id = calls[1]["approval"]["id"]
    r = await authed.post(f"/api/approvals/{approval_id}", json={"decision": "approve"})
    assert r.status_code == 200
    await execute_run(uuid.UUID(run_id))

    assert await run_status(authed, run_id) == "completed"
    tasks = (await authed.get("/api/tasks")).json()
    assert any(t["title"] == "Approved task" for t in tasks)


async def test_profile_tool_groups_can_exclude_documents_and_plugins(authed):
    cid = await _setup_compact(authed, compact_tools=False)
    prof = (
        await authed.post(
            "/api/profiles",
            json={"name": "Tasks only", "tool_groups": ["tasks"]},
        )
    ).json()

    script("check tasks", [TextDelta("OK"), Done("end")])
    r = await authed.post(
        f"/api/conversations/{cid}/turns",
        json={"text": "check tasks", "mode": "agent", "profile_id": prof["id"]},
    )
    assert r.status_code == 202, r.text
    await execute_run(uuid.UUID(r.json()["run_id"]))

    sent_names = {t.name for t in FakeAdapter.requests[-1].tools}
    assert "list_tasks" in sent_names
    assert "read_file" in sent_names
    for excluded in (
        "read_document",
        "list_documents",
        "plugin_list",
        "create_event",
        "create_schedule",
    ):
        assert excluded not in sent_names

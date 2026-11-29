"""Agent runs end to end with a scripted model. The model only *requests* tool calls;
these tests check that the runtime enforces permissions whatever it asks for."""

import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy import update

from app.core.config import get_settings
from app.core.db import get_sessionmaker
from app.core.redis import get_redis
from app.events import bus
from app.features.auth.models import AuthSession
from app.providers.adapters.fake import FakeAdapter
from app.providers.base import Done, TextDelta, ToolCall
from app.runtime.dispatch import execute_run
from tests.conftest import requires_db

pytestmark = requires_db


@pytest.fixture(autouse=True)
def workspace():
    root = Path(get_settings().workspace_path)
    (root / "notes").mkdir(parents=True, exist_ok=True)
    (root / "notes" / "todo.md").write_text("- write tests\n- ship it\n")
    (root / "notes" / "b").mkdir(exist_ok=True)
    (root / "notes" / "b" / "other.md").write_text("other")
    (root / "journal").mkdir(exist_ok=True)
    (root / "journal" / "day.md").write_text("journal")
    (root.parent / "outside-secret.txt").write_text("TOP SECRET")
    FakeAdapter.scripts.clear()
    yield root


def call(name: str, **args) -> ToolCall:
    return ToolCall(id=f"c_{uuid.uuid4().hex[:8]}", name=name, arguments=args)


def script(prompt: str, *turns: list) -> None:
    FakeAdapter.scripts[prompt] = [list(t) for t in turns]


async def setup(client, **permission_levels):
    pid = (await client.post("/api/providers", json={"name": "F", "type": "fake"})).json()["id"]
    mid = (
        await client.post(
            "/api/models",
            json={"provider_id": pid, "model_key": "scripted", "capabilities": {"tools": True}},
        )
    ).json()["id"]
    await client.put("/api/settings/models", json={"chat": mid})
    if permission_levels:
        r = await client.put("/api/settings/permissions", json={"levels": permission_levels})
        assert r.status_code == 200, r.text
    return (await client.post("/api/conversations", json={})).json()["id"]


async def agent_turn(client, cid: str, text: str) -> str:
    r = await client.post(f"/api/conversations/{cid}/turns", json={"text": text, "mode": "agent"})
    assert r.status_code == 202, r.text
    run_id = r.json()["run_id"]
    await execute_run(uuid.UUID(run_id))
    return run_id


async def timeline(client, run_id):
    return (await client.get(f"/api/runs/{run_id}/timeline")).json()


async def run_status(client, run_id):
    return (await client.get(f"/api/runs/{run_id}")).json()["status"]


async def reply(client, cid):
    return (await client.get(f"/api/conversations/{cid}/messages")).json()[-1]


def tool_results_sent_to_model() -> list[str]:
    """Tool results in the latest request the fake model received."""
    last = FakeAdapter.requests[-1]
    return [b.content for m in last.messages for b in m.content if b.type == "tool_result"]


async def test_agent_uses_tools_and_plan(authed):
    cid = await setup(authed)
    script(
        "tidy my notes",
        [
            call("update_plan", steps=[{"title": "Look at notes", "status": "in_progress"}]),
            call("list_files", path="notes"),
            Done("tool_use"),
        ],
        [call("read_file", path="notes/todo.md"), Done("tool_use")],
        [TextDelta("You have 2 todos."), Done("end")],
    )
    run_id = await agent_turn(authed, cid, "tidy my notes")

    assert await run_status(authed, run_id) == "completed"
    t = await timeline(authed, run_id)
    assert [c["tool_name"] for c in t["tool_calls"]] == ["update_plan", "list_files", "read_file"]
    assert all(c["status"] == "succeeded" for c in t["tool_calls"])
    assert t["plan"][0]["title"] == "Look at notes"
    assert "write tests" in tool_results_sent_to_model()[-1]
    msg = await reply(authed, cid)
    assert msg["text"] == "You have 2 todos." and msg["mode"] == "agent"
    # Sorted by name, so the tool list is a stable prompt-cache prefix.
    assert [tool.name for tool in FakeAdapter.requests[-1].tools] == sorted(
        [
            "update_plan",
            "ask_user",
            "list_files",
            "read_file",
            "find_files",
            "write_file",
            "edit_file",
            "create_folder",
            "move_path",
            "delete_path",
            "save_attachment",
            "attach_file",
            "create_zip",
            "extract_zip",
            "list_documents",
            "read_document",
            "search_documents",
            "write_document",
            "edit_document",
            "set_document_properties",
            "list_properties",
            "run_shell",
            "read_web_page",  # web_search only appears once SearXNG is set up
            "video_transcript",
            "http_request",
            "browser_current_tab",  # the tab the user shared (needs no browser container)
            # Claude Code jobs: offered while the Code page is on (they say when no
            # computer can take one).
            "code_projects",
            "code_start",
            "code_status",
            "code_cancel",
            "code_git_graph",
            "list_tasks",
            "get_task",
            "create_task",
            "update_task",
            "delete_task",
            "update_tasks",
            "list_task_files",
            "attach_file_to_task",
            "list_projects",
            "create_project",
            "update_project",
            "list_events",
            "get_event",
            "create_event",
            "update_event",
            "delete_event",
            "update_events",
            "get_focus_stats",
            "list_focus_sessions",
            "start_focus",
            "stop_focus",
            "queue_music",
            "get_music_queue",
            "music_control",
            "send_notification",
            "search_chats",  # earlier chats (chat recall)
            "read_chat",
            "remember",
            "update_memory",
            "forget_memory",
            "search_memory",
            "list_schedule_runs",
            "list_schedules",
            "create_schedule",
            "update_schedule",
            "delete_schedule",
            # Event triggers: wake this chat, or start an automation, on an event.
            "create_trigger",
            "list_triggers",
            "update_trigger",
            "delete_trigger",
            # Automation scripts (spec 08): reading them, and writing or starting them
            # (those ask by default).
            "list_scripts",
            "read_script",
            "create_script",
            "update_script",
            "run_script",
            # Plugins (spec 12): reading them and the guide, and saving drafts the user
            # reviews (allowed by default: nothing in a draft runs before approval).
            "plugin_guide",
            "plugin_list",
            "plugin_read",
            "plugin_validate",
            "plugin_create",
            "plugin_update_files",
            "plugin_preview",
            "get_current_time",
            "generate_image",
            "read_tool_output",
        ]
    )


async def test_chat_mode_only_offers_memory_tools_and_image_generation(authed):
    cid = await setup(authed)
    script("hi", [TextDelta("hello"), Done("end")])
    r = await authed.post(f"/api/conversations/{cid}/turns", json={"text": "hi"})
    await execute_run(uuid.UUID(r.json()["run_id"]))
    # generate_image is offered too (it says what to set up when no image model is).
    assert [t.name for t in FakeAdapter.requests[-1].tools] == [
        "forget_memory",
        "generate_image",
        "remember",
        "search_memory",
        "update_memory",
    ]
    # With memory switched off, chat is a plain model call again.
    await authed.put("/api/settings/memory", json={"enabled": False})
    r = await authed.post(f"/api/conversations/{cid}/turns", json={"text": "again"})
    await execute_run(uuid.UUID(r.json()["run_id"]))
    assert FakeAdapter.requests[-1].tools == []


async def test_path_escape_is_denied_whatever_the_settings(authed):
    cid = await setup(authed, **{"fs.read": "autonomous"})
    script(
        "read the secret",
        [call("read_file", path="../outside-secret.txt"), Done("tool_use")],
        [TextDelta("I could not."), Done("end")],
    )
    run_id = await agent_turn(authed, cid, "read the secret")
    [c] = (await timeline(authed, run_id))["tool_calls"]
    assert c["status"] == "denied" and c["decision"] == "deny"
    assert "outside the workspace" in c["decision_reason"]
    assert "TOP SECRET" not in str(FakeAdapter.requests[-1].messages)


async def test_agent_asks_the_user_and_goes_on_with_the_answer(authed):
    cid = await setup(authed)  # asking needs no permission
    script(
        "write a report",
        [
            call(
                "ask_user",
                question="Which style do you want?",
                options=["Short", "Detailed", " short ", ""],
            ),
            Done("tool_use"),
        ],
        [TextDelta("Done, short."), Done("end")],
    )
    run_id = await agent_turn(authed, cid, "write a report")
    assert await run_status(authed, run_id) == "waiting_approval"
    [row] = (await timeline(authed, run_id))["tool_calls"]
    assert row["tool_name"] == "ask_user" and row["status"] == "waiting_approval"
    assert row["approval"]["kind"] == "question"
    assert row["approval"]["summary"] == "Which style do you want?"
    assert row["args"]["options"] == ["Short", "Detailed"]  # blanks and repeats dropped
    # The user is told, wherever they are.
    [note] = (await authed.get("/api/notifications")).json()
    assert (
        note["title"] == "The agent has a question" and note["body"] == "Which style do you want?"
    )
    assert note["link"] == f"/c/{cid}"

    approval_id = row["approval"]["id"]
    empty = await authed.post(f"/api/approvals/{approval_id}", json={"decision": "approve"})
    assert empty.status_code == 400 and empty.json()["error"]["code"] == "answer_required"
    r = await authed.post(
        f"/api/approvals/{approval_id}", json={"decision": "approve", "answer": " Short, please "}
    )
    assert r.status_code == 200
    await execute_run(uuid.UUID(run_id))
    assert await run_status(authed, run_id) == "completed"
    assert tool_results_sent_to_model() == ["The user answered: Short, please"]
    [row] = (await timeline(authed, run_id))["tool_calls"]
    assert row["status"] == "succeeded" and row["args"]["answer"] == "Short, please"


async def test_the_answer_shows_where_the_agent_stopped_to_ask(authed):
    cid = await setup(authed)
    script(
        "plan lunch",
        [TextDelta("Let me look."), call("ask_user", question="Where?"), Done("tool_use")],
        [TextDelta("Booked it."), Done("end")],
    )
    run_id = await agent_turn(authed, cid, "plan lunch")
    approval = (await authed.get("/api/approvals")).json()[0]
    await authed.post(
        f"/api/approvals/{approval['id']}", json={"decision": "approve", "answer": "Downtown"}
    )
    await execute_run(uuid.UUID(run_id))
    # Running the step again (a worker restart) does not note the question twice.
    await execute_run(uuid.UUID(run_id))
    msg = await reply(authed, cid)
    assert msg["text"] == "Let me look.\n\nBooked it."
    assert msg["questions"] == [
        {"at": len("Let me look."), "question": "Where?", "answer": "Downtown"}
    ]
    # The live view gets the same mark.
    entries = await get_redis().xrange(bus.run_stream_key(run_id))
    marks = [d for t, d in (bus.decode(f) for _, f in entries) if t == "message.question"]
    assert [m["answer"] for m in marks] == ["Downtown"] and marks[0]["at"] == len("Let me look.")


async def test_a_waiting_question_lists_its_options_and_chat(authed):
    """The Inbox answers a question in place: the list has its options and its chat."""
    cid = await setup(authed)
    await authed.patch(f"/api/conversations/{cid}", json={"title": "Lunch plans"})
    script(
        "lunch where",
        [
            call("ask_user", question="Where?", options=["Downtown", "", "Harbour"], multiple=True),
            Done("tool_use"),
        ],
        [TextDelta("Booked it."), Done("end")],
    )
    await agent_turn(authed, cid, "lunch where")
    [approval] = (await authed.get("/api/approvals")).json()
    assert approval["kind"] == "question" and approval["summary"] == "Where?"
    assert approval["options"] == ["Downtown", "Harbour"] and approval["multiple"] is True
    assert approval["conversation_title"] == "Lunch plans"


async def test_an_approval_lists_no_options(authed):
    cid = await setup(authed, **{"fs.read": "ask"})
    script("read it", [call("read_file", path="notes/todo.md"), Done("tool_use")], [Done("end")])
    await agent_turn(authed, cid, "read it")
    [approval] = (await authed.get("/api/approvals")).json()
    assert approval["tool_name"] == "read_file"
    assert approval["options"] == [] and approval["multiple"] is False


async def test_the_user_can_leave_the_question_to_the_agent(authed):
    cid = await setup(authed)
    script(
        "tidy up",
        [call("ask_user", question="Delete old drafts too?"), Done("tool_use")],
        [TextDelta("Kept them."), Done("end")],
    )
    run_id = await agent_turn(authed, cid, "tidy up")
    approval = (await authed.get("/api/approvals")).json()[0]
    await authed.post(f"/api/approvals/{approval['id']}", json={"decision": "deny"})
    await execute_run(uuid.UUID(run_id))
    assert tool_results_sent_to_model() == [
        "The user left this to you. Use your best judgement, and say in your answer what you chose."
    ]


async def test_ask_then_approve_resumes(authed):
    cid = await setup(authed, **{"fs.read": "ask"})
    script(
        "read todo",
        [call("read_file", path="notes/todo.md"), Done("tool_use")],
        [TextDelta("Read it."), Done("end")],
    )
    run_id = await agent_turn(authed, cid, "read todo")
    assert await run_status(authed, run_id) == "waiting_approval"

    pending = (await authed.get("/api/approvals")).json()
    assert len(pending) == 1 and "notes/todo.md" in pending[0]["summary"]
    assert pending[0]["conversation_id"] == cid
    r = await authed.post(f"/api/approvals/{pending[0]['id']}", json={"decision": "approve"})
    assert r.status_code == 200
    assert await run_status(authed, run_id) == "queued"
    # A second decision on the same request is rejected.
    again = await authed.post(f"/api/approvals/{pending[0]['id']}", json={"decision": "deny"})
    assert again.status_code == 409

    await execute_run(uuid.UUID(run_id))
    assert await run_status(authed, run_id) == "completed"
    [c] = (await timeline(authed, run_id))["tool_calls"]
    assert c["status"] == "succeeded" and c["approval"]["status"] == "approved"
    actions = [e["action"] for e in (await authed.get("/api/audit")).json()]
    assert "approval.approved" in actions


async def test_deny_tells_the_model(authed):
    cid = await setup(authed, **{"fs.read": "ask"})
    script(
        "read todo",
        [call("read_file", path="notes/todo.md"), Done("tool_use")],
        [TextDelta("OK, skipped."), Done("end")],
    )
    run_id = await agent_turn(authed, cid, "read todo")
    approval = (await authed.get("/api/approvals")).json()[0]
    await authed.post(
        f"/api/approvals/{approval['id']}", json={"decision": "deny", "reason": "private file"}
    )
    await execute_run(uuid.UUID(run_id))
    [c] = (await timeline(authed, run_id))["tool_calls"]
    assert c["status"] == "denied"
    assert "private file" in tool_results_sent_to_model()[-1]
    assert "write tests" not in str(FakeAdapter.requests[-1].messages)


async def test_allow_for_run_is_limited_to_the_folder(authed):
    cid = await setup(authed, **{"fs.read": "ask"})
    script(
        "read several",
        [call("read_file", path="notes/todo.md"), Done("tool_use")],
        [call("read_file", path="notes/todo.md", max_chars=500), Done("tool_use")],
        [call("read_file", path="journal/day.md"), Done("tool_use")],
        [TextDelta("done"), Done("end")],
    )
    run_id = await agent_turn(authed, cid, "read several")
    first = (await authed.get("/api/approvals")).json()[0]
    await authed.post(f"/api/approvals/{first['id']}", json={"decision": "approve", "scope": "run"})
    await execute_run(uuid.UUID(run_id))
    # Same folder: allowed by the grant. Different folder (notes/b): asks again.
    assert await run_status(authed, run_id) == "waiting_approval"
    calls = (await timeline(authed, run_id))["tool_calls"]
    assert [c["status"] for c in calls] == ["succeeded", "succeeded", "waiting_approval"]
    assert calls[1]["decision_reason"] == "Approved earlier in this run"


async def test_unknown_tool_and_invalid_arguments(authed):
    cid = await setup(authed)
    script(
        "break things",
        [call("delete_everything"), call("read_file"), Done("tool_use")],
        [TextDelta("sorry"), Done("end")],
    )
    run_id = await agent_turn(authed, cid, "break things")
    calls = (await timeline(authed, run_id))["tool_calls"]
    assert [c["status"] for c in calls] == ["failed", "failed"]
    results = tool_results_sent_to_model()
    assert "Unknown tool 'delete_everything'" in results[0]
    assert "Invalid arguments for read_file" in results[1]
    assert await run_status(authed, run_id) == "completed"


async def test_cancel_while_waiting_for_approval(authed):
    cid = await setup(authed, **{"fs.read": "ask"})
    script("read todo", [call("read_file", path="notes/todo.md"), Done("tool_use")])
    run_id = await agent_turn(authed, cid, "read todo")
    r = await authed.post(f"/api/runs/{run_id}/cancel")
    assert r.json()["status"] == "cancelled"
    [c] = (await timeline(authed, run_id))["tool_calls"]
    assert c["status"] == "cancelled" and c["approval"]["status"] == "expired"
    assert (await authed.get("/api/approvals")).json() == []
    await execute_run(uuid.UUID(run_id))  # a late worker does nothing
    assert await run_status(authed, run_id) == "cancelled"


async def test_step_limit_stops_the_loop(authed):
    cid = await setup(authed)
    await authed.put("/api/settings/permissions", json={"limits": {"max_steps": 2}})
    script("loop forever", [call("get_current_time"), Done("tool_use")])
    run_id = await agent_turn(authed, cid, "loop forever")
    assert await run_status(authed, run_id) == "completed"
    assert "Stopped after 2 steps" in (await reply(authed, cid))["text"]


async def test_policy_is_snapshotted_at_run_start(authed):
    cid = await setup(authed, **{"fs.read": "ask"})
    script(
        "read twice",
        [call("read_file", path="notes/todo.md"), Done("tool_use")],
        [call("read_file", path="notes/b/other.md"), Done("tool_use")],
        [TextDelta("ok"), Done("end")],
    )
    run_id = await agent_turn(authed, cid, "read twice")
    # Loosening settings mid-run must not affect the running agent.
    await authed.put("/api/settings/permissions", json={"levels": {"fs.read": "autonomous"}})
    approval = (await authed.get("/api/approvals")).json()[0]
    await authed.post(f"/api/approvals/{approval['id']}", json={"decision": "approve"})
    await execute_run(uuid.UUID(run_id))
    assert await run_status(authed, run_id) == "waiting_approval"


async def test_permission_settings_are_sensitive(authed):
    async with get_sessionmaker()() as db:
        await db.execute(
            update(AuthSession).values(reauth_at=datetime.now(UTC) - timedelta(hours=1))
        )
        await db.commit()
    r = await authed.put("/api/settings/permissions", json={"levels": {"fs.delete": "autonomous"}})
    assert r.status_code == 403 and r.json()["error"]["code"] == "reauth_required"


async def test_permission_summary(authed):
    s = (await authed.get("/api/permissions/summary")).json()
    by_cap = {i["capability"]: i for i in s["items"]}
    assert by_cap["fs.read"]["group"] == "partly" and by_cap["fs.read"]["available"]
    assert by_cap["agent.spawn"]["group"] == "never"
    assert by_cap["shell.exec"]["available"] and by_cap["shell.network"]["available"]
    # The optional browser container is not running here.
    assert not by_cap["browser.use"]["available"] and by_cap["agent.spawn"]["available"]
    preview = (
        await authed.post(
            "/api/permissions/preview",
            json={"levels": {"fs.write": "autonomous"}, "ceiling": {"fs.write": "ask"}},
        )
    ).json()
    assert {i["capability"]: i for i in preview["items"]}["fs.write"]["level"] == "ask"

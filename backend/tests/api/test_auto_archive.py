"""Auto-archive sweep, opt-out exceptions, auto-unarchive, and archived search/AI guarantees."""

import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import update

from app.core.db import get_sessionmaker
from app.features.auto_archive import service as auto_archive
from app.features.conversations.models import Conversation
from app.features.documents.models import Document
from app.features.tasks.models import Task
from app.tools.base import ToolContext
from app.tools.builtin.chats import ReadChat, SearchChats
from app.tools.builtin.docs import ReadDocument, SearchDocuments
from app.tools.builtin.tasks import ListTasks
from tests.conftest import requires_db

pytestmark = requires_db


async def _noop_emit(_e: str, _d: dict) -> None:
    return None


def _ctx() -> ToolContext:
    return ToolContext(run_id=uuid.uuid4(), emit=_noop_emit)


async def test_auto_archive_sweep_and_exceptions(authed):
    # Create an exempt project and a regular document/chat/task set.
    exempt_project = (await authed.post("/api/projects", json={"name": "Evergreen"})).json()
    await authed.put(
        "/api/settings/auto_archive",
        json={
            "enabled": True,
            "active_document_days": 30,
            "done_document_days": 7,
            "chat_days": 14,
            "done_task_days": 7,
            "exempt_folders": ["documents/nicole/"],
            "exempt_paths": ["documents/_workspace-guide.md"],
            "exempt_types": ["prompt"],
            "exempt_project_ids": [exempt_project["id"]],
        },
    )

    # Documents: stale active, stale done, exempt keep_active, exempt pinned, exempt folder,
    # exempt type (prompt), exempt project, and fresh active.
    stale_active = (
        await authed.post(
            "/api/documents",
            json={"title": "Old Project Spec", "content": "# Old Project Spec\n\nAlpha detail."},
        )
    ).json()
    stale_done = (
        await authed.post(
            "/api/documents",
            json={
                "title": "Finished Launch",
                "content": "# Finished Launch\n\nDone note.",
                "properties": {"status": "done"},
            },
        )
    ).json()
    keep_doc = (
        await authed.post(
            "/api/documents",
            json={
                "title": "Keep Me",
                "content": "# Keep Me\n\nImportant.",
                "properties": {"keep_active": True},
            },
        )
    ).json()
    pinned_doc = (
        await authed.post("/api/documents", json={"title": "Pinned Doc", "content": "# Pinned"})
    ).json()
    pin_res = await authed.put(
        f"/api/documents/{pinned_doc['id']}/pin", json={"project_id": None, "pinned": True}
    )
    assert pin_res.status_code == 200, pin_res.text
    folder_doc = (
        await authed.post(
            "/api/documents",
            json={"title": "Client Notes", "folder": "nicole", "content": "# Client Notes"},
        )
    ).json()
    prompt_doc = (
        await authed.post(
            "/api/documents",
            json={
                "title": "System Prompt",
                "content": "# System Prompt",
                "properties": {"type": "prompt"},
            },
        )
    ).json()
    proj_doc = (
        await authed.post(
            "/api/documents",
            json={
                "title": "Evergreen Doc",
                "content": "# Evergreen Doc",
                "folder": exempt_project["slug"],
            },
        )
    ).json()
    fresh_doc = (
        await authed.post("/api/documents", json={"title": "Fresh Doc", "content": "# Fresh Doc"})
    ).json()

    # Chats: stale normal, stale pinned, stale keep_active, stale exempt project.
    stale_chat = (await authed.post("/api/conversations", json={"title": "Old Chat"})).json()
    pinned_chat = (await authed.post("/api/conversations", json={"title": "Pinned Chat"})).json()
    await authed.patch(f"/api/conversations/{pinned_chat['id']}", json={"pinned": True})
    keep_chat = (await authed.post("/api/conversations", json={"title": "Keep Chat"})).json()
    await authed.patch(f"/api/conversations/{keep_chat['id']}", json={"keep_active": True})
    proj_chat = (
        await authed.post(
            "/api/conversations",
            json={"title": "Project Chat", "project_id": exempt_project["id"]},
        )
    ).json()

    # Tasks: stale done, stale done keep_active, stale done exempt project, fresh done, open task.
    stale_task = (await authed.post("/api/tasks", json={"title": "Old Done Task"})).json()
    await authed.patch(f"/api/tasks/{stale_task['id']}", json={"status": "done"})
    keep_task = (await authed.post("/api/tasks", json={"title": "Keep Done Task"})).json()
    await authed.patch(
        f"/api/tasks/{keep_task['id']}", json={"status": "done", "keep_active": True}
    )
    proj_task = (
        await authed.post(
            "/api/tasks",
            json={"title": "Project Done Task", "project_id": exempt_project["id"]},
        )
    ).json()
    await authed.patch(f"/api/tasks/{proj_task['id']}", json={"status": "done"})
    open_task = (await authed.post("/api/tasks", json={"title": "Active Open Task"})).json()

    # Age timestamps back 45 days for the stale items.
    old_ts = datetime.now(UTC) - timedelta(days=45)
    async with get_sessionmaker()() as db:
        old_doc_ids = [
            uuid.UUID(d["id"])
            for d in (stale_active, keep_doc, pinned_doc, folder_doc, prompt_doc, proj_doc)
        ]
        await db.execute(
            update(Document).where(Document.id.in_(old_doc_ids)).values(updated_at=old_ts)
        )
        await db.execute(
            update(Document)
            .where(Document.id == uuid.UUID(stale_done["id"]))
            .values(done_at=datetime.now(UTC) - timedelta(days=10), updated_at=old_ts)
        )
        old_chat_ids = [uuid.UUID(c["id"]) for c in (stale_chat, pinned_chat, keep_chat, proj_chat)]
        await db.execute(
            update(Conversation)
            .where(Conversation.id.in_(old_chat_ids))
            .values(last_message_at=old_ts, updated_at=old_ts)
        )
        old_task_ids = [uuid.UUID(t["id"]) for t in (stale_task, keep_task, proj_task)]
        await db.execute(update(Task).where(Task.id.in_(old_task_ids)).values(completed_at=old_ts))
        await db.commit()

    # Run sweep via API endpoint.
    res = await authed.post("/api/auto-archive/run")
    assert res.status_code == 200, res.text
    counts = res.json()
    assert counts["documents"] == 2
    assert counts["chats"] == 1
    assert counts["tasks"] == 1

    # Verify archived vs kept items.
    got_stale = (await authed.get(f"/api/documents/{stale_active['id']}")).json()
    assert got_stale["properties"]["status"] == "archived"
    assert got_stale["auto_archived_at"] is not None
    got_done = (await authed.get(f"/api/documents/{stale_done['id']}")).json()
    assert got_done["properties"]["status"] == "archived"
    assert got_done["auto_archived_at"] is not None

    for kept in (keep_doc, pinned_doc, folder_doc, prompt_doc, proj_doc, fresh_doc):
        doc_json = (await authed.get(f"/api/documents/{kept['id']}")).json()
        assert doc_json["properties"].get("status") != "archived", kept["title"]

    chats_default = (await authed.get("/api/conversations")).json()
    chat_ids = {c["id"] for c in chats_default}
    assert stale_chat["id"] not in chat_ids
    assert {pinned_chat["id"], keep_chat["id"], proj_chat["id"]}.issubset(chat_ids)
    archived_chats = (await authed.get("/api/conversations?archived=true")).json()
    assert any(c["id"] == stale_chat["id"] and c["auto_archived_at"] for c in archived_chats)

    tasks_default = (await authed.get("/api/tasks?status=all")).json()
    task_ids = {t["id"] for t in tasks_default}
    assert stale_task["id"] not in task_ids
    assert {keep_task["id"], proj_task["id"], open_task["id"]}.issubset(task_ids)
    tasks_all = (await authed.get("/api/tasks?status=all&include_archived=true")).json()
    archived_task_row = next(t for t in tasks_all if t["id"] == stale_task["id"])
    assert archived_task_row["archived"] is True and archived_task_row["auto_archived_at"]

    # Search splits active vs archived_groups.
    s_doc = (await authed.get("/api/search", params={"q": "Old Project Spec"})).json()
    assert all(g["kind"] != "document" for g in s_doc["groups"])
    assert any(
        g["kind"] == "document"
        and any(h["id"] == stale_active["id"] and h["archived"] for h in g["hits"])
        for g in s_doc["archived_groups"]
    )
    s_task = (await authed.get("/api/search", params={"q": "Old Done Task"})).json()
    assert all(g["kind"] != "task" for g in s_task["groups"])
    assert any(
        g["kind"] == "task"
        and any(h["id"] == stale_task["id"] and h["archived"] for h in g["hits"])
        for g in s_task["archived_groups"]
    )

    # AI tool guarantees:
    ctx = _ctx()
    # search_documents excludes archived by default, finds with include_archived=True.
    r_default = await SearchDocuments().run(SearchDocuments.Input(query="Old Project Spec"), ctx)
    assert "Old Project Spec" not in r_default.content
    r_inc = await SearchDocuments().run(
        SearchDocuments.Input(query="Old Project Spec", include_archived=True), ctx
    )
    assert "Old Project Spec" in r_inc.content
    # read_document reads archived doc intact.
    r_read = await ReadDocument().run(ReadDocument.Input(path=stale_active["path"]), ctx)
    assert not r_read.is_error and "Alpha detail." in r_read.content
    # search_chats / read_chat still work on archived chats.
    r_chat = await ReadChat().run(ReadChat.Input(chat_id=stale_chat["id"]), ctx)
    assert not r_chat.is_error
    r_chats = await SearchChats().run(SearchChats.Input(query="Old Chat"), ctx)
    assert not r_chats.is_error
    # list_tasks excludes archived by default and includes when requested.
    r_tasks_def = await ListTasks().run(ListTasks.Input(status="done"), ctx)
    assert "Old Done Task" not in r_tasks_def.content
    r_tasks_all = await ListTasks().run(ListTasks.Input(status="done", include_archived=True), ctx)
    assert "Old Done Task" in r_tasks_all.content

    # Auto-unarchive on edit / reopen:
    edited = (
        await authed.put(
            f"/api/documents/{stale_active['id']}",
            json={"content": got_stale["content"] + "\nBack to work.\n"},
        )
    ).json()
    assert edited["properties"]["status"] == "active"
    assert edited["auto_archived_at"] is None

    reopened = (
        await authed.patch(f"/api/tasks/{stale_task['id']}", json={"status": "todo"})
    ).json()
    assert reopened["archived"] is False and reopened["auto_archived_at"] is None

    unarchived_chat = (
        await authed.patch(f"/api/conversations/{stale_chat['id']}", json={"archived": False})
    ).json()
    assert unarchived_chat["archived"] is False and unarchived_chat["auto_archived_at"] is None


async def test_auto_archive_respects_disabled_flag_and_zero_windows(authed):
    await authed.put(
        "/api/settings/auto_archive",
        json={
            "enabled": False,
            "active_document_days": 1,
            "done_document_days": 1,
            "chat_days": 1,
            "done_task_days": 1,
        },
    )
    doc = (await authed.post("/api/documents", json={"title": "Stay", "content": "# Stay"})).json()
    async with get_sessionmaker()() as db:
        await db.execute(
            update(Document)
            .where(Document.id == uuid.UUID(doc["id"]))
            .values(updated_at=datetime.now(UTC) - timedelta(days=90))
        )
        await db.commit()
    async with get_sessionmaker()() as db:
        counts = await auto_archive.run_sweep(db)
        await db.commit()
    assert counts.total == 0

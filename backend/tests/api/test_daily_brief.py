"""Daily Brief API, read-only MCP enforcement, concise runner, rolling 7 history, and scheduling."""

import uuid
from datetime import UTC, date, datetime, timedelta

from sqlalchemy import func, select

from app.core.db import get_sessionmaker
from app.features.daily_brief import firings, runner, service
from app.features.daily_brief.models import DailyBrief
from app.features.documents.models import Document
from app.features.mcp.models import McpServer, McpTool
from app.features.notifications.models import Notification
from app.features.tasks.models import Task
from app.mcp import client as mcp_client
from tests.conftest import requires_db

pytestmark = requires_db


async def _setup_model(authed, model: str = "echo") -> str:
    pid = (await authed.post("/api/providers", json={"name": "F", "type": "fake"})).json()["id"]
    mid = (
        await authed.post(
            "/api/models",
            json={"provider_id": pid, "model_key": model, "capabilities": {"tools": True}},
        )
    ).json()["id"]
    await authed.put("/api/settings/models", json={"chat": mid, "background": mid})
    return mid


async def _seed_mcp_tools() -> tuple[str, str]:
    """Create an enabled MCP server with one read-only tool and one mutating tool."""
    async with get_sessionmaker()() as db:
        srv = McpServer(
            name="ArtemK",
            slug="artemk",
            transport="http",
            url="https://example.invalid/mcp",
            enabled=True,
            status="ok",
        )
        db.add(srv)
        await db.flush()
        ro = McpTool(
            server_id=srv.id,
            name="list_bookings",
            description="List upcoming bookings.",
            input_schema={"type": "object", "properties": {}},
            annotations={"readOnlyHint": True},
            schema_hash="h1",
            enabled=True,
        )
        rw = McpTool(
            server_id=srv.id,
            name="delete_booking",
            description="Delete a booking.",
            input_schema={"type": "object", "properties": {}},
            annotations={"destructiveHint": True},
            schema_hash="h2",
            enabled=True,
        )
        db.add_all([ro, rw])
        await db.commit()
    return "mcp.artemk.list_bookings", "mcp.artemk.delete_booking"


async def test_daily_brief_rejects_mutating_mcp_tools_and_allows_read_only(authed):
    ro_cap, rw_cap = await _seed_mcp_tools()

    listed = (await authed.get("/api/daily-brief/mcp-tools")).json()
    by_cap = {t["capability"]: t for t in listed}
    assert by_cap[ro_cap]["read_only"] is True
    assert by_cap[rw_cap]["read_only"] is False

    # Mutating tool must be refused with 400 tool_not_read_only.
    bad = await authed.put(
        "/api/settings/daily_brief",
        json={"enabled": True, "mcp_tools": [rw_cap]},
    )
    assert bad.status_code == 400
    assert bad.json()["error"]["code"] == "tool_not_read_only"

    # Unknown tool must also be refused.
    unknown = await authed.put(
        "/api/settings/daily_brief",
        json={"enabled": True, "mcp_tools": ["mcp.ghost.read"]},
    )
    assert unknown.status_code == 400

    # Read-only tool is accepted.
    good = await authed.put(
        "/api/settings/daily_brief",
        json={"enabled": True, "mcp_tools": [ro_cap], "extra_checks": "Check new bookings"},
    )
    assert good.status_code == 200, good.text
    assert good.json()["mcp_tools"] == [ro_cap]


async def test_daily_brief_refresh_runs_read_only_and_creates_no_tasks_or_docs(authed, monkeypatch):
    mid = await _setup_model(authed)
    ro_cap, _ = await _seed_mcp_tools()

    async def fake_call_tool(_target, tool_name, _args, _timeout):
        assert tool_name == "list_bookings"
        return mcp_client.CallResult(text="2 new bookings for Friday.", is_error=False)

    monkeypatch.setattr(mcp_client, "call_tool", fake_call_tool)

    await authed.put(
        "/api/settings/daily_brief",
        json={
            "enabled": True,
            "schedule": "daily",
            "time": "08:00",
            "model_id": mid,
            "mcp_tools": [ro_cap],
            "extra_checks": "Check artemk bookings",
            "notify": True,
            "skip_notify_if_quiet": True,
        },
    )
    # Seed an open task and a today event.
    await authed.post("/api/tasks", json={"title": "Send invoice to client", "priority": 2})
    today = date.today().isoformat()
    await authed.post(
        "/api/calendar/events",
        json={
            "title": "Design review",
            "start_at": f"{today}T10:00:00Z",
            "end_at": f"{today}T11:00:00Z",
        },
    )

    async with get_sessionmaker()() as db:
        tasks_before = await db.scalar(select(func.count()).select_from(Task))
        docs_before = await db.scalar(select(func.count()).select_from(Document))

    r = await authed.post("/api/daily-brief/refresh")
    assert r.status_code == 202, r.text
    brief_id = uuid.UUID(r.json()["id"])

    await runner.execute(brief_id, send_notification=True)

    state = (await authed.get("/api/daily-brief")).json()
    assert state["running"] is False
    latest = state["latest"]
    assert latest is not None and latest["status"] == "completed"
    assert "Send invoice to client" in latest["content"]
    assert "Design review" in latest["content"]
    assert "2 new bookings for Friday." in latest["content"]
    assert any(c["tool"] == ro_cap and c["ok"] for c in latest["tool_calls"])

    # Daily Brief must NEVER create tasks or documents.
    async with get_sessionmaker()() as db:
        tasks_after = await db.scalar(select(func.count()).select_from(Task))
        docs_after = await db.scalar(select(func.count()).select_from(Document))
        notifs = list(
            await db.scalars(select(Notification).where(Notification.title == "Daily Brief"))
        )
    assert tasks_after == tasks_before
    assert docs_after == docs_before
    # Quiet brief with skip_notify_if_quiet=True should not notify.
    assert len(notifs) == 0


async def test_daily_brief_notifies_when_urgent_and_prunes_history_to_7(authed):
    mid = await _setup_model(authed)
    await authed.put(
        "/api/settings/daily_brief",
        json={
            "enabled": True,
            "model_id": mid,
            "notify": True,
            "skip_notify_if_quiet": True,
        },
    )
    # Overdue high-priority task triggers urgent brief.
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    await authed.post(
        "/api/tasks",
        json={"title": "Urgent tax filing", "priority": 3, "due_date": yesterday},
    )

    # Seed 8 historical runs and run one more to confirm rolling cap of 7.
    async with get_sessionmaker()() as db:
        for i in range(8):
            db.add(
                DailyBrief(
                    status="completed",
                    content=f"Old brief {i}",
                    created_at=datetime.now(UTC) - timedelta(days=i + 1),
                    finished_at=datetime.now(UTC) - timedelta(days=i + 1),
                )
            )
        await db.commit()

    r = await authed.post("/api/daily-brief/refresh")
    await runner.execute(uuid.UUID(r.json()["id"]), send_notification=True)

    state = (await authed.get("/api/daily-brief")).json()
    assert len(state["history"]) == service.HISTORY_LIMIT
    assert state["latest"]["urgent"] is True

    async with get_sessionmaker()() as db:
        notifs = list(
            await db.scalars(select(Notification).where(Notification.title == "Daily Brief"))
        )
    assert len(notifs) == 1


async def test_daily_brief_scheduler_weekdays_and_once_per_day(authed):
    await _setup_model(authed)
    await authed.put(
        "/api/settings/daily_brief",
        json={"enabled": True, "schedule": "weekdays", "time": "08:00"},
    )
    # Saturday 08:15 UTC: should not fire on weekdays schedule.
    sat = datetime(2026, 12, 5, 8, 15, tzinfo=UTC)
    assert await firings.fire_due(sat) is False
    # Monday 08:15 UTC: fires once, second check same day returns False.
    mon = datetime(2026, 12, 7, 8, 15, tzinfo=UTC)
    assert await firings.fire_due(mon) is True
    assert await firings.fire_due(mon + timedelta(minutes=5)) is False

"""Daily Brief state, MCP read-only allowlist validation, and refresh queueing."""

from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.events import bus
from app.features.daily_brief.models import DailyBrief
from app.features.daily_brief.schemas import (
    DailyBriefMcpToolOut,
    DailyBriefOut,
    DailyBriefStateOut,
    DailyBriefToolCallOut,
)
from app.features.mcp import service as mcp_service
from app.features.settings import service as settings_service
from app.features.settings.sections import DailyBriefSettings
from app.jobs import queue

HISTORY_LIMIT = 7
RUNNING_STALE_AFTER = timedelta(minutes=5)

# Fixed read-only built-in tools Daily Brief is allowed to call (never mutating).
FIXED_BUILTIN_TOOLS: tuple[str, ...] = (
    "list_tasks",
    "list_events",
    "get_current_time",
    "list_documents",
    "search_documents",
)


async def notify_changed() -> None:
    await bus.publish_global("daily_brief.changed", {})


async def get_settings(db: AsyncSession) -> DailyBriefSettings:
    return await settings_service.get_section(db, DailyBriefSettings, "daily_brief")


def brief_out(row: DailyBrief) -> DailyBriefOut:
    calls = [
        DailyBriefToolCallOut(tool=str(item.get("tool", "")), ok=bool(item.get("ok", True)))
        for item in (row.tool_calls or [])
        if isinstance(item, dict)
    ]
    status = row.status if row.status in ("running", "completed", "failed") else "failed"
    return DailyBriefOut(
        id=row.id,
        status=status,  # type: ignore[arg-type]
        content=row.content,
        urgent=row.urgent,
        model_label=row.model_label,
        error=row.error,
        tool_calls=calls,
        created_at=row.created_at,
        finished_at=row.finished_at,
    )


def next_run_at(
    settings: DailyBriefSettings, tz: str, now: datetime | None = None
) -> datetime | None:
    """Next scheduled UTC run time, or None when disabled or manual-only."""
    if not settings.enabled or settings.schedule == "manual":
        return None
    now = now or datetime.now(UTC)
    zone = ZoneInfo(tz)
    local_now = now.astimezone(zone)
    run_time = time.fromisoformat(settings.time)
    day = local_now.date()
    for _ in range(8):
        candidate = datetime.combine(day, run_time, zone)
        is_weekday = day.weekday() < 5
        if candidate > local_now and (settings.schedule == "daily" or is_weekday):
            return candidate.astimezone(UTC)
        day += timedelta(days=1)
    return None


async def list_mcp_tools(db: AsyncSession) -> list[DailyBriefMcpToolOut]:
    """Every enabled MCP tool on enabled servers, annotated with whether it is read-only."""
    settings = await get_settings(db)
    selected = set(settings.mcp_tools)
    usable = await mcp_service.usable_tools(db)
    out: list[DailyBriefMcpToolOut] = []
    for server, tool in usable:
        cap = mcp_service.capability(server, tool)
        read_only = mcp_service.risk_of(tool) == "safe"
        out.append(
            DailyBriefMcpToolOut(
                capability=cap,
                server_id=server.id,
                server_name=server.name,
                server_slug=server.slug,
                tool_name=tool.name,
                description=tool.description,
                read_only=read_only,
                enabled=read_only and cap in selected,
            )
        )
    return out


async def validate_mcp_tools(db: AsyncSession, capabilities: list[str]) -> list[str]:
    """Ensure every MCP tool toggled for Daily Brief exists, is enabled, and is read-only."""
    cleaned = list(dict.fromkeys(c.strip() for c in capabilities if c.strip()))
    if not cleaned:
        return []
    usable = await mcp_service.usable_tools(db)
    by_cap = {mcp_service.capability(server, tool): (server, tool) for server, tool in usable}
    for cap in cleaned:
        found = by_cap.get(cap)
        if found is None:
            raise AppError(
                f"MCP tool '{cap}' is not enabled or does not exist.",
                code="tool_not_read_only",
            )
        _, tool = found
        if mcp_service.risk_of(tool) != "safe":
            raise AppError(
                f"Daily Brief can only use read-only MCP tools; '{cap}' is not read-only.",
                code="tool_not_read_only",
            )
    return cleaned


async def get_state(db: AsyncSession) -> DailyBriefStateOut:
    settings = await get_settings(db)
    tz = await settings_service.user_timezone(db)
    now = datetime.now(UTC)
    rows = list(
        await db.scalars(
            select(DailyBrief)
            .order_by(DailyBrief.created_at.desc(), DailyBrief.id.desc())
            .limit(HISTORY_LIMIT)
        )
    )
    running = any(r.status == "running" and r.created_at >= now - RUNNING_STALE_AFTER for r in rows)
    latest_row = next((r for r in rows if r.status != "running"), rows[0] if rows else None)
    return DailyBriefStateOut(
        enabled=settings.enabled,
        running=running,
        latest=brief_out(latest_row) if latest_row is not None else None,
        history=[brief_out(r) for r in rows],
        next_run_at=next_run_at(settings, tz, now),
    )


async def trigger_refresh(db: AsyncSession, *, notify_on_done: bool = False) -> DailyBrief:
    """Queue a fresh Daily Brief run, deduplicating concurrent runs. Commits."""
    now = datetime.now(UTC)
    active = await db.scalar(
        select(DailyBrief)
        .where(
            DailyBrief.status == "running",
            DailyBrief.created_at >= now - RUNNING_STALE_AFTER,
        )
        .order_by(DailyBrief.created_at.desc())
        .limit(1)
    )
    if active is not None:
        return active
    brief = DailyBrief(status="running")
    db.add(brief)
    await db.flush()
    await queue.enqueue(
        db,
        "daily_brief.run",
        {"brief_id": str(brief.id), "notify": notify_on_done},
        lane="background",
        max_attempts=2,
    )
    await db.commit()
    await notify_changed()
    return brief


async def prune_history(db: AsyncSession, keep: int = HISTORY_LIMIT) -> int:
    """Keep the most recent `keep` Daily Brief runs and drop older rows."""
    keep_ids = list(
        await db.scalars(
            select(DailyBrief.id)
            .order_by(DailyBrief.created_at.desc(), DailyBrief.id.desc())
            .limit(keep)
        )
    )
    if not keep_ids:
        return 0
    removed = list(
        await db.scalars(
            delete(DailyBrief).where(DailyBrief.id.not_in(keep_ids)).returning(DailyBrief.id)
        )
    )
    return len(removed)

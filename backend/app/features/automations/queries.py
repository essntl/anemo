"""Reading automations and their runs (features/automations/service.py): one automation,
its busy or pending runs, what the page shows, the run log and usage."""

import re
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import and_, func, literal, or_, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import NotFound
from app.events import bus
from app.features.automations.models import Automation, ScriptVersion
from app.features.automations.schedule import (
    describe,
    stored,
)
from app.features.automations.schemas import (
    AutomationOut,
    AutomationRunOut,
    AutomationUsageOut,
    ChangeCheck,
    PendingApproval,
    RunChange,
    RunEvent,
    RunUsage,
    SubagentUsage,
)
from app.features.runs import service as runs
from app.features.runs.models import ACTIVE_STATUSES, Approval, Run, ToolCall
from app.features.usage.models import UsageRecord

# created_by of the automations a part of the app keeps for its own runs ("dp.plan").
BUILTIN_PREFIX = "dp."
GRACE = timedelta(hours=1)  # a run that is later than this (e.g. after downtime) is skipped
RETRY_DELAY = timedelta(minutes=2)  # doubled for every further retry
# Statuses of a run that is doing something (or is about to): another run of the same
# automation waits. A run waiting for approval holds nothing up.
# A paused run waits for the user like one waiting for approval, so it holds nothing up
# either (when it is resumed, it waits its turn: may_start). A run waiting for its
# sub-agents is busy unless all that is left is waiting for the user (is_busy).
BUSY_STATUSES = ("queued", "running", "waiting_subagent")
WORKING = ("queued", "running")
DEFER = timedelta(seconds=20)  # how long a run that has to wait for its sibling waits
MAX_CHANGES = 200  # changes recorded per run
FAILURES_BEFORE_ALERT = 3  # agent_decides: one notification after this many in a row
MAX_ERROR_DETAIL = 200  # characters of what a failed check's tool returned, kept on the page
OUTCOME_CHARS = 300
NOTHING_TO_DO_KEPT = timedelta(days=7)  # a run that did nothing stays in the log this long
OUTCOME = re.compile(r"^[\s*_>#-]*outcome[*_]*\s*:[*_]*\s*(.+?)[\s*_]*$", re.IGNORECASE)


def utc_now() -> datetime:
    return datetime.now(UTC)


async def notify_changed() -> None:
    await bus.publish_global("automations.changed", {})


async def get(db: AsyncSession, automation_id: uuid.UUID) -> Automation:
    automation = await db.get(Automation, automation_id)
    if automation is None:
        raise NotFound("Automation not found")
    return automation


async def active_run(db: AsyncSession, automation_id: uuid.UUID) -> Run | None:
    run: Run | None = await db.scalar(
        select(Run)
        .where(Run.automation_id == automation_id, Run.status.in_(ACTIVE_STATUSES))
        .order_by(Run.created_at.desc())
        .limit(1)
    )
    return run


async def is_busy(db: AsyncSession, run: Run) -> bool:
    """Whether this run (a top-level one) is working, itself or through its sub-agents.
    Waiting for the user, also through a sub-agent, is not working."""
    if run.status in WORKING:
        return True
    if run.status != "waiting_subagent":
        return False
    below = set(
        await db.scalars(
            select(Run.status).where(Run.root_run_id == run.id, Run.status.in_(ACTIVE_STATUSES))
        )
    )
    if below & set(WORKING):
        return True
    # None of them waits for the user: they are done and it is about to go on.
    return not below & {"waiting_approval", "paused"}


async def busy_run(db: AsyncSession, automation_id: uuid.UUID) -> Run | None:
    """The automation's run that is working now, if any (not one waiting for the user)."""
    candidates = await db.scalars(
        select(Run)
        .where(Run.automation_id == automation_id, Run.status.in_(BUSY_STATUSES))
        .order_by(Run.created_at.desc())
    )
    for run in list(candidates):
        if await is_busy(db, run):
            return run
    return None


def runs_of(automation_id: uuid.UUID) -> Any:
    """A condition on Run: the automation's runs and their sub-agents."""
    top = select(Run.id).where(Run.automation_id == automation_id)
    return or_(Run.automation_id == automation_id, Run.root_run_id.in_(top))


async def pending_approvals(db: AsyncSession, automation_id: uuid.UUID) -> list[PendingApproval]:
    """Approvals its runs (and their sub-agents) are waiting for, oldest first."""
    rows = await db.execute(
        select(Approval, Run.conversation_id)
        .join(Run, Run.id == Approval.run_id)
        .where(Approval.status == "pending", runs_of(automation_id))
        .order_by(Approval.created_at)
    )
    return [
        PendingApproval(
            approval_id=a.id,
            run_id=a.run_id,
            conversation_id=conversation_id,
            summary=a.summary,
            created_at=a.created_at,
        )
        for a, conversation_id in rows.all()
    ]


async def pending_duplicate(
    db: AsyncSession, automation_id: uuid.UUID, root_run_id: uuid.UUID, tool_name: str, args: Any
) -> Approval | None:
    """An approval an earlier run of the automation is already waiting for, for the same
    call (same tool, same arguments). `root_run_id`: the asking run (or the run its
    sub-agent works for), whose own requests don't count."""
    approval: Approval | None = await db.scalar(
        select(Approval)
        .join(Run, Run.id == Approval.run_id)
        .join(ToolCall, ToolCall.id == Approval.tool_call_id)
        .where(
            Approval.status == "pending",
            Approval.kind == "action",
            Run.id != root_run_id,
            Run.root_run_id.is_distinct_from(root_run_id),
            runs_of(automation_id),
            ToolCall.tool_name == tool_name,
            ToolCall.args == literal(args, JSONB),
        )
        .limit(1)
    )
    return approval


_LIVE_STATUS = {
    "queued": "running",
    "running": "running",
    "waiting_approval": "waiting",
    "waiting_subagent": "running",
    "paused": "paused",
}


async def automation_out(db: AsyncSession, a: Automation) -> AutomationOut:
    schedule = stored(a.schedule)
    # Only a run that is working shows as the live status; one that waits for approval
    # is listed under pending_approvals, and later runs report how they went.
    run = await busy_run(db, a.id)
    approved, pending = False, False
    if a.kind == "script":
        newest = await db.scalar(
            select(ScriptVersion.hash)
            .where(ScriptVersion.automation_id == a.id)
            .order_by(ScriptVersion.number.desc())
            .limit(1)
        )
        approved = a.script_hash is not None
        pending = newest is not None and newest != a.script_hash
    return AutomationOut(
        id=a.id,
        kind=a.kind,  # type: ignore[arg-type]
        name=a.name,
        prompt=a.prompt,
        schedule=schedule,
        schedule_text=describe(schedule),
        enabled=a.enabled,
        profile_id=a.profile_id,
        model_id=a.model_id,
        project_id=a.project_id,
        created_by=a.created_by,
        on_ask=a.on_ask,  # type: ignore[arg-type]
        notify=a.notify,  # type: ignore[arg-type]
        destination_ids=[uuid.UUID(d) for d in a.destination_ids]
        if a.destination_ids is not None
        else None,
        document_path=a.document_path,
        max_retries=a.max_retries,
        state_note=a.state_note,
        tool_allowlist=a.tool_allowlist,
        max_tool_calls=a.max_tool_calls,
        max_runtime_s=a.max_runtime_s,
        max_tokens=a.max_tokens,
        max_cost_usd=a.max_cost_usd,
        chat_retention_days=a.chat_retention_days,
        contact_tools_allowed=list(a.contact_tools_allowed or []),
        change_check=[ChangeCheck.model_validate(c) for c in a.change_check]
        if a.change_check is not None
        else None,
        run_anyway_hours=a.run_anyway_hours,
        failure_streak=a.failure_streak,
        last_error=a.last_error,
        pending_approvals=await pending_approvals(db, a.id),
        next_run_at=a.next_run_at if a.enabled else None,
        last_run_at=a.last_run_at,
        last_status=_LIVE_STATUS[run.status] if run else a.last_status,
        last_run_id=a.last_run_id,
        active_run_id=run.id if run else None,
        script_approved=approved,
        script_pending=pending,
        created_at=a.created_at,
    )


async def run_log(
    db: AsyncSession,
    automation: Automation,
    *,
    before: datetime | None = None,
    limit: int = 50,
    run_id: uuid.UUID | None = None,
) -> list[AutomationRunOut]:
    """The automation's runs, newest first (`run_id`: only that one, if it is one of
    them; a link may point to a run older than the first page)."""
    stmt = (
        select(Run)
        .where(Run.automation_id == automation.id)
        .order_by(Run.created_at.desc())
        .limit(limit)
    )
    if before is not None:
        stmt = stmt.where(Run.created_at < before)
    if run_id is not None:
        stmt = stmt.where(Run.id == run_id)
    found = list(await db.scalars(stmt))
    counts = await runs.tool_call_counts(db, (r.id for r in found))
    subs = await subagents_of(db, [r.id for r in found])
    return [run_log_entry(r, counts.get(r.id, 0), subs.get(r.id, [])) for r in found]


TASK_CHARS = 200  # of a sub-agent's task, in the run log


def run_usage(run: Run) -> RunUsage:
    """What a run used, its sub-agents included (they are charged to it when they end,
    runtime/subagents.charge_parent)."""
    t = run.totals or {}

    def both(key: str) -> int:
        return int(t.get(key) or 0) + int(t.get(f"child_{key}") or 0)

    cost = t.get("cost_usd")
    equivalent = float(t.get("api_equivalent_cost_usd") or 0) + float(
        t.get("child_api_equivalent_cost_usd") or 0
    )
    return RunUsage(
        input_tokens=both("input_tokens"),
        output_tokens=both("output_tokens"),
        cached_tokens=both("cache_read_tokens"),
        cache_write_tokens=both("cache_creation_tokens"),
        cost_usd=round(float(cost), 6) if cost is not None else None,
        cost_unknown=bool(t.get("cost_unknown")),
        api_equivalent_cost_usd=round(equivalent, 6) if equivalent else None,
    )


async def subagents_of(
    db: AsyncSession, run_ids: list[uuid.UUID]
) -> dict[uuid.UUID, list[SubagentUsage]]:
    """The sub-agents (at any depth) of these runs, oldest first, by top-level run."""
    if not run_ids:
        return {}
    rows = await db.scalars(
        select(Run).where(Run.root_run_id.in_(run_ids)).order_by(Run.created_at)
    )
    out: dict[uuid.UUID, list[SubagentUsage]] = {}
    for child in rows:
        assert child.root_run_id is not None
        out.setdefault(child.root_run_id, []).append(
            SubagentUsage(
                run_id=child.id,
                parent_run_id=child.parent_run_id,
                depth=child.depth,
                task=clip(child.request, TASK_CHARS),
                status=child.status,
                usage=run_usage(child),
            )
        )
    return out


async def usage_totals(
    db: AsyncSession, days: int, automation_id: uuid.UUID | None = None
) -> list[AutomationUsageOut]:
    """What each automation's runs used over the last `days` days, from the usage records:
    they stay when a run and its chat are deleted (retention). A record names its
    automation (sub-agents' too); older ones only through their run. Runs are counted by
    their chats (a run's sub-agents share it)."""
    since = utc_now() - timedelta(days=days)
    owner = func.coalesce(UsageRecord.automation_id, Run.automation_id)
    stmt = (
        select(
            owner,
            func.count(func.distinct(UsageRecord.conversation_id)),
            func.coalesce(func.sum(UsageRecord.input_tokens), 0),
            func.coalesce(func.sum(UsageRecord.output_tokens), 0),
            func.coalesce(func.sum(UsageRecord.cached_tokens), 0),
            func.coalesce(func.sum(UsageRecord.cache_creation_tokens), 0),
            func.sum(UsageRecord.cost_usd),
            func.bool_or(UsageRecord.cost_usd.is_(None)),
        )
        .select_from(UsageRecord)
        .outerjoin(Run, Run.id == UsageRecord.run_id)
        .where(UsageRecord.ts >= since, owner.is_not(None))
        .group_by(owner)
    )
    if automation_id is not None:
        stmt = stmt.where(owner == automation_id)
    return [
        AutomationUsageOut(
            automation_id=owner_id,
            days=days,
            runs=n,
            usage=RunUsage(
                input_tokens=int(inp),
                output_tokens=int(out),
                cached_tokens=int(cached),
                cache_write_tokens=int(written),
                cost_usd=round(float(cost), 6) if cost is not None else None,
                cost_unknown=bool(unknown),
            ),
        )
        for owner_id, n, inp, out, cached, written, cost, unknown in (await db.execute(stmt)).all()
    ]


def kept(automation: Automation, now: datetime) -> Any:
    """The runs of `automation` whose chats are still kept: the same rule the pruner
    deletes by (removal.prune_run_chats), so a run that is due to go but not deleted yet
    is not shown either. A SQL condition on Run."""
    conditions = [~and_(Run.nothing_to_do, Run.ended_at < now - NOTHING_TO_DO_KEPT)]
    if automation.chat_retention_days:
        days = timedelta(days=automation.chat_retention_days)
        conditions.append(or_(Run.ended_at.is_(None), Run.ended_at >= now - days))
    return and_(*conditions)


async def recent_runs(
    db: AsyncSession, automation: Automation, limit: int
) -> tuple[list[Run], int]:
    """The automation's latest top-level runs that are still kept, newest first, and how
    many of them there are in all."""
    where = (
        Run.automation_id == automation.id,
        Run.parent_run_id.is_(None),
        kept(automation, utc_now()),
    )
    found = list(
        await db.scalars(select(Run).where(*where).order_by(Run.created_at.desc()).limit(limit))
    )
    total = await db.scalar(select(func.count()).select_from(Run).where(*where))
    return found, int(total or 0)


def run_log_entry(
    run: Run, tool_calls: int = 0, subagents: list[SubagentUsage] | None = None
) -> AutomationRunOut:
    """One line of the automation's run log, with how long the run took (`tool_calls`:
    how many calls it made) and what it used (`subagents`: its sub-agents)."""
    return AutomationRunOut(
        run_id=run.id,
        status=run.status,
        trigger=(run.options.get("automation") or {}).get("trigger"),
        created_at=run.created_at,
        ended_at=run.ended_at,
        outcome_line=run.outcome_line,
        nothing_to_do=run.nothing_to_do,
        changes=[RunChange.model_validate(c) for c in run.changes or []],
        conversation_id=run.conversation_id,
        error=(run.error or {}).get("message"),
        timing=runs.run_timing(run, tool_calls),
        event=_event_of(run),
        usage=run_usage(run),
        subagents=subagents or [],
    )


def _event_of(run: Run) -> RunEvent | None:
    """The event that started the run, for its line in the run log."""
    event = run.options.get("event")
    if not isinstance(event, dict) or not event.get("type"):
        return None
    return RunEvent(
        type=str(event["type"]),
        summary=str(event.get("summary") or event["type"]),
        at=datetime.fromisoformat(event["at"]) if event.get("at") else run.created_at,
        coalesced=int(event.get("coalesced") or 1),
    )


def render_path(template: str, now: datetime, tz: str) -> str:
    local = now.astimezone(ZoneInfo(tz))
    return template.replace("{date}", f"{local:%Y-%m-%d}").replace("{time}", f"{local:%H%M}")


def clip(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1] + "…"

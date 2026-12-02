"""Automations: agent runs that start by themselves on a schedule.

  fire_due()         called by the worker every half minute: starts what is due (or
                     its change check, change_check.py)
  start_run()        one firing = a new conversation with the prompt + an agent run
  may_start()        the worker asks before it drives a run: never two of one automation
  on_run_finished()  delivers the result (notification, document), records the outcome
                     and retries failures
  on_needs_approval() tells the user an unattended run is waiting for them

A due automation is claimed with a row lock and its next run time is moved on in
the same transaction, so it fires once even with several workers.

Runs of one automation never overlap: a firing is skipped while a run is busy, and a
run that comes back from an approval waits for one that is busy (may_start). A run
that waits for approval does not hold up the next firings; they are told what is
pending (context.py) and don't ask for the same again (pending_duplicate).
"""

import logging
import uuid
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.core.errors import AppError, Conflict, NotFound
from app.features.automations.models import Automation, ScriptVersion
from app.features.automations.queries import (
    BUILTIN_PREFIX,
    BUSY_STATUSES,
    DEFER,
    GRACE,
    busy_run,
    is_busy,
    notify_changed,
    render_path,
    utc_now,
)

# Others import these from here (`X as X` marks a re-export).
from app.features.automations.queries import FAILURES_BEFORE_ALERT as FAILURES_BEFORE_ALERT
from app.features.automations.queries import MAX_CHANGES as MAX_CHANGES
from app.features.automations.queries import MAX_ERROR_DETAIL as MAX_ERROR_DETAIL
from app.features.automations.queries import NOTHING_TO_DO_KEPT as NOTHING_TO_DO_KEPT
from app.features.automations.queries import OUTCOME_CHARS as OUTCOME_CHARS
from app.features.automations.queries import RETRY_DELAY as RETRY_DELAY
from app.features.automations.queries import TASK_CHARS as TASK_CHARS
from app.features.automations.queries import WORKING as WORKING
from app.features.automations.queries import active_run as active_run
from app.features.automations.queries import automation_out as automation_out
from app.features.automations.queries import get as get
from app.features.automations.queries import kept as kept
from app.features.automations.queries import pending_approvals as pending_approvals
from app.features.automations.queries import pending_duplicate as pending_duplicate
from app.features.automations.queries import recent_runs as recent_runs
from app.features.automations.queries import run_log as run_log
from app.features.automations.queries import run_log_entry as run_log_entry
from app.features.automations.queries import run_usage as run_usage
from app.features.automations.queries import runs_of as runs_of
from app.features.automations.queries import subagents_of as subagents_of
from app.features.automations.queries import usage_totals as usage_totals
from app.features.automations.results import count_failure as count_failure
from app.features.automations.results import on_needs_approval as on_needs_approval
from app.features.automations.results import on_run_finished as on_run_finished
from app.features.automations.results import outcome_of as outcome_of
from app.features.automations.results import record_change as record_change
from app.features.automations.schedule import (
    TOO_OFTEN,
    Schedule,
    next_run,
    stored,
)
from app.features.automations.schemas import (
    AutomationIn,
    AutomationPatch,
    ChangeCheck,
)
from app.features.conversations.models import ChatMessage, Conversation
from app.features.documents import service as documents
from app.features.notifications.models import NotificationDestination
from app.features.plugins import gate
from app.features.profiles.models import AgentProfile
from app.features.providers.models import Model
from app.features.runs.models import Run
from app.features.settings import service as settings_service
from app.features.settings.sections import AutomationSettings
from app.features.tasks.models import Project
from app.jobs import queue
from app.jobs.models import Job

log = logging.getLogger(__name__)
# -- create and change --------------------------------------------------------------------


async def _check_references(
    db: AsyncSession,
    profile_id: uuid.UUID | None,
    model_id: uuid.UUID | None,
    destination_ids: list[uuid.UUID] | None,
    document_path: str | None,
    tz: str,
    project_id: uuid.UUID | None = None,
) -> None:
    if project_id is not None and await db.get(Project, project_id) is None:
        raise NotFound("Project not found")
    if profile_id is not None and await db.get(AgentProfile, profile_id) is None:
        raise NotFound("Agent profile not found")
    if model_id is not None and await db.get(Model, model_id) is None:
        raise NotFound("Model not found")
    for destination_id in destination_ids or []:
        if await db.get(NotificationDestination, destination_id) is None:
            raise NotFound("Notification destination not found")
    if document_path:
        if "{" in document_path.replace("{date}", "").replace("{time}", ""):
            raise AppError("The document path may only use {date} and {time}", code="invalid_path")
        documents.check_path(render_path(document_path, utc_now(), tz))  # raises for bad paths


def _names(names: list[str] | None) -> list[str] | None:
    """Tool names, without repeats, in the order given."""
    return list(dict.fromkeys(n.strip() for n in names)) if names is not None else None


def _checks(checks: list[ChangeCheck] | None) -> list[dict[str, Any]] | None:
    return [c.model_dump(mode="json") for c in checks] if checks else None


async def reschedule(db: AsyncSession, automation: Automation) -> None:
    """Its next run time, after it was switched on or off or its schedule changed. The
    scheduler hears of it on commit, so a run due soon starts on time. Doesn't commit."""
    schedule = stored(automation.schedule)
    automation.next_run_at = next_run(schedule, utc_now()) if automation.enabled else None
    await queue.wake_scheduler(db)


async def next_due(db: AsyncSession) -> datetime | None:
    """When the next automation comes due (the scheduler sleeps until then)."""
    return await db.scalar(select(func.min(Automation.next_run_at)).where(Automation.enabled))


def _time_passed(automation: Automation) -> bool:
    """It is on but will never run again by itself (a one-time schedule in the past).
    A script that runs only when started never does, and that is fine."""
    manual = automation.schedule.get("kind") == "manual"
    return automation.enabled and automation.next_run_at is None and not manual


async def protections(db: AsyncSession) -> AutomationSettings:
    """The user's limits for scheduled runs (Settings section "automations")."""
    return await settings_service.get_section(db, AutomationSettings, "automations")


async def create(db: AsyncSession, data: AutomationIn, *, created_by: str = "user") -> Automation:
    """A new automation. Adds to the caller's transaction (the caller commits)."""
    document_path = (data.document_path or "").strip() or None
    await _check_references(
        db,
        data.profile_id,
        data.model_id,
        data.destination_ids,
        document_path,
        data.schedule.tz,
        data.project_id,
    )
    automation = Automation(
        name=data.name.strip(),
        prompt=data.prompt,
        enabled=data.enabled,
        schedule=data.schedule.model_dump(mode="json"),
        profile_id=data.profile_id,
        model_id=data.model_id,
        project_id=data.project_id,
        created_by=created_by,
        on_ask=data.on_ask,
        notify=data.notify,
        destination_ids=[str(d) for d in data.destination_ids]
        if data.destination_ids is not None
        else None,
        document_path=document_path,
        max_retries=data.max_retries,
        state_note=(data.state_note or "").strip() or None,
        tool_allowlist=_names(data.tool_allowlist),
        max_tool_calls=data.max_tool_calls,
        max_runtime_s=data.max_runtime_s,
        max_tokens=data.max_tokens,
        max_cost_usd=data.max_cost_usd,
        chat_retention_days=data.chat_retention_days,
        contact_tools_allowed=_names(data.contact_tools_allowed) or None,
        change_check=_checks(data.change_check),
        run_anyway_hours=data.run_anyway_hours,
    )
    await reschedule(db, automation)
    if _time_passed(automation):
        raise AppError("That time has already passed", code="schedule_in_past")
    db.add(automation)
    await db.flush()
    return automation


async def update(db: AsyncSession, automation: Automation, data: AutomationPatch) -> None:
    fields = data.model_fields_set
    if data.name is not None:
        automation.name = data.name.strip()
    if data.prompt is not None:
        automation.prompt = data.prompt
    if data.on_ask is not None:
        automation.on_ask = data.on_ask
    if data.notify is not None:
        automation.notify = data.notify
    if data.max_retries is not None:
        automation.max_retries = data.max_retries
    if "profile_id" in fields:
        automation.profile_id = data.profile_id
    if "model_id" in fields:
        automation.model_id = data.model_id
    if "project_id" in fields:
        # Checked before it is set: the lookups below flush the session.
        if data.project_id is not None and await db.get(Project, data.project_id) is None:
            raise NotFound("Project not found")
        automation.project_id = data.project_id
    if "destination_ids" in fields:
        automation.destination_ids = (
            [str(d) for d in data.destination_ids] if data.destination_ids is not None else None
        )
    if "document_path" in fields:
        automation.document_path = (data.document_path or "").strip() or None
    if "state_note" in fields:
        automation.state_note = (data.state_note or "").strip() or None
    if "tool_allowlist" in fields:
        automation.tool_allowlist = _names(data.tool_allowlist)
    for name in (
        "max_tool_calls",
        "max_runtime_s",
        "max_tokens",
        "max_cost_usd",
        "chat_retention_days",
        "run_anyway_hours",
    ):
        if name in fields:
            setattr(automation, name, getattr(data, name))
    if "contact_tools_allowed" in fields:
        automation.contact_tools_allowed = _names(data.contact_tools_allowed) or None
    if "change_check" in fields:
        checks = _checks(data.change_check)
        if checks != automation.change_check:
            # Other checks: the results kept so far compare nothing.
            automation.change_check, automation.change_check_snapshot = checks, None
    timing_changed = False
    if data.schedule is not None:
        new = data.schedule.model_dump(mode="json")
        timing_changed = new != automation.schedule
        automation.schedule = new
    if data.enabled is not None and data.enabled != automation.enabled:
        if data.enabled and automation.kind == "script":
            await check_script_may_run(db, automation)
        automation.enabled = data.enabled
        timing_changed = True
        if not data.enabled and automation.last_status == "retrying":
            automation.last_status = "failed"  # turning it off also cancels a pending retry
    schedule = stored(automation.schedule)
    await _check_references(
        db,
        automation.profile_id,
        automation.model_id,
        [uuid.UUID(d) for d in automation.destination_ids]
        if automation.destination_ids is not None
        else None,
        automation.document_path,
        schedule.tz,
        automation.project_id,
    )
    if not automation.change_check:
        try:  # without a check, not more often than every 5 minutes
            Schedule.model_validate(automation.schedule)
        except ValueError as exc:
            raise AppError(TOO_OFTEN, code="schedule_too_often") from exc
    if timing_changed:
        await reschedule(db, automation)
        if _time_passed(automation):
            raise AppError("That time has already passed", code="schedule_in_past")
    await db.flush()


async def check_script_may_run(db: AsyncSession, automation: Automation) -> None:
    """A script is switched on only with an approved version and no change waiting for
    review (the user looks at the diff first). Raises Conflict."""
    newest = await db.scalar(
        select(ScriptVersion)
        .where(ScriptVersion.automation_id == automation.id)
        .order_by(ScriptVersion.number.desc())
        .limit(1)
    )
    if automation.script_hash is None or newest is None:
        raise Conflict("Approve the script's code first", code="script_not_approved")
    if newest.hash != automation.script_hash:
        raise Conflict(
            "The script was changed: review the change before switching it on",
            code="script_change_pending",
        )


# -- running ------------------------------------------------------------------------------


async def start_run(
    db: AsyncSession,
    automation: Automation,
    *,
    trigger: str,
    retry: int = 0,
    now: datetime | None = None,
    change: dict[str, Any] | None = None,
    script_input: Any = None,
    event: dict[str, Any] | None = None,
    prompt: str | None = None,
    options: dict[str, Any] | None = None,
) -> Run:
    """A new conversation holding the prompt, and a queued agent run to answer it.
    `change`: what the change check found (its old and new results), for the run's
    context. `event`: the event that started it (trigger "event", features/triggers:
    {id, type, subject, at, coalesced, depth, trigger_id, summary}). A script gets a
    script run of its approved version instead (only that one ever runs), with
    `script_input` (what an agent passed to run_script). Adds to the caller's
    transaction."""
    if automation.kind == "script" and automation.script_hash is None:
        raise Conflict("Approve the script's code first", code="script_not_approved")
    if reason := await gate.blocked_reason(db, "automation", automation.id):
        # A plugin's script or automation: not while plugins or that plugin are off.
        raise Conflict(reason, code="plugin_unavailable")
    now = now or utc_now()
    text = prompt if prompt is not None else automation.prompt
    schedule = stored(automation.schedule)
    local = now.astimezone(ZoneInfo(schedule.tz))
    conversation = Conversation(
        title=f"{automation.name} · {local.day} {local:%b %H:%M}"[:200],
        title_is_auto=False,
        default_mode="agent",
        model_id=automation.model_id,
        profile_id=automation.profile_id,
        project_id=automation.project_id,
        automation_id=automation.id,
    )
    db.add(conversation)
    await db.flush()
    user = ChatMessage(
        conversation_id=conversation.id,
        seq=1,
        role="user",
        content=[{"type": "text", "text": text}],
        text_plain=text,
    )
    assistant = ChatMessage(
        conversation_id=conversation.id,
        seq=2,
        role="assistant",
        content=[],
        text_plain="",
        status="streaming",
    )
    db.add_all([user, assistant])
    await db.flush()
    script = automation.kind == "script"
    run = Run(
        kind="script" if script else "agent",
        status="queued",
        conversation_id=conversation.id,
        automation_id=automation.id,
        profile_id=automation.profile_id,
        user_message_id=user.id,
        assistant_message_id=assistant.id,
        requested_model_id=automation.model_id,
        request=text[:2000],
        options={
            **(options or {}),
            "automation": {
                "trigger": trigger,
                "retry": retry,
                **({"change": change} if change is not None else {}),
            },
            **({"event": event} if event is not None else {}),
            # The version it runs (a run that waits for an approval goes on with it).
            **(
                {"script": {"hash": automation.script_hash, "input": script_input}}
                if script
                else {}
            ),
        },
    )
    db.add(run)
    await db.flush()
    assistant.run_id = run.id
    await queue.enqueue(db, "run.execute", {"run_id": str(run.id)}, lane="background")
    automation.last_run_at, automation.last_status, automation.last_run_id = now, "running", run.id
    return run


def is_builtin(automation: Automation) -> bool:
    """Made and started by a part of the app (Day plan's runs), not by the user: its
    runs get their message from that part, so it is not run by hand."""
    return automation.created_by.startswith(BUILTIN_PREFIX)


async def run_now(db: AsyncSession, automation: Automation) -> Run:
    if is_builtin(automation):
        raise Conflict(
            "This automation is started by Day plan, not by hand", code="automation_builtin"
        )
    if await busy_run(db, automation.id) is not None:
        raise Conflict("This automation is already running", code="automation_running")
    run = await start_run(db, automation, trigger="manual")
    await db.commit()
    await notify_changed()
    return run


async def fire_due(now: datetime | None = None) -> int:
    """Start every automation whose time has come. Returns how many runs started."""
    now = now or utc_now()
    started = 0
    async with get_sessionmaker()() as db:
        if (await protections(db)).paused:
            # "Pause all": nothing starts. What comes due meanwhile is left as it is; after
            # the pause, runs that are over an hour late count as missed (below).
            return 0
        due = await db.scalars(
            select(Automation)
            .where(Automation.enabled, Automation.next_run_at <= now)
            .with_for_update(skip_locked=True)
        )
        rows = list(due)
        for automation in rows:
            scheduled = automation.next_run_at
            assert scheduled is not None
            try:
                schedule = stored(automation.schedule)
            except ValueError:
                log.warning("automation has an invalid schedule; turned off")
                automation.enabled, automation.next_run_at = False, None
                continue
            automation.next_run_at = next_run(schedule, now, scheduled)
            if automation.next_run_at is None:
                automation.enabled = False  # a one-time schedule is done
            if automation.kind == "script" and automation.script_hash is None:
                automation.enabled, automation.next_run_at = False, None  # never approved
                continue
            if now - scheduled > GRACE:
                # The app was off at the time. Catching up hours later would surprise.
                automation.last_status = "missed"
            elif await gate.blocked_reason(db, "automation", automation.id):
                # A plugin's, and plugins (or that plugin) are switched off.
                automation.last_status = "skipped"
            elif await busy_run(db, automation.id) is not None:
                # The previous run is still going. (One waiting for approval is not.)
                automation.last_status = "skipped"
                log.info("automation skipped: its previous run is still going")
            elif automation.change_check:
                # The check calls tools: a job of its own, not this half-minute tick.
                await queue.enqueue(
                    db,
                    "automation.check",
                    {"automation_id": str(automation.id)},
                    lane="background",
                    max_attempts=1,
                )
            else:
                await start_run(db, automation, trigger="schedule", now=now)
                started += 1
        await db.commit()
    if rows:
        await notify_changed()
    return started


async def retry_run(
    automation_id: uuid.UUID, retry: int, failed_run_id: uuid.UUID | None = None
) -> None:
    """Job handler: try a failed automation run again, with the change the failed run
    was started for (when a change check found one)."""
    async with get_sessionmaker()() as db:
        automation = await db.scalar(
            select(Automation).where(Automation.id == automation_id).with_for_update()
        )
        if automation is None or automation.last_status != "retrying":
            return  # deleted, turned off, or started again in the meantime
        if await busy_run(db, automation.id) is not None:
            return
        failed = await db.get(Run, failed_run_id) if failed_run_id else None
        options = failed.options if failed else {}
        change = (options.get("automation") or {}).get("change")
        # A run an event started is retried with that event.
        await start_run(
            db, automation, trigger="retry", retry=retry, change=change, event=options.get("event")
        )
        await db.commit()
    await notify_changed()


def _automation_of(run: Run) -> uuid.UUID | None:
    """The automation a run works for: its own, or for a sub-agent its top run's."""
    if run.automation_id is not None:
        return run.automation_id
    inherited = (run.options.get("subagent") or {}).get("automation") or {}
    return uuid.UUID(inherited["id"]) if inherited.get("id") else None


async def may_start(db: AsyncSession, run: Run) -> bool:
    """Whether the worker may drive this run (or sub-agent) now: not while another run of
    the same automation is working (or, when two are picked up at once, an older one).

    Then the run is queued again for a little later. Otherwise it is marked running at
    once. Either way this commits, so the lock on the automation, which makes workers
    decide in turn, is not held while the run is set up."""
    automation_id = _automation_of(run)
    if automation_id is None:
        return True
    root = run if run.root_run_id is None else await db.get(Run, run.root_run_id)
    root = root or run
    await db.execute(select(Automation.id).where(Automation.id == automation_id).with_for_update())
    others = await db.scalars(
        select(Run).where(
            Run.automation_id == automation_id,
            Run.id != root.id,
            Run.status.in_(BUSY_STATUSES),
        )
    )
    for other in list(others):
        if other.status == "queued":
            working = other.created_at < root.created_at and await _being_picked_up(db, other.id)
        else:
            working = await is_busy(db, other)
        if working:
            await queue.enqueue(
                db,
                "run.execute",
                {"run_id": str(run.id)},
                lane="background",
                run_at=utc_now() + DEFER,
            )
            # It waits as queued: a run picked up again after a crash ("running") is not
            # counted as restarted once more on each try.
            run.status = "queued"
            await db.commit()
            log.info(
                "automation run waits for the one before it",
                extra={"ctx": {"run_id": str(run.id), "waits_for": str(other.id)}},
            )
            return False
    run.status = "running"  # others see it working from now on (set_status follows)
    await db.commit()
    return True


async def _being_picked_up(db: AsyncSession, run_id: uuid.UUID) -> bool:
    """A worker holds a job for this (queued) run right now."""
    return bool(
        await db.scalar(
            select(
                exists().where(
                    Job.type == "run.execute",
                    Job.payload["run_id"].astext == str(run_id),
                    Job.status == "leased",
                    Job.lease_expires_at > utc_now(),
                )
            )
        )
    )

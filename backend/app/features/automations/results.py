"""What happens when an automation's run ends (features/automations/service.py): its
document, the notification, counting failures, and asking for approval."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import exists, func, literal, or_, select
from sqlalchemy import update as sql_update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.actor import Actor, acting_as, current_actor
from app.core.errors import AppError
from app.features.automations.models import Automation
from app.features.automations.queries import (
    FAILURES_BEFORE_ALERT,
    MAX_CHANGES,
    MAX_ERROR_DETAIL,
    OUTCOME,
    OUTCOME_CHARS,
    RETRY_DELAY,
    clip,
    notify_changed,
    render_path,
    utc_now,
)
from app.features.automations.schedule import (
    stored,
)
from app.features.conversations.models import ChatMessage
from app.features.documents import service as documents
from app.features.notifications import service as notifications
from app.features.runs import service as runs
from app.features.runs.models import Approval, Run, ToolCall
from app.features.triggers import events as trigger_events
from app.jobs import queue
from app.workspace import files


async def record_change(db: AsyncSession, run_id: uuid.UUID, change: dict[str, Any]) -> None:
    """Add one change to a run's list (`run_id`: the automation's run, also for its
    sub-agents). One statement, so sub-agents working at once lose nothing. Part of the
    caller's transaction."""
    current = func.coalesce(Run.changes, literal([], JSONB))
    await db.execute(
        sql_update(Run)
        .where(Run.id == run_id, func.jsonb_array_length(current) < MAX_CHANGES)
        .values(changes=current.op("||")(literal([change], JSONB)))
        .execution_options(synchronize_session=False)
    )


# -- results ------------------------------------------------------------------------------


def _destinations(automation: Automation) -> list[uuid.UUID] | None:
    if automation.notify == "never":
        return []  # only the list in the app
    if automation.destination_ids is None:
        return None
    return [uuid.UUID(d) for d in automation.destination_ids]


async def _save_document(
    db: AsyncSession, automation: Automation, run: Run, answer: str
) -> tuple[str | None, str | None]:
    """Returns (link to the document, error)."""
    schedule = stored(automation.schedule)
    try:
        path = documents.check_path(
            render_path(automation.document_path or "", utc_now(), schedule.tz)
        )
        existing = await documents.by_path(db, path)
        if existing is None and files.resolve(path).exists():
            await documents.reconcile(db)  # the file exists but is not indexed yet
            existing = await documents.by_path(db, path)
        if existing is not None:
            doc = await documents.save(
                db,
                existing,
                answer,
                base_hash=None,
                author="agent",
                run_id=run.id,
                new_revision=True,
            )
        else:
            doc = await documents.create(db, path, answer, author="agent", run_id=run.id)
    except AppError as exc:
        await db.rollback()
        return None, exc.message
    except OSError as exc:
        await db.rollback()
        return None, str(exc)
    link = f"/documents/{doc.id}"
    await record_change(
        db, run.id, {"tool": "document", "summary": f"Saved the result as {path}", "ref": link}
    )
    return link, None


def outcome_of(answer: str, *, first_line: bool = True) -> str | None:
    """The run's one-line outcome: the answer's "Outcome: ..." line (the prompt asks
    for one), else (`first_line`) the answer's first line."""
    lines = [line.strip() for line in answer.splitlines() if line.strip()]
    for line in reversed(lines):
        m = OUTCOME.match(line)
        if m and m.group(1).strip():
            return clip(m.group(1).strip(), OUTCOME_CHARS)
    if first_line and lines:
        return clip(lines[0].lstrip("#*_> ").rstrip("*_ "), OUTCOME_CHARS) or None
    return None


async def _notified(db: AsyncSession, run_id: uuid.UUID) -> bool:
    """Whether the run (or one of its sub-agents) sent the user a notification."""
    children = select(Run.id).where(Run.root_run_id == run_id)
    return bool(
        await db.scalar(
            select(
                exists().where(
                    ToolCall.tool_name == "send_notification",
                    ToolCall.status == "succeeded",
                    or_(ToolCall.run_id == run_id, ToolCall.run_id.in_(children)),
                )
            )
        )
    )


def _newer_than_snapshot(automation: Automation, run: Run) -> bool:
    """Whether the run started after the run whose results the check keeps: an older run
    that ends later (it waited for an approval) must not move the check back."""
    at = (automation.change_check_snapshot or {}).get("at")
    return at is None or datetime.fromisoformat(at) < run.created_at


async def on_run_finished(db: AsyncSession, run: Run, status: str, error: str | None) -> None:
    """Called when an automation's run ends (completed, failed or cancelled): records its
    outcome line, delivers the result, moves the change check on after a success, and
    retries a failure or counts it."""
    if run.automation_id is None:
        return
    automation = await db.get(Automation, run.automation_id)
    if automation is None:
        return
    message = (
        await db.get(ChatMessage, run.assistant_message_id) if run.assistant_message_id else None
    )
    answer = (message.text_plain if message else "").strip()
    link = f"/c/{run.conversation_id}" if run.conversation_id else None
    name, notify, destinations = automation.name, automation.notify, _destinations(automation)
    run_id, actor = run.id, runs.actor_for(run)
    run.outcome_line = outcome_of(answer, first_line=status == "completed")
    automation.last_status = status
    if status == "completed":
        automation.failure_streak, automation.last_error = 0, None
        change = (run.options.get("automation") or {}).get("change")
        if change is not None and _newer_than_snapshot(automation, run):
            # Only a run that succeeded moves the check on: a failed one is retried with
            # the same change (and the next check still sees it as one).
            automation.change_check_snapshot = {
                "at": run.created_at.isoformat(),
                "results": change["new"],
            }
    elif status == "failed":
        automation.last_error = (error or "The run failed.")[:2000]
    await db.commit()
    if status == "completed":
        problem = None
        if automation.document_path and answer:
            # (A failed save rolls the session back, hence the values read above.)
            with acting_as(actor):  # the document is the automation run's work
                doc_link, problem = await _save_document(db, automation, run, answer)
            await db.commit()
            link = doc_link or link
        if notify == "always" or problem:
            body = answer or "(The run finished without an answer.)"
            if problem:
                body += f"\n\nThe result could not be saved as a document: {problem}"
            await notifications.create(
                db,
                title=name,
                body=body,
                kind="automation",
                level="warning" if problem else "info",
                link=link,
                destination_ids=destinations,
            )
        if notify == "agent_decides" and not problem:
            # Nothing changed (as recorded from its tool calls, not as the model says) and
            # nobody was told: the run had nothing to do. It is kept a week, in the log.
            changes = await db.scalar(select(Run.changes).where(Run.id == run_id))
            if not changes and not await _notified(db, run_id):
                await db.execute(sql_update(Run).where(Run.id == run_id).values(nothing_to_do=True))
                await db.commit()
    elif status == "failed":
        retry = int((run.options.get("automation") or {}).get("retry", 0))
        if not run.options.get("no_retry") and retry < automation.max_retries:
            automation.last_status = "retrying"
            await queue.enqueue(
                db,
                "automation.retry",
                {"automation_id": str(automation.id), "retry": retry + 1, "run_id": str(run_id)},
                run_at=utc_now() + RETRY_DELAY * (2**retry),
                max_attempts=1,
            )
            await db.commit()
        else:
            await count_failure(db, automation, error or "The run failed.", link, run_id=run_id)
    await notify_changed()


async def count_failure(
    db: AsyncSession,
    automation: Automation,
    error: str,
    link: str | None,
    detail: str | None = None,
    run_id: uuid.UUID | None = None,
) -> None:
    """A run (or change check) failed for good: count it, and tell the user. With
    agent_decides once, when it has failed FAILURES_BEFORE_ALERT times in a row; else, as
    before, every time (but not with "never"). Commits.

    `detail`: what a tool returned with its error, which may carry outside content (a
    customer's details). It is kept short on the page only (the second line of
    last_error, dropped with the retention: removal.forget_old_check_results), never put
    in the notification."""
    automation.failure_streak += 1
    automation.last_status, automation.last_error = "failed", error[:2000]
    if detail:
        automation.last_error += "\n" + " ".join(detail.split())[:MAX_ERROR_DETAIL]
    automation.last_error_at = utc_now()
    name, notify, streak = automation.name, automation.notify, automation.failure_streak
    destinations = _destinations(automation)
    # Caused by the automation's own run: its own triggers never fire on it (loop rule).
    actor = Actor.automation(automation.id, run_id) if run_id else current_actor()
    with acting_as(actor):
        await trigger_events.emit(
            db,
            "automation.run_failed",
            {
                "automation_id": str(automation.id),
                "run_id": str(run_id) if run_id else None,
                "name": name,
                "failure_streak": streak,
            },
            subject=str(automation.id),
        )
    await db.commit()
    if notify == "agent_decides":
        if streak != FAILURES_BEFORE_ALERT:
            return
        title = f"{name} failed {streak} times in a row"
    elif notify == "never":
        return
    else:
        title = f"{name} failed"
    await notifications.create(
        db,
        title=title,
        body=error,
        kind="automation",
        level="error",
        link=link,
        destination_ids=destinations,
    )


async def _approval_calls(db: AsyncSession, pending: list[Approval]) -> dict[uuid.UUID, ToolCall]:
    ids = [a.tool_call_id for a in pending]
    calls = await db.scalars(select(ToolCall).where(ToolCall.id.in_(ids)))
    return {c.id: c for c in calls}


def _from_outside(call: ToolCall | None) -> bool:
    """A call whose summary shows arguments that can carry what someone outside wrote (a
    reply to send, a customer's phone number): one that reaches other people, or a tool
    of another system (MCP)."""
    if call is None:
        return False
    reaches = any(a.get("contacts_people") for a in call.actions or [])
    return reaches or (call.capability or "").startswith("mcp.")


def _approval_body(name: str, pending: list[Approval], calls: dict[uuid.UUID, ToolCall]) -> str:
    """What a notification about a run's approvals says. For a call from outside only the
    tool's name, not its arguments: the run's chat, which the notification links to,
    shows them in full (and goes with the automation's retention)."""
    lines = []
    for approval in pending:
        call = calls.get(approval.tool_call_id)
        if call is not None and _from_outside(call):
            lines.append(
                f"A run of “{name}” asks to use {call.tool_name}: open it to see "
                "what exactly it would do."
            )
        else:
            lines.append(approval.summary)
    return "\n".join(lines) or "An action is waiting for your approval."


async def on_needs_approval(
    db: AsyncSession, run: Run, automation_id: uuid.UUID | None = None
) -> None:
    """An unattended run stopped to ask: tell the user, wherever they are.
    `automation_id`: for a sub-agent, the automation its top-level run belongs to."""
    automation_id = automation_id or run.automation_id
    if automation_id is None:
        return
    automation = await db.get(Automation, automation_id)
    if automation is None:
        return
    pending = list(
        await db.scalars(
            select(Approval).where(Approval.run_id == run.id, Approval.status == "pending")
        )
    )
    calls = await _approval_calls(db, pending)
    # Push notifications can answer it right there, but only a single plain yes/no:
    # a plan to review, a question or several requests at once open the app. So does a
    # call from outside: the notification doesn't say what it would do.
    single = pending[0] if len(pending) == 1 and pending[0].kind == "action" else None
    if single is not None and _from_outside(calls.get(single.tool_call_id)):
        single = None
    automation.last_status = "waiting"
    await db.commit()
    await notifications.create(
        db,
        title=f"{automation.name} needs your approval",
        body=_approval_body(automation.name, pending, calls),
        kind="approval",
        level="warning",
        link=f"/c/{run.conversation_id}" if run.conversation_id else None,
        destination_ids=_destinations(automation),
        approval_id=single.id if single else None,
    )
    await notify_changed()

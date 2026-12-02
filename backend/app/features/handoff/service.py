"""Hand a task to Anemo (docs/specs/40-handoff.md): a background run with the task as its
brief, whose chat and results are linked to the task, and which leaves the task waiting for
your review when it ends.

The run is an automation run of one built-in automation ("dp.handoff", never scheduled, like
the Day plan's), so it is logged with its cost under Automations and asks like any
background run (on_ask "pause": an approval it needs waits in Needs you and on the task).
The run's options carry `{"handoff": {"task_id": …}}`; `on_run_finished` (agent_finalize)
reads them.
"""

import logging
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import Conflict, NotFound
from app.core.refs import ObjectRef, parse_ref
from app.features.automations import service as automations
from app.features.automations.models import Automation
from app.features.conversations.models import Conversation
from app.features.links import service as links
from app.features.notifications import service as notifications
from app.features.runs.models import ACTIVE_STATUSES, Approval, Run
from app.features.settings import service as settings_service
from app.features.tasks import service as tasks
from app.features.tasks.models import Project, Task
from app.features.tasks.schemas import OPEN_STATUSES

log = logging.getLogger(__name__)

CREATED_BY = "dp.handoff"  # built-in: not listed for editing, never scheduled
NAME = "Handed to Anemo"
DESCRIPTION = "Tasks you hand to Anemo: each run works on one task (docs/specs/40-handoff.md)."
RULES = """How to work on it:
- Do the task as far as you can with your tools. Put what you make in documents or files.
- When only the user can do something (a login, a payment, a decision), ask them with
  ask_user and wait.
- Don't mark the task done: the user reviews your work.
- End with two to four lines: what you did, where it is, and what is left."""


async def _automation(db: AsyncSession, project_id: uuid.UUID | None) -> Automation:
    """The handoff automation, made or set right. Doesn't commit."""
    tz = await settings_service.user_timezone(db)
    automation = await db.scalar(
        select(Automation)
        .where(Automation.created_by == CREATED_BY)
        .order_by(Automation.created_at)
        .limit(1)
    )
    if automation is None:
        automation = Automation(name=NAME, prompt=DESCRIPTION, created_by=CREATED_BY, max_retries=0)
        db.add(automation)
    automation.kind = "agent"
    automation.enabled = False  # only started from a task
    automation.schedule = {
        "kind": "manual",
        "tz": tz,
        "cron": None,
        "every_minutes": None,
        "at": None,
        "rrule": None,
    }
    automation.next_run_at = None
    automation.tool_allowlist = None  # the default profile's tools
    automation.on_ask = "pause"
    automation.notify = "never"  # on_run_finished notifies, about the task
    automation.max_retries = 0
    automation.project_id = project_id
    await db.flush()
    return automation


async def brief(db: AsyncSession, task: Task) -> str:
    """The run's prompt: the task as it is (title, notes, checklist, files, links)."""
    lines = [f"Work on this task: {task.title}", f"Task id: {task.id}"]
    if task.due_date:
        lines.append(f"Due: {task.due_date.isoformat()}")
    if task.project_id and (project := await db.get(Project, task.project_id)):
        lines.append(f"Project: {project.name}")
    if task.description.strip():
        lines += ["", "Notes:", task.description.strip()]
    if task.checklist:
        lines += ["", "Checklist:"]
        lines += [
            f"- [{'x' if i.get('done') else ' '}] {i.get('text', '')}" for i in task.checklist
        ]
    files = await links.list_files(db, task.id)
    if files:
        lines += ["", "Files attached to it:", *[f"- {f.path}" for f in files]]
    linked = (await links.links_of(db, ObjectRef("task", task.id))).links
    refs = [
        f"- {item.title} ({item.ref})"
        for group in (linked.document, linked.task, linked.event, linked.chat)
        for item in group
        if item.state == "live"
    ]
    if refs:
        lines += ["", "Linked items:", *refs]
    return "\n".join(lines + ["", RULES])


async def latest_run(db: AsyncSession, task_id: uuid.UUID) -> Run | None:
    return await db.scalar(
        select(Run)
        .where(Run.options["handoff"]["task_id"].astext == str(task_id))
        .order_by(Run.created_at.desc())
        .limit(1)
    )


async def hand_over(db: AsyncSession, task_id: uuid.UUID) -> Run:
    """Start a run on the task (refused while one is going). The task goes in progress.
    Commits."""
    task = await db.get(Task, task_id)
    if task is None:
        raise NotFound("Task not found")
    if task.status not in OPEN_STATUSES:
        raise Conflict("This task is finished", code="task_finished")
    current = await latest_run(db, task.id)
    if current is not None and current.status in ACTIVE_STATUSES:
        raise Conflict("Anemo is already working on this task", code="handoff_running")
    automation = await _automation(db, task.project_id)
    run = await automations.start_run(
        db,
        automation,
        trigger="handoff",
        prompt=await brief(db, task),
        options={"handoff": {"task_id": str(task.id)}},
    )
    conversation = await db.get(Conversation, run.conversation_id)
    if conversation is not None:
        conversation.title = f"{task.title} · Anemo"[:200]
    await db.commit()
    await automations.notify_changed()
    if task.status != "in_progress":
        await tasks.update_task(db, task, {"status": "in_progress"})
    return run


async def state(db: AsyncSession, task_id: uuid.UUID) -> dict[str, Any] | None:
    """The task's latest handoff: its run, status, chat and whether it waits for you."""
    run = await latest_run(db, task_id)
    if run is None:
        return None
    waiting = await db.scalar(
        select(Approval.id).where(Approval.run_id == run.id, Approval.status == "pending").limit(1)
    )
    return {
        "run_id": run.id,
        "status": run.status,
        "conversation_id": run.conversation_id,
        "waiting_for_you": waiting is not None,
        "outcome": run.outcome_line,
        "started_at": run.created_at,
        "ended_at": run.ended_at,
    }


async def on_run_finished(db: AsyncSession, run: Run, status: str) -> None:
    """A handoff run ended: its chat and the documents and events it made are linked to the
    task, the task waits for your review, and you are told. Commits."""
    task_id = (run.options or {}).get("handoff", {}).get("task_id")
    task = await db.get(Task, uuid.UUID(task_id)) if task_id else None
    if task is None:
        return
    refs = {f"/c/{run.conversation_id}"} if run.conversation_id else set()
    for change in run.changes or []:
        parsed = parse_ref(str(change.get("ref") or ""))
        if parsed is not None and parsed.type in ("document", "event") and parsed.id != task.id:
            refs.add(parsed.url)
    if refs:
        try:
            await links.change_links(db, ObjectRef("task", task.id), sorted(refs), [])
        except Exception:  # noqa: BLE001 - one missing item must not lose the review step
            log.warning("handoff links failed", extra={"ctx": {"run_id": str(run.id)}})
            await db.rollback()
            task = await db.get(Task, task.id)
            if task is None:
                return
    if task.status in OPEN_STATUSES and task.status != "waiting":
        await tasks.update_task(db, task, {"status": "waiting"})
    finished = status == "completed"
    await notifications.create(
        db,
        title=("Anemo finished: " if finished else "Anemo stopped: ") + task.title[:150],
        body=(run.outcome_line or "")
        if finished
        else str((run.error or {}).get("message", ""))[:300],
        kind="agent",
        level="success" if finished else "warning",
        link=f"/tasks?task={task.id}",
    )

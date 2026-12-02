"""Day plan's agent runs (docs/specs/31-day-plan.md §2c, §3, §4, §8, §9).

Each run is an ordinary automation run, so it is in the run log with its tokens and
cost, under the user's caps for scheduled runs (Settings > Automations, and the caps
set on the automation itself). Day plan keeps three automations of its own, one per
kind of run, made the first time they are needed:

  dp.plan  planning and re-planning   (set_day_plan)
  dp.log   the evening log            (write_day_log)
  dp.week  the weekly summary         (write_week_review)

What they may do is fixed here and set again before every run, whatever was changed on
the Automations page: a short list of tools that read tasks, events, documents and focus,
and the one tool of that kind of run. No shell, devices, messages to other people or
deleting. They never start by themselves (the timing is firings.py), never ask (nobody
is there: a refused action is refused) and notify nobody (the spec says when to).
"""

import uuid
from datetime import UTC, date, datetime
from typing import Literal
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.features.automations import service as automations
from app.features.automations.models import Automation
from app.features.daily_notes.service import heading
from app.features.day_plan.models import DayPlan, DayPlanItem
from app.features.documents import service as documents
from app.features.documents.models import Document
from app.features.runs.models import Run
from app.features.settings import service as settings_service
from app.features.settings.sections import DayPlanSettings
from app.features.tasks.models import Project, Task

RunKind = Literal["plan", "replan", "log", "week"]

# Reading only: tasks, events, documents (the instructions), focus, the clock.
READ_TOOLS = (
    "list_tasks",
    "get_task",
    "list_events",
    "get_event",
    "read_document",
    "get_focus_stats",
    "list_focus_sessions",
    "get_current_time",
)
# The one tool that changes something, per automation. (set_day_plan makes and changes
# the plan's tasks through the tasks service and writes the day document.)
WRITE_TOOL = {"dp.plan": "set_day_plan", "dp.log": "write_day_log", "dp.week": "write_week_review"}
AUTOMATION_OF: dict[RunKind, str] = {
    "plan": "dp.plan",
    "replan": "dp.plan",
    "log": "dp.log",
    "week": "dp.week",
}
NAMES = {
    "dp.plan": "Day plan",
    "dp.log": "Day plan · evening log",
    "dp.week": "Day plan · weekly summary",
}
DESCRIPTION = (
    "Started by Day plan (Settings > Day plan), which gives each run its message. "
    "Its tools are fixed; its limits (tokens, cost, run time) can be set here."
)
CHAT_RETENTION_DAYS = 30
INSTRUCTIONS_CHARS = 8000
TASK_NOTES_CHARS = 200


def tools_for(created_by: str) -> list[str]:
    return [*READ_TOOLS, WRITE_TOOL[created_by]]


def _schedule(tz: str) -> dict[str, object]:
    return {
        "kind": "manual",
        "tz": tz,
        "cron": None,
        "every_minutes": None,
        "at": None,
        "rrule": None,
    }


async def automation_for(db: AsyncSession, kind: RunKind) -> Automation:
    """The automation of this kind of run, made or set right (its fixed parts). Doesn't
    commit."""
    created_by = AUTOMATION_OF[kind]
    settings = await settings_service.get_section(db, DayPlanSettings, "day_plan")
    tz = await settings_service.user_timezone(db)
    automation = await db.scalar(
        select(Automation)
        .where(Automation.created_by == created_by)
        .order_by(Automation.created_at)
        .limit(1)
    )
    if automation is None:
        automation = Automation(
            name=NAMES[created_by],
            prompt=DESCRIPTION,
            created_by=created_by,
            chat_retention_days=CHAT_RETENTION_DAYS,
            max_retries=0,
        )
        db.add(automation)
    automation.kind = "agent"
    automation.prompt = DESCRIPTION
    automation.enabled = False  # never by itself: firings.py starts it
    automation.schedule = _schedule(tz)
    automation.next_run_at = None
    automation.tool_allowlist = tools_for(created_by)
    automation.contact_tools_allowed = None
    automation.change_check = None
    automation.on_ask = "deny"
    automation.notify = "never"
    automation.destination_ids = None
    automation.document_path = None
    automation.max_retries = 0
    automation.model_id = settings.model_id
    await db.flush()
    return automation


async def start(db: AsyncSession, kind: RunKind, day: date, prompt: str) -> Run:
    """A run of this kind for `day`. Adds to the caller's transaction (commit, then
    started())."""
    automation = await automation_for(db, kind)
    return await automations.start_run(
        db,
        automation,
        trigger="day_plan",
        prompt=prompt,
        options={"day_plan": {"kind": kind, "day": day.isoformat()}},
    )


async def started() -> None:
    await automations.notify_changed()


def run_day(run: Run) -> tuple[str, date] | None:
    """(kind, day) of a Day plan run, from its options; None for any other run."""
    found = (run.options or {}).get("day_plan") or {}
    if not found.get("kind") or not found.get("day"):
        return None
    return found["kind"], date.fromisoformat(found["day"])


# -- prompts -------------------------------------------------------------------------------


def _clip(text: str, limit: int) -> str:
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


async def _instructions(db: AsyncSession) -> str:
    settings = await settings_service.get_section(db, DayPlanSettings, "day_plan")
    if settings.instructions_document_id is None:
        return ""
    doc = await db.get(Document, settings.instructions_document_id)
    if doc is None:
        return ""
    try:
        text = (await documents.read(db, doc)).strip()
    except Exception:  # noqa: BLE001 - a missing file plans without it
        return ""
    if len(text) > INSTRUCTIONS_CHARS:
        text = text[:INSTRUCTIONS_CHARS] + "\n…(cut)"
    return f"\nThe user's standing instructions for planning (document {doc.path}):\n{text}\n"


async def _projects(db: AsyncSession) -> dict[uuid.UUID, str]:
    return {
        p.id: p.name for p in await db.scalars(select(Project).where(Project.archived.is_(False)))
    }


def task_line(task: Task, projects: dict[uuid.UUID, str]) -> str:
    bits = []
    if task.project_id and task.project_id in projects:
        bits.append(f"project {projects[task.project_id]}")
    if task.due_date:
        bits.append(
            f"due {task.due_date.isoformat()}"
            + (f" {task.due_time:%H:%M}" if task.due_time else "")
        )
    if task.priority:
        bits.append(f"priority {task.priority}")
    if task.estimate_minutes:
        bits.append(f"takes {task.estimate_minutes} min")
    if task.status != "todo":
        bits.append(task.status)
    notes = _clip(task.description, TASK_NOTES_CHARS) if task.description else ""
    if notes:
        bits.append(f"notes: {notes}")
    return f"- [{task.id}] {task.title}" + (f" ({'; '.join(bits)})" if bits else "")


def _now_line(tz: str) -> str:
    now = datetime.now(UTC).astimezone(ZoneInfo(tz))
    return f"{heading(now.date())}, now {now:%H:%M} ({tz})"


PLAN_RULES = """How to plan:
- Call set_day_plan once with the whole plan, then answer in one or two short lines.
- Timed tasks get a start (and usually an end, HH:MM) inside the free hours, never in a
  busy one, and they don't overlap. Put the priorities first and keep breaks; don't
  overfill the day.
- Tasks that need no fixed time go in without a time (today's to-do list).
- Start from the draft when there is one (made from the free time, the estimates and
  the priorities, without a model): keep its times unless something the user said asks
  for a change, and say in your answer what you changed and why.
- Use the picked tasks by their id. Make a new task (a title, no id) only where the day
  needs one that isn't in the list, and put it in a project only if one obviously fits.
  A task that goes on later in the day is the same task: never a "(continued)" copy.
- Calendar events are not tasks: plan around them, don't add them.
- The plan is applied at once (the user already said yes by sending the form)."""


async def plan_prompt(
    db: AsyncSession,
    plan: DayPlan,
    picked: list[Task],
    draft_lines: list[str] | None = None,
    needs: list[str] | None = None,
) -> str:
    tz = await settings_service.user_timezone(db)
    projects = await _projects(db)
    body = plan.input
    lines = [f"Plan the day: {_now_line(tz)}.", ""]
    lines += [
        "What's on today (from the user):",
        (body.get("text") or "").strip() or "(nothing)",
        "",
    ]
    if body.get("priorities"):
        lines += [
            "Top priorities:",
            *[f"{i}. {p}" for i, p in enumerate(body["priorities"], 1)],
            "",
        ]
    if body.get("hours"):
        lines.append("Hours:")
        lines += [
            f"- {h['start']}–{h['end']} {'busy' if h.get('busy') else 'free'}"
            for h in body["hours"]
        ]
        lines.append("")
    lines.append("Picked tasks:")
    lines += [task_line(t, projects) for t in picked] or ["(none)"]
    if draft_lines:
        lines += ["", "Draft:", *draft_lines]
    if needs:
        lines += [
            "",
            "Needs you (deadlines at risk, follow-ups, clashes; mention what matters):",
            *needs,
        ]
    if projects:
        lines += ["", "Projects: " + ", ".join(sorted(projects.values()))]
    lines += ["", PLAN_RULES]
    return "\n".join(lines) + await _instructions(db)


REPLAN_RULES = """How to re-plan:
- Call set_day_plan once with the rest of today: every task that stays (with its new
  time, if it moves) and any new ones. Open plan tasks you leave out are dropped from
  today; finished ones stay as they are.
- A task that moves keeps its id: move it, never add a "(continued)" or "part 2" copy.
- Put what changed in update_note (one or two lines, for the day document).
- Times before now are past: plan the rest of the day from now on.
- Then answer in one or two short lines."""


async def replan_prompt(db: AsyncSession, found: list[tuple[DayPlanItem, Task]], text: str) -> str:
    tz = await settings_service.user_timezone(db)
    projects = await _projects(db)
    lines = [
        f"Re-plan the rest of the day: {_now_line(tz)}.",
        "",
        "What changed (from the user):",
        text.strip(),
        "",
    ]
    lines.append("The plan now:")
    for item, task in found:
        when = "no time"
        if item.start_time:
            when = f"{item.start_time:%H:%M}" + (f"–{item.end_time:%H:%M}" if item.end_time else "")
        state = "done" if task.status == "done" else "open"
        lines.append(f"{task_line(task, projects)} · {when} · {state}")
    if not found:
        lines.append("(empty)")
    if projects:
        lines += ["", "Projects: " + ", ".join(sorted(projects.values()))]
    lines += ["", REPLAN_RULES]
    return "\n".join(lines) + await _instructions(db)


def log_prompt(day: date, facts: str) -> str:
    return (
        f"Write the evening log of {heading(day)}.\n\n"
        "These are the day's facts, from the tasks and the focus timer:\n\n"
        f"{facts}\n\n"
        "Call write_day_log once. It writes these facts into the day document by itself; "
        "give it at most two plain sentences in `comment` about how the day went compared "
        "with the plan (or leave it out). Don't move or reschedule anything. Then answer "
        "in one short line."
    )


def week_prompt(week: str, facts: str) -> str:
    return (
        f"Write the weekly summary of {week}.\n\n"
        "These are the week's facts, from the day plans, the tasks and the focus timer:\n\n"
        f"{facts}\n\n"
        "Call write_week_review once. It writes these facts by itself; give it ONE honest "
        "observation in `observation`: one or two direct sentences about a pattern in "
        "these numbers (what slipped, what worked, what to change). No generic praise or "
        "reassurance. Then answer in one short line."
    )

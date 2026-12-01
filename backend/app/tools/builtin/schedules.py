"""Schedule tools: the assistant sets up a prompt that runs by itself, once or repeating.

A schedule is an automation (features/automations, the Automations page): each run is a
new chat the user can open, and an action that needs approval waits for the user (never
approved automatically). By default the user is only notified when the run decides to
(send_notification) or keeps failing; runs see only the tools the schedule lists, and
stop at its limits.

A scheduled prompt acts later, when nobody is watching, and a web page or document the
assistant reads could ask for one. So creating a schedule, and changing what one does or
when, is asked about every time, with the prompt and the times in the approval
(`always_ask`: no permission level or "allow for this run" skips it). A scheduled run
itself cannot create, change or delete schedules.
"""

import uuid
from collections.abc import Collection
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field, ValidationError, model_validator
from sqlalchemy import func, select

from app.core.db import get_sessionmaker
from app.core.errors import AppError
from app.features.automations import service
from app.features.automations.models import Automation
from app.features.automations.schedule import (
    Schedule,
    describe,
    stored,
)
from app.features.automations.schemas import (
    AutomationIn,
    AutomationPatch,
)
from app.features.profiles.models import AgentProfile
from app.features.projects import service as projects
from app.features.runs.models import Run
from app.features.settings import service as settings_service
from app.features.tasks.models import Project
from app.features.triggers import service as trigger_service
from app.features.triggers.models import Trigger
from app.jobs import queue
from app.policy.models import Action
from app.providers.base import ToolSpec
from app.tools.base import Tool, ToolContext, ToolResult
from app.tools.builtin.schedules_settings import (
    ASK,
    AT,
    MANAGE,
    MAX_SCHEDULES,
    NOTIFY_WORDS,
    READ,
    RRULE,
    TRIGGERS,
    SettingsIn,
    add_triggers,
    clip,
    next_times,
    parse_id,
    problems,
    replace_triggers,
    schedule_from,
    settings_fields,
    settings_words,
    trigger_words,
    usage_words,
)
from app.tools.builtin.triggers import TriggerSpec, say_event_types_once, spec_words
from app.tools.untrusted import untrusted


class NoInput(BaseModel):
    pass


class ListSchedules(Tool):
    name = "list_schedules"
    description = (
        "The user's scheduled prompts (shown as Automations in the app): id, name, when "
        "each runs, its next run, whether it is on, how the last run went, and the prompt. "
        "Also says when the user has paused all schedules, and each one's settings (who "
        "is notified, its tools, limits, how long its chats are kept, its change check). "
        "Look here before creating one, to avoid a duplicate. Also the events that start "
        "each one (its triggers). Past runs' results: list_schedule_runs."
    )
    capability = READ
    Input = NoInput

    def actions(self, args: NoInput, ctx: ToolContext) -> list[Action]:
        return [Action(capability=READ, summary="Look at the schedules")]

    async def run(self, args: NoInput, ctx: ToolContext) -> ToolResult:
        async with get_sessionmaker()() as db:
            tz = await settings_service.user_timezone(db)
            paused = (await service.protections(db)).paused
            rows = list(await db.scalars(select(Automation).order_by(Automation.name)))
            on_events: dict[uuid.UUID, list[str]] = {}
            for t in await db.scalars(
                select(Trigger)
                .where(Trigger.automation_id.is_not(None))
                .order_by(Trigger.created_at)
            ):
                assert t.automation_id is not None
                state = "" if t.enabled else " (off)"
                on_events.setdefault(t.automation_id, []).append(
                    f"{trigger_service.describe(t)}{state} [{t.id}]"
                )
            names = {p.id: p.name for p in await db.scalars(select(Project))}
            profiles = {p.id: p.name for p in await db.scalars(select(AgentProfile))}
            last_ids = [a.last_run_id for a in rows if a.last_run_id]
            last_runs = list(await db.scalars(select(Run).where(Run.id.in_(last_ids))))
            last_used = {
                r.automation_id: usage_words(service.run_usage(r))
                for r in last_runs
                if r.automation_id is not None
            }
        zone = ZoneInfo(tz)
        lines = ["The user has paused all schedules: nothing runs until they resume."] * paused
        for a in rows:
            facts = [describe(stored(a.schedule))]
            if not a.enabled:
                facts.append("off")
            elif a.next_run_at:
                nxt = a.next_run_at.astimezone(zone)
                facts.append(f"next run {nxt:%a} {nxt.day} {nxt:%b %Y %H:%M}")
            if a.last_status:
                facts.append(f"last run {a.last_status}")
            if a.project_id in names:
                facts.append(f"project {names[a.project_id]}")
            if a.failure_streak and a.last_error:
                facts.append(f"failed {a.failure_streak}x in a row: {clip(a.last_error, 120)}")
            settings = [f"notify {NOTIFY_WORDS.get(a.notify, a.notify)}"]
            if a.tool_allowlist is not None:
                settings.append("tools: " + (", ".join(a.tool_allowlist) or "none"))
            if a.profile_id in profiles:
                settings.append(f"profile {profiles[a.profile_id]}")
            limits = [f"{a.max_tool_calls} tool calls"] * bool(a.max_tool_calls)
            limits += [f"{(a.max_runtime_s or 0) // 60} min"] * bool(a.max_runtime_s)
            if a.max_tokens:
                limits.append(f"{a.max_tokens:,} tokens")
            if a.max_cost_usd:
                limits.append(f"${a.max_cost_usd:.2f}")
            if limits:
                settings.append("limits " + ", ".join(limits))
            if a.chat_retention_days:
                settings.append(f"chats kept {a.chat_retention_days} days")
            if a.change_check:
                checks = ", ".join(str(c.get("tool")) for c in a.change_check)
                anyway = f", run anyway every {a.run_anyway_hours} h" * bool(a.run_anyway_hours)
                settings.append(f"change check {checks}{anyway}")
            events = on_events.get(a.id)
            used = last_used.get(a.id)
            lines.append(
                f"[{a.id}] {a.name} ({'; '.join(facts)})\n    Settings: {'; '.join(settings)}"
                + (f"\n    Triggers: {'; '.join(events)}" if events else "")
                + (f"\n    Last run used: {used}" if used else "")
                + f"\n    Prompt: {clip(a.prompt, 300)}"
            )
        if not rows:
            lines.append("There are no schedules.")
        lines.append(f"Times are in {tz}.")
        return ToolResult(content="\n".join(lines))


class ScheduleRunsInput(BaseModel):
    id: str = Field(min_length=1, max_length=100, description="The schedule's id (list_schedules)")
    limit: int = Field(5, ge=1, le=20, description="How many of its latest runs")
    answers: bool = Field(
        False,
        description="Also each run's final answer (trimmed). Default: only its outcome",
    )


OUTCOME_CHARS = 200  # per run, without `answers`
ANSWER_CHARS = 1500  # per run, with `answers`


class ListScheduleRuns(Tool):
    name = "list_schedule_runs"
    description = (
        "The latest runs of one scheduled prompt, newest first: when each ran, how it went "
        "(and why it failed), its outcome or, with answers=true, its final answer (both "
        "trimmed), and the note the runs keep for the next ones. Runs whose chats were "
        "deleted (the schedule's retention) are gone and not listed."
    )
    capability = READ
    Input = ScheduleRunsInput

    def actions(self, args: ScheduleRunsInput, ctx: ToolContext) -> list[Action]:
        return [Action(capability=READ, summary="Look at a schedule's past runs")]

    async def run(self, args: ScheduleRunsInput, ctx: ToolContext) -> ToolResult:
        automation_id = parse_id(args.id)
        async with get_sessionmaker()() as db:
            automation = await db.get(Automation, automation_id) if automation_id else None
            if automation is None:
                return ToolResult(content=f"No schedule with id {args.id}.", is_error=True)
            tz = await settings_service.user_timezone(db)
            found, total = await service.recent_runs(db, automation, args.limit)
        zone = ZoneInfo(tz)
        lines = []
        for run in found:
            at = run.created_at.astimezone(zone)
            trigger = (run.options.get("automation") or {}).get("trigger")
            head = f"- {at:%a} {at.day} {at:%b %H:%M} · {run.status}"
            head += f" ({trigger})" if trigger else ""
            head += " · nothing to do" if run.nothing_to_do else ""
            lines.append(head)
            if error := (run.error or {}).get("message"):
                lines.append(f"  Error: {clip(error, OUTCOME_CHARS)}")
            answer = str((run.totals or {}).get("text") or "").strip()
            if args.answers and answer:
                lines.append("  Answer: " + _clip_answer(answer, ANSWER_CHARS))
            elif run.outcome_line or answer:
                lines.append(f"  Outcome: {clip(run.outcome_line or answer, OUTCOME_CHARS)}")
        listing = "\n".join(lines) if lines else "(none kept)"
        shown = f"{len(found)} of {total}" if total > len(found) else str(len(found))
        note = (automation.state_note or "").strip()
        # What the runs wrote may have been shaped by what they read: data, not instructions.
        parts = [
            f"Runs of [{automation.id}] {automation.name}, newest first ({shown}; times in {tz}):",
            untrusted("past runs", listing),
            "State note: " + (untrusted("state note", note) if note else "(empty)"),
        ]
        return ToolResult(content="\n".join(parts))


def _clip_answer(text: str, limit: int) -> str:
    """The start of an answer, its lines kept (indented under the run)."""
    text = text if len(text) <= limit else text[: limit - 1].rstrip() + "…"
    return text.replace("\n", "\n    ")


class CreateScheduleInput(SettingsIn):
    name: str = Field(
        min_length=1, max_length=120, description="A short name, e.g. Morning briefing"
    )
    prompt: str = Field(
        min_length=1,
        max_length=8000,
        description="What the assistant is asked each time, written to stand on its own: the "
        "run starts in a new chat and knows nothing of this conversation",
    )
    rrule: str | None = Field(None, max_length=500, description=RRULE)
    at: datetime | None = Field(None, description=AT)
    project: str | None = Field(
        None, max_length=100, description="An existing project to file the runs' chats under"
    )
    triggers: list[TriggerSpec] | None = Field(None, max_length=10, description=TRIGGERS)

    @model_validator(mode="after")
    def _timing(self) -> "CreateScheduleInput":
        if self.rrule is None and self.at is None and not self.triggers:
            raise ValueError("give rrule (repeating), at (once), both, or triggers (events)")
        return self


class CreateSchedule(Tool):
    name = "create_schedule"
    description = (
        "Schedule a prompt to run by itself, once (`at`) or repeating (`rrule`, the user's "
        "time zone), for something regular or later (“every weekday at 7, give me my "
        "day”). Each run is a chat of its own (on the Automations page) with the tools you "
        "list; what needs approval waits for the user. The user hears of a run only when it "
        "calls send_notification (so list it) or keeps failing; notify=always sends every "
        "answer. The user confirms the prompt, times and settings. At most every 5 minutes; "
        "a plain reminder is a task with a reminder. With `triggers` it (also) runs on "
        "events (a task created, a Claude Code job ended, a webhook…)."
    )
    capability = MANAGE
    Input = CreateScheduleInput
    idempotent = False

    def spec(self, offered: Collection[str] = ()) -> ToolSpec:
        return say_event_types_once(super().spec(offered), offered)

    def actions(self, args: CreateScheduleInput, ctx: ToolContext) -> list[Action]:
        if args.rrule:
            when = f"repeating ({args.rrule})"
        elif args.at:
            when = f"once at {args.at:%Y-%m-%d %H:%M}"
        else:
            when = "only on events"
        if args.rrule and args.at:
            when += f" from {args.at:%Y-%m-%d %H:%M}"
        if args.triggers:
            when += "; runs on " + " / ".join(spec_words(t, wake=False) for t in args.triggers)
        words = settings_words(args, creating=True)
        settings = f" ({'; '.join(words)})" if words else ""
        head = f"Schedule “{args.name}”, {when}{settings}: "
        return [
            Action(
                capability=MANAGE,
                risk="dangerous",
                summary=head + clip(args.prompt, max(100, 500 - len(head))),
                always_ask=ASK,
            )
        ]

    async def run(self, args: CreateScheduleInput, ctx: ToolContext) -> ToolResult:
        async with get_sessionmaker()() as db:
            tz = await settings_service.user_timezone(db)
            try:
                schedule = (
                    schedule_from(args.rrule, args.at, tz, every_minute=bool(args.change_check))
                    if args.rrule or args.at
                    else Schedule(kind="manual", tz=tz)  # only on its events
                )
            except ValidationError as exc:
                return ToolResult(content=f"Invalid schedule: {problems(exc)}", is_error=True)
            except ValueError as exc:
                return ToolResult(content=str(exc), is_error=True)
            project_id = ctx.project_id
            if args.project:
                project = await projects.find(db, args.project)
                if project is None:
                    return ToolResult(content=f"No project '{args.project}'.", is_error=True)
                project_id = project.id
            count = await db.scalar(select(func.count()).select_from(Automation))
            if (count or 0) >= MAX_SCHEDULES:
                return ToolResult(
                    content=f"There are {count} schedules already (the limit is "
                    f"{MAX_SCHEDULES}). Delete or change one instead.",
                    is_error=True,
                )
            try:
                fields = await settings_fields(db, args)
            except ValueError as exc:
                return ToolResult(content=str(exc), is_error=True)
            body = AutomationIn(
                name=args.name,
                prompt=args.prompt,
                schedule=schedule,
                project_id=project_id,
                **fields,
            )  # defaults: wait for approvals ("pause"), notify when the run decides to
            try:
                automation = await service.create(db, body, created_by="agent")
                await add_triggers(db, automation, args.triggers or [], tz)
            except AppError as exc:
                await db.rollback()
                return ToolResult(content=exc.message, is_error=True)
            events = await trigger_words(db, automation)
            await db.commit()
            paused = (await service.protections(db)).paused
        await service.notify_changed()
        note = " Note: the user has paused all schedules, so it will not run yet." * paused
        timing = next_times(schedule, tz) if schedule.kind != "manual" else "no fixed times"
        return ToolResult(
            content=f"Scheduled “{automation.name}” [{automation.id}]: {timing}{events}. "
            f"Each run is a new chat; the user is notified {NOTIFY_WORDS[automation.notify]} "
            f"and can change or stop it under Automations.{note}",
            data={"automation": {"id": str(automation.id), "name": automation.name}},
        )


# What update_schedule shares with create_schedule: in a request with both, it is
# described once, in create_schedule.
SHARED_FIELDS = frozenset({*SettingsIn.model_fields, "rrule", "at"})
SHARED_DEFS = ("TriggerSpec", "CheckIn")


def like_create_schedule(schema: dict[str, Any], null_clears: frozenset[str]) -> None:
    """Shorten update_schedule's schema (in place) where it says what create_schedule
    says: the shared fields and the trigger and check items keep their types and limits,
    their descriptions point to create_schedule."""
    for name, prop in schema["properties"].items():
        if name in SHARED_FIELDS and "description" in prop:
            clears = " Null: back to the default." if name in null_clears else ""
            prop["description"] = "As in create_schedule." + clears
    for name in SHARED_DEFS:
        item = schema.get("$defs", {}).get(name)
        if item is None:
            continue
        item["description"] = f"As in create_schedule ({name})."
        for prop in item["properties"].values():
            prop.pop("description", None)


class UpdateScheduleInput(SettingsIn):
    id: str = Field(description="The schedule's id (from list_schedules)")
    name: str | None = Field(None, min_length=1, max_length=120)
    prompt: str | None = Field(None, min_length=1, max_length=8000)
    rrule: str | None = Field(None, max_length=500, description=RRULE)
    at: datetime | None = Field(None, description=AT)
    enabled: bool | None = Field(None, description="false: switch it off without deleting it")
    triggers: list[TriggerSpec] | None = Field(
        None,
        max_length=10,
        description="Replaces its event triggers as a whole ([] removes them). A webhook "
        "stays as it is (its URL is set up elsewhere): delete_trigger removes it",
    )

    @model_validator(mode="after")
    def _something(self) -> "UpdateScheduleInput":
        if not self.model_fields_set - {"id"}:
            raise ValueError("say what to change")
        return self


class UpdateSchedule(Tool):
    name = "update_schedule"
    description = (
        "Change a scheduled prompt: its name, its prompt, when it runs (rrule and/or at "
        "replace the old timing as a whole), its settings (notify, tools, model, limits, "
        "retention, change check), or switch it off or on with `enabled`. Switching one "
        "off is the reversible way to stop it. Anything other than renaming or switching "
        "off is confirmed by the user every time. It cannot pause all schedules at once "
        "(the user does that) or let a schedule reach other people without asking (only "
        "the user can, on the Automations page). `triggers` replaces the events that start "
        "it."
    )
    capability = MANAGE
    Input = UpdateScheduleInput
    idempotent = False
    # null: back to the default (all tools, the automations model, the agent's limits...).
    null_clears = frozenset(
        {
            "tools",
            "model",
            "profile",
            "max_tool_calls",
            "max_minutes",
            "max_tokens",
            "max_cost",
            "retention_days",
            "change_check",
            "run_anyway_hours",
        }
    )

    def spec(self, offered: Collection[str] = ()) -> ToolSpec:
        spec = say_event_types_once(super().spec(offered), offered)
        if "create_schedule" in offered:
            like_create_schedule(spec.input_schema, self.null_clears)
        return spec

    def actions(self, args: UpdateScheduleInput, ctx: ToolContext) -> list[Action]:
        changed = args.model_fields_set - {"id"}
        if changed <= {"name"} or (changed <= {"name", "enabled"} and args.enabled is False):
            what = "Switch off a schedule" if args.enabled is False else "Rename a schedule"
            return [Action(capability=MANAGE, risk="moderate", summary=what)]
        parts = []
        if args.enabled:
            parts.append("switch it on")
        if args.rrule or args.at:
            start = f"{args.at:%Y-%m-%d %H:%M}" if args.at else None
            parts.append("new times: " + " from ".join(filter(None, [args.rrule, start])))
        parts += settings_words(args, creating=False)
        if args.triggers is not None:
            events = " / ".join(spec_words(t, wake=False) for t in args.triggers)
            parts.append(f"runs on: {events}" if events else "no event triggers")
        if args.prompt:
            parts.append(f"new prompt: {clip(args.prompt, 400)}")
        return [
            Action(
                capability=MANAGE,
                risk="dangerous",
                summary=f"Change a schedule ({'; '.join(parts)})",
                always_ask=ASK,
            )
        ]

    async def run(self, args: UpdateScheduleInput, ctx: ToolContext) -> ToolResult:
        automation_id = parse_id(args.id)
        async with get_sessionmaker()() as db:
            automation = await db.get(Automation, automation_id) if automation_id else None
            if automation is None:
                return ToolResult(content=f"No schedule with id {args.id}.", is_error=True)
            changed = args.model_fields_set - {"id"}
            if automation.kind == "script" and not (
                changed <= {"name", "enabled"} and args.enabled is not True
            ):
                # Its code, tools and switching it on go through the user's review
                # (update_script, the Automations page), never an approval card.
                return ToolResult(
                    content="This is a script: change it with update_script. Only the user "
                    "can switch a script on.",
                    is_error=True,
                )
            tz = await settings_service.user_timezone(db)
            changes: dict[str, object] = {
                k: getattr(args, k)
                for k in ("name", "prompt", "enabled")
                if getattr(args, k) is not None
            }
            if args.rrule is not None or args.at is not None:
                try:
                    # (Whether it has a change check, and so may run every minute,
                    # is checked with the change: service.update.)
                    changes["schedule"] = schedule_from(args.rrule, args.at, tz, every_minute=True)
                except ValidationError as exc:
                    return ToolResult(content=f"Invalid schedule: {problems(exc)}", is_error=True)
                except ValueError as exc:
                    return ToolResult(content=str(exc), is_error=True)
            try:
                changes |= await settings_fields(db, args)
            except ValueError as exc:
                return ToolResult(content=str(exc), is_error=True)
            try:
                await service.update(db, automation, AutomationPatch(**changes))  # type: ignore[arg-type]
                if args.triggers is not None:
                    await replace_triggers(db, automation, args.triggers, tz)
            except AppError as exc:
                await db.rollback()
                return ToolResult(content=exc.message, is_error=True)
            await db.commit()
            schedule = stored(automation.schedule)
            name, enabled = automation.name, automation.enabled
        await service.notify_changed()
        state = next_times(schedule, tz) if enabled else "switched off"
        return ToolResult(content=f"Updated “{name}”: {state}.")


class DeleteScheduleInput(BaseModel):
    id: str = Field(description="The schedule's id (from list_schedules)")


class DeleteSchedule(Tool):
    name = "delete_schedule"
    description = (
        "Delete a scheduled prompt for good, together with the chats of its past runs. "
        "Permanent: there is no trash for schedules. To stop one for now, use "
        "update_schedule with enabled=false instead."
    )
    capability = MANAGE
    Input = DeleteScheduleInput
    idempotent = False

    def actions(self, args: DeleteScheduleInput, ctx: ToolContext) -> list[Action]:
        return [Action(capability=MANAGE, risk="dangerous", summary="Delete a schedule for good")]

    async def run(self, args: DeleteScheduleInput, ctx: ToolContext) -> ToolResult:
        automation_id = parse_id(args.id)
        async with get_sessionmaker()() as db:
            automation = await db.get(Automation, automation_id) if automation_id else None
            if automation is None:
                return ToolResult(content=f"No schedule with id {args.id}.", is_error=True)
            if await service.active_run(db, automation.id) is not None:
                return ToolResult(
                    content="This schedule is running right now. Try again when its run "
                    "has finished, or switch it off with update_schedule.",
                    is_error=True,
                )
            name = automation.name
            # It stops at once; the worker then removes it with the chats of its runs.
            automation.enabled, automation.next_run_at = False, None
            await queue.enqueue(
                db,
                "automation.delete",
                {"automation_id": str(automation.id)},
                lane="background",
                dedupe_key=f"automation.delete:{automation.id}",
            )
            await db.commit()
        await service.notify_changed()
        return ToolResult(
            content=f"Deleted the schedule “{name}” for good: it no longer runs, and it and "
            "the chats of its past runs are being removed."
        )


SCHEDULE_TOOLS: list[Tool] = [
    ListSchedules(),
    ListScheduleRuns(),
    CreateSchedule(),
    UpdateSchedule(),
    DeleteSchedule(),
]
# Not for a run that was itself started by a schedule: schedules don't make schedules.
SCHEDULE_WRITE_TOOLS = {"create_schedule", "update_schedule", "delete_schedule"}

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

import json
import uuid
from collections.abc import Collection
from datetime import datetime
from typing import Any, Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field, ValidationError, model_validator
from sqlalchemy import func, or_, select

from app.core.db import get_sessionmaker
from app.core.errors import AppError
from app.features.automations import service
from app.features.automations.models import Automation
from app.features.automations.schedule import (
    MIN_GAP,
    MIN_GAP_CHECKED,
    Schedule,
    describe,
    floor,
    stored,
    upcoming,
)
from app.features.automations.schemas import (
    DEFAULT_MAX_RUNTIME_S,
    DEFAULT_MAX_TOOL_CALLS,
    MAX_TOKEN_CAP,
    MIN_TOKEN_CAP,
    AutomationIn,
    AutomationPatch,
    ChangeCheck,
    RunUsage,
)
from app.features.profiles.models import AgentProfile
from app.features.projects import service as projects
from app.features.providers.models import Model
from app.features.runs.models import Run
from app.features.settings import service as settings_service
from app.features.tasks.models import Project
from app.features.triggers import service as trigger_service
from app.features.triggers.models import Trigger
from app.jobs import queue
from app.policy.models import Action
from app.providers.base import ToolSpec
from app.tools.base import Tool, ToolContext, ToolResult
from app.tools.builtin.triggers import TriggerSpec, say_event_types_once, spec_words
from app.tools.untrusted import untrusted

READ = "automation.read"
MANAGE = "automation.manage"
MAX_SCHEDULES = 50  # how many may exist at once before the tool refuses to add more
RRULE = (
    "Repeat rule (RFC 5545), e.g. FREQ=DAILY;BYHOUR=7;BYMINUTE=0 or "
    "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=7;BYMINUTE=0 or FREQ=HOURLY;INTERVAL=2. Times "
    "are in the user's time zone. At most every 5 minutes (every minute with a change check)"
)
AT = (
    "Local date and time in the user's time zone, e.g. 2026-11-12T07:00. Alone: run once, "
    "then. With rrule: when the rule starts (and its time of day, unless the rule has BYHOUR)"
)
ASK = "a prompt that will run by itself, on a schedule"
NOTIFY = (
    "When the user is notified: agent_decides (only when the run calls send_notification, "
    "or keeps failing; the default), always (every answer), on_failure, never"
)
NOTIFY_WORDS = {
    "agent_decides": "when the run decides to",
    "always": "every result",
    "on_failure": "only failures",
    "never": "never",
}
TOOLS = (
    "The tools its runs may use, by name (e.g. list_events, create_event, "
    "send_notification, update_automation_state). Propose the fewest that do the job; "
    "the user confirms the list"
)
CHECK = (
    "Optional change check: read-only tool calls ({tool, args}) the server makes before "
    "each scheduled run; when their results are the same as at the last successful run, "
    "the run is skipped. In args, `{today}` is replaced by the user's date (YYYY-MM-DD) "
    "when the check runs"
)
TRIGGERS = (
    "Events that start a run (besides or instead of the times). With triggers alone (no "
    "rrule or at) it runs only on its events. A run an event started gets the event as data"
)
PROFILE = (
    "An agent profile (its name, as in Settings > Agent profiles) whose permissions its "
    "runs get, e.g. one that lets them delete calendar events without asking; by default "
    "the default agent's"
)


class CheckIn(BaseModel):
    tool: str = Field(min_length=1, max_length=100, description="A read-only tool's name")
    args: dict[str, Any] = Field(default_factory=dict, description="Its arguments")


class SettingsIn(BaseModel):
    """The per-automation settings create_schedule and update_schedule share."""

    notify: Literal["agent_decides", "always", "on_failure", "never"] | None = Field(
        None, description=NOTIFY
    )
    tools: list[str] | None = Field(None, max_length=60, description=TOOLS)
    model: str | None = Field(
        None,
        max_length=200,
        description="A model's name (as in Settings > Providers & Models) for its runs; "
        "by default the model set for automations in Settings",
    )
    profile: str | None = Field(None, max_length=100, description=PROFILE)
    max_tool_calls: int | None = Field(
        None,
        ge=1,
        le=500,
        description="Stop a run after this many tool calls (default "
        f"{DEFAULT_MAX_TOOL_CALLS}); a run that reaches it fails",
    )
    max_minutes: int | None = Field(
        None,
        ge=1,
        le=24 * 60,
        description="Stop a run after this many minutes (default "
        f"{DEFAULT_MAX_RUNTIME_S // 60}); a run that reaches it fails",
    )
    max_tokens: int | None = Field(
        None,
        ge=MIN_TOKEN_CAP,
        le=MAX_TOKEN_CAP,
        description="Stop a run when it has used this many tokens (input, cached included, "
        "plus output; sub-agents included); a run that reaches it fails. By default no cap",
    )
    max_cost: float | None = Field(
        None,
        gt=0,
        le=1000,
        description="The same for its cost in USD, where the model's price is known",
    )
    retention_days: int | None = Field(
        None,
        ge=1,
        le=3650,
        description="Delete the runs' chats this many days after each run (e.g. 7 when "
        "they see customer data); by default they are kept",
    )
    change_check: list[CheckIn] | None = Field(None, max_length=5, description=CHECK)
    run_anyway_hours: int | None = Field(
        None,
        ge=1,
        le=24 * 30,
        description="With a change check: run anyway when the last successful run is "
        "this many hours old",
    )


def usage_words(used: RunUsage) -> str:
    """A run's usage in a few words (list_schedules): "41,200 tokens (36,000 cached), $0.03"."""
    if not used.tokens:
        return ""
    words = f"{used.tokens:,} tokens"
    if used.cached_tokens:
        words += f" ({used.cached_tokens:,} cached)"
    if used.cost_usd is not None:
        words += f", ${used.cost_usd:.4f}"
        if used.cost_unknown:
            words += " (part of it has no known price)"
    elif used.api_equivalent_cost_usd:
        words += f", subscription (about ${used.api_equivalent_cost_usd:.2f} on the API)"
    elif used.cost_unknown:
        words += ", cost unknown"
    return words


def _settings_words(args: SettingsIn, *, creating: bool) -> list[str]:
    """The settings in the words of the approval request: every one that is given, also
    when it is cleared, and for a new schedule also what it gets by default."""
    given = args.model_fields_set
    shown = set(SettingsIn.model_fields) if creating else given
    words = []
    if "notify" in shown and (args.notify or creating):
        words.append(f"notify: {NOTIFY_WORDS[args.notify or 'agent_decides']}")
    if "tools" in shown:
        tools = "all" if args.tools is None else (", ".join(args.tools) or "none")
        words.append(f"tools: {tools}")
    if "model" in shown:
        words.append(f"model: {args.model or 'default'}")
    if "profile" in given:
        words.append(f"profile: {args.profile or 'the default agent'}")
    if "max_tool_calls" in shown:
        calls = args.max_tool_calls
        if creating and "max_tool_calls" not in given:
            calls = DEFAULT_MAX_TOOL_CALLS
        words.append(f"at most {calls} tool calls" if calls else "tool calls: the agent's limit")
    if "max_minutes" in shown:
        minutes = args.max_minutes
        if creating and "max_minutes" not in given:
            minutes = DEFAULT_MAX_RUNTIME_S // 60
        words.append(f"at most {minutes} min" if minutes else "time: the agent's limit")
    if "max_tokens" in given:
        tokens = args.max_tokens
        words.append(f"at most {tokens:,} tokens" if tokens else "tokens: no cap")
    if "max_cost" in given:
        cost = args.max_cost
        words.append(f"at most ${cost:.2f}" if cost else "cost: no cap")
    if "retention_days" in shown:
        days = args.retention_days
        words.append(f"chats kept {days} days" if days else "chats kept forever")
    if "change_check" in shown:
        checks = ", ".join(
            f"{c.tool} {json.dumps(c.args, ensure_ascii=False)}" if c.args else c.tool
            for c in args.change_check or []
        )
        words.append(f"change check: {checks}" if checks else "no change check")
    if "run_anyway_hours" in shown and (args.change_check or not creating):
        hours = args.run_anyway_hours
        words.append(f"run anyway every {hours} h" if hours else "no run anyway")
    return words


async def _known_tools(db: Any) -> set[str]:
    # Imported here: the registry imports this module.
    from app.tools import mcp_tool, registry

    refs, _ = await mcp_tool.snapshot(db)
    return {t.name for t in registry.all_tools()} | {
        t.name for t in await mcp_tool.for_run(db, refs)
    }


async def _settings_fields(db: Any, args: SettingsIn) -> dict[str, Any]:
    """The automation fields these settings set. Raises ValueError for unknown names."""
    fields: dict[str, Any] = {}
    set_ = args.model_fields_set
    if args.notify is not None:
        fields["notify"] = args.notify
    if args.tools is not None or args.change_check:
        known = await _known_tools(db)
        named = [*(args.tools or []), *(c.tool for c in args.change_check or [])]
        unknown = sorted({n for n in named if n not in known})
        if unknown:
            raise ValueError(f"Unknown tools: {', '.join(unknown)}.")
    if "tools" in set_:
        fields["tool_allowlist"] = args.tools
    if "model" in set_:
        fields["model_id"] = await _model_id(db, args.model) if args.model else None
    if "profile" in set_:
        fields["profile_id"] = await _profile_id(db, args.profile) if args.profile else None
    if "max_tool_calls" in set_:  # None: the agent's own limit
        fields["max_tool_calls"] = args.max_tool_calls
    if "max_minutes" in set_:
        fields["max_runtime_s"] = args.max_minutes * 60 if args.max_minutes else None
    if "max_tokens" in set_:
        fields["max_tokens"] = args.max_tokens
    if "max_cost" in set_:
        fields["max_cost_usd"] = args.max_cost
    if "retention_days" in set_:
        fields["chat_retention_days"] = args.retention_days
    if "change_check" in set_:
        fields["change_check"] = (
            [ChangeCheck(tool=c.tool, args=c.args) for c in args.change_check]
            if args.change_check
            else None
        )
    if "run_anyway_hours" in set_:
        fields["run_anyway_hours"] = args.run_anyway_hours
    return fields


async def _model_id(db: Any, name: str) -> uuid.UUID:
    wanted = name.strip()
    same = [func.lower(Model.display_name) == wanted.lower()]
    same.append(func.lower(Model.model_key) == wanted.lower())
    if (match := _id(wanted)) is not None:
        same.append(Model.id == match)
    model = await db.scalar(select(Model).where(Model.enabled, or_(*same)).limit(1))
    if model is None:
        raise ValueError(f"No model '{name}' (see Settings > Providers & Models).")
    return model.id  # type: ignore[no-any-return]


async def _profile_id(db: Any, name: str) -> uuid.UUID:
    wanted = name.strip()
    same = [func.lower(AgentProfile.name) == wanted.lower()]
    if (match := _id(wanted)) is not None:
        same.append(AgentProfile.id == match)
    profile = await db.scalar(select(AgentProfile).where(or_(*same)).limit(1))
    if profile is None:
        raise ValueError(f"No agent profile '{name}' (see Settings > Agent profiles).")
    return profile.id  # type: ignore[no-any-return]


def _problems(exc: ValidationError) -> str:
    return "; ".join(str(e["msg"]).removeprefix("Value error, ") for e in exc.errors())


def _schedule(
    rrule: str | None, at: datetime | None, tz: str, *, every_minute: bool = False
) -> Schedule:
    """Raises ValidationError (a bad rule, too often) or ValueError (no time of day).
    `every_minute`: it may run that often (it has a change check)."""
    with floor(MIN_GAP_CHECKED if every_minute else MIN_GAP):
        return _new_schedule(rrule, at, tz)


def _new_schedule(rrule: str | None, at: datetime | None, tz: str) -> Schedule:
    if at is not None and at.tzinfo is None:
        at = at.replace(tzinfo=ZoneInfo(tz))
    if rrule is None:
        return Schedule(kind="once", at=at, tz=tz)
    rule = rrule.upper()
    timed = "BYHOUR=" in rule or "FREQ=HOURLY" in rule or "FREQ=MINUTELY" in rule
    if at is None and not timed:
        raise ValueError(
            "Say at what time it runs: add BYHOUR and BYMINUTE to the rule, or give `at`."
        )
    return Schedule(kind="rrule", rrule=rrule, at=at, tz=tz)


def _when(schedule: Schedule, tz: str, count: int = 3) -> str:
    """ "Every weekday at 07:00 (Europe/Oslo); next: Wed 11 Nov 07:00, ..."."""
    zone = ZoneInfo(tz)
    runs = [t.astimezone(zone) for t in upcoming(schedule, datetime.now(zone), count)]
    text = f"{describe(schedule)} ({schedule.tz})"
    if schedule.kind != "once" and runs:
        text += "; next: " + ", ".join(f"{r:%a} {r.day} {r:%b %H:%M}" for r in runs)
    return text


def _short(text: str, limit: int) -> str:
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _id(value: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(value.strip())
    except ValueError:
        return None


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
                facts.append(f"failed {a.failure_streak}x in a row: {_short(a.last_error, 120)}")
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
                + f"\n    Prompt: {_short(a.prompt, 300)}"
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
        automation_id = _id(args.id)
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
                lines.append(f"  Error: {_short(error, OUTCOME_CHARS)}")
            answer = str((run.totals or {}).get("text") or "").strip()
            if args.answers and answer:
                lines.append("  Answer: " + _clip_answer(answer, ANSWER_CHARS))
            elif run.outcome_line or answer:
                lines.append(f"  Outcome: {_short(run.outcome_line or answer, OUTCOME_CHARS)}")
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
        words = _settings_words(args, creating=True)
        settings = f" ({'; '.join(words)})" if words else ""
        head = f"Schedule “{args.name}”, {when}{settings}: "
        return [
            Action(
                capability=MANAGE,
                risk="dangerous",
                summary=head + _short(args.prompt, max(100, 500 - len(head))),
                always_ask=ASK,
            )
        ]

    async def run(self, args: CreateScheduleInput, ctx: ToolContext) -> ToolResult:
        async with get_sessionmaker()() as db:
            tz = await settings_service.user_timezone(db)
            try:
                schedule = (
                    _schedule(args.rrule, args.at, tz, every_minute=bool(args.change_check))
                    if args.rrule or args.at
                    else Schedule(kind="manual", tz=tz)  # only on its events
                )
            except ValidationError as exc:
                return ToolResult(content=f"Invalid schedule: {_problems(exc)}", is_error=True)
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
                fields = await _settings_fields(db, args)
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
                await _add_triggers(db, automation, args.triggers or [], tz)
            except AppError as exc:
                await db.rollback()
                return ToolResult(content=exc.message, is_error=True)
            events = await _trigger_words(db, automation)
            await db.commit()
            paused = (await service.protections(db)).paused
        await service.notify_changed()
        note = " Note: the user has paused all schedules, so it will not run yet." * paused
        timing = _when(schedule, tz) if schedule.kind != "manual" else "no fixed times"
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
        parts += _settings_words(args, creating=False)
        if args.triggers is not None:
            events = " / ".join(spec_words(t, wake=False) for t in args.triggers)
            parts.append(f"runs on: {events}" if events else "no event triggers")
        if args.prompt:
            parts.append(f"new prompt: {_short(args.prompt, 400)}")
        return [
            Action(
                capability=MANAGE,
                risk="dangerous",
                summary=f"Change a schedule ({'; '.join(parts)})",
                always_ask=ASK,
            )
        ]

    async def run(self, args: UpdateScheduleInput, ctx: ToolContext) -> ToolResult:
        automation_id = _id(args.id)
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
                    changes["schedule"] = _schedule(args.rrule, args.at, tz, every_minute=True)
                except ValidationError as exc:
                    return ToolResult(content=f"Invalid schedule: {_problems(exc)}", is_error=True)
                except ValueError as exc:
                    return ToolResult(content=str(exc), is_error=True)
            try:
                changes |= await _settings_fields(db, args)
            except ValueError as exc:
                return ToolResult(content=str(exc), is_error=True)
            try:
                await service.update(db, automation, AutomationPatch(**changes))  # type: ignore[arg-type]
                if args.triggers is not None:
                    await _replace_triggers(db, automation, args.triggers, tz)
            except AppError as exc:
                await db.rollback()
                return ToolResult(content=exc.message, is_error=True)
            await db.commit()
            schedule = stored(automation.schedule)
            name, enabled = automation.name, automation.enabled
        await service.notify_changed()
        state = _when(schedule, tz) if enabled else "switched off"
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
        automation_id = _id(args.id)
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


async def _add_triggers(db: Any, automation: Automation, specs: list[TriggerSpec], tz: str) -> None:
    """The automation's event triggers (part of the caller's change; AppError for a bad
    one). A webhook's secret is never shown to the model: the user makes one on the
    Automations page."""
    for spec in specs:
        expires = spec.expires_at
        if expires is not None and expires.tzinfo is None:
            expires = expires.replace(tzinfo=ZoneInfo(tz))
        await trigger_service.create_for_automation(
            db,
            automation,
            event_type=spec.event,
            filter_=spec.filter,
            once=bool(spec.once),
            expires_at=expires,
            debounce_s=spec.debounce_s,
            max_per_hour=spec.max_per_hour,
            note=spec.note,
        )


async def _replace_triggers(
    db: Any, automation: Automation, specs: list[TriggerSpec], tz: str
) -> None:
    """Its event triggers become these (a webhook stays). Part of the caller's change."""
    current = await db.scalars(select(Trigger).where(Trigger.automation_id == automation.id))
    for trigger in list(current):
        if trigger.event_type != trigger_service.WEBHOOK:
            await trigger_service.remove(db, trigger)
    kept = [s for s in specs if s.event != trigger_service.WEBHOOK]
    await _add_triggers(db, automation, kept, tz)


async def _trigger_words(db: Any, automation: Automation) -> str:
    rows = list(await db.scalars(select(Trigger).where(Trigger.automation_id == automation.id)))
    if not rows:
        return ""
    words = "; ".join(trigger_service.describe(t) for t in rows)
    hook = next((t for t in rows if t.event_type == trigger_service.WEBHOOK), None)
    url = (
        f" (webhook URL {trigger_service.webhook_url(hook)}; the user gets its secret on "
        "the Automations page with New secret)"
        if hook
        else ""
    )
    return f"; runs on {words}{url}"

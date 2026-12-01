"""What the schedule tools (tools/builtin/schedules.py) share: the settings an automation
takes, how they read back to the model, and turning names into ids."""

import json
import uuid
from datetime import datetime
from typing import Any, Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import func, or_, select

from app.features.automations.models import Automation
from app.features.automations.schedule import (
    MIN_GAP,
    MIN_GAP_CHECKED,
    Schedule,
    describe,
    floor,
    upcoming,
)
from app.features.automations.schemas import (
    DEFAULT_MAX_RUNTIME_S,
    DEFAULT_MAX_TOOL_CALLS,
    MAX_TOKEN_CAP,
    MIN_TOKEN_CAP,
    ChangeCheck,
    RunUsage,
)
from app.features.profiles.models import AgentProfile
from app.features.providers.models import Model
from app.features.triggers import service as trigger_service
from app.features.triggers.models import Trigger
from app.tools.builtin.triggers import TriggerSpec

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


def settings_words(args: SettingsIn, *, creating: bool) -> list[str]:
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


async def settings_fields(db: Any, args: SettingsIn) -> dict[str, Any]:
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
    if (match := parse_id(wanted)) is not None:
        same.append(Model.id == match)
    model = await db.scalar(select(Model).where(Model.enabled, or_(*same)).limit(1))
    if model is None:
        raise ValueError(f"No model '{name}' (see Settings > Providers & Models).")
    return model.id  # type: ignore[no-any-return]


async def _profile_id(db: Any, name: str) -> uuid.UUID:
    wanted = name.strip()
    same = [func.lower(AgentProfile.name) == wanted.lower()]
    if (match := parse_id(wanted)) is not None:
        same.append(AgentProfile.id == match)
    profile = await db.scalar(select(AgentProfile).where(or_(*same)).limit(1))
    if profile is None:
        raise ValueError(f"No agent profile '{name}' (see Settings > Agent profiles).")
    return profile.id  # type: ignore[no-any-return]


def problems(exc: ValidationError) -> str:
    return "; ".join(str(e["msg"]).removeprefix("Value error, ") for e in exc.errors())


def schedule_from(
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


def next_times(schedule: Schedule, tz: str, count: int = 3) -> str:
    """ "Every weekday at 07:00 (Europe/Oslo); next: Wed 11 Nov 07:00, ..."."""
    zone = ZoneInfo(tz)
    runs = [t.astimezone(zone) for t in upcoming(schedule, datetime.now(zone), count)]
    text = f"{describe(schedule)} ({schedule.tz})"
    if schedule.kind != "once" and runs:
        text += "; next: " + ", ".join(f"{r:%a} {r.day} {r:%b %H:%M}" for r in runs)
    return text


def clip(text: str, limit: int) -> str:
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def parse_id(value: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(value.strip())
    except ValueError:
        return None


async def add_triggers(db: Any, automation: Automation, specs: list[TriggerSpec], tz: str) -> None:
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


async def replace_triggers(
    db: Any, automation: Automation, specs: list[TriggerSpec], tz: str
) -> None:
    """Its event triggers become these (a webhook stays). Part of the caller's change."""
    current = await db.scalars(select(Trigger).where(Trigger.automation_id == automation.id))
    for trigger in list(current):
        if trigger.event_type != trigger_service.WEBHOOK:
            await trigger_service.remove(db, trigger)
    kept = [s for s in specs if s.event != trigger_service.WEBHOOK]
    await add_triggers(db, automation, kept, tz)


async def trigger_words(db: Any, automation: Automation) -> str:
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

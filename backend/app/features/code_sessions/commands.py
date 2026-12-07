"""Claude Code commands from Anemo (docs/specs/45-code-commands.md §1).

Only commands that make no model call and change nothing run: `/usage`, `/context` and
`/mcp` (schemas.COMMANDS; Anemo Desktop checks the same list). The computer runs `claude
-p /<name> --output-format json --no-session-persistence` (for `/context` of a job: with
`--resume <session> --fork-session`, which leaves the job's transcript as it was) and
answers its text: the relay action `code_command`, Anemo Desktop 1.11.0 (`code.commands`).

`/usage` is also read (`parse_usage`): its windows become the computer's usage (usage.py,
the Code page's meter) and its "What's contributing" blocks a short list.
"""

import logging
import re
import uuid
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError, Conflict
from app.events import bus
from app.features.code_sessions import control, limits, service, usage
from app.features.code_sessions.models import CodeEngine, CodeJob
from app.features.code_sessions.parse import RateLimit, UsageWindow
from app.features.code_sessions.schemas import (
    AGY_COMMANDS,
    COMMANDS,
    OPENCODE_COMMANDS,
    CodeCommand,
    CodeCommandOut,
    CodeContributingOut,
)
from app.features.settings import service as settings_service

log = logging.getLogger(__name__)

# The computer gives Claude Code 30 s; this leaves time for the answer to travel.
COMMAND_TIMEOUT_S = 40.0
MAX_TEXT = 100_000
MAX_BLOCKS = 6
MAX_LINES = 12


class CommandsUnsupported(Conflict):
    code = "commands_unsupported"


class NoComputer(Conflict):
    code = "no_computer"


class CommandNeedsJob(AppError):
    status_code = 422
    code = "command_job"


# -- reading /usage --------------------------------------------------------------------------

# "Current session: 25% used · resets Dec 3, 12am (Europe/Berlin)"
_WINDOW = re.compile(
    r"^Current (?P<what>session|week \((?P<which>[^)]{1,40})\))\s*:\s*"
    r"(?P<pct>\d{1,3}(?:\.\d+)?)\s*%\s*used(?P<rest>.*)$",
    re.IGNORECASE,
)
_CONTRIBUTING = re.compile(r"^What.s contributing", re.IGNORECASE)
_SPACES = re.compile(r"\s{2,}")


def _window_name(what: str, which: str | None) -> str:
    """Claude Code's names for the windows (as its rate_limit_event says them)."""
    if what.lower() == "session":
        return "five_hour"
    family = (which or "").strip().lower()
    if family in ("all models", "all"):
        return "seven_day"
    slug = re.sub(r"[^a-z0-9]+", "_", family).strip("_")[:24]
    return f"seven_day_{slug}" if slug else "seven_day"


def parse_usage(
    text: str, now: datetime, fallback_zone: ZoneInfo
) -> tuple[RateLimit | None, list[CodeContributingOut]]:
    """The windows /usage printed (None when it printed none that read) and its "What's
    contributing" blocks (a title such as "Last 24h · 798 requests · 3 sessions" and the
    lines under it)."""
    windows: list[UsageWindow] = []
    blocks: list[CodeContributingOut] = []
    contributing = False
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        if _CONTRIBUTING.match(line):
            contributing = True
            continue
        if contributing:
            if line.lower().startswith("approximate"):
                continue  # "Approximate · sessions on this machine only · shares overlap"
            if not raw[:1].isspace():
                if len(blocks) < MAX_BLOCKS:
                    blocks.append(CodeContributingOut(title=line[:200], lines=[]))
            elif blocks and len(blocks[-1].lines) < MAX_LINES:
                blocks[-1].lines.append(_SPACES.sub(" ", line)[:300])
            continue
        found = _WINDOW.match(line)
        if found is None:
            continue
        name = _window_name(found.group("what"), found.group("which"))
        if any(w.name == name for w in windows):
            continue
        utilization = min(float(found.group("pct")), 999.0) / 100
        windows.append(
            UsageWindow(
                name=name,
                utilization=utilization,
                resets_at=limits.reset_from_text(found.group("rest"), now, fallback_zone),
                status="rejected" if utilization >= 1 else "allowed",
            )
        )
    if not windows:
        return None, blocks
    # The window that decides: the fullest one (as a rate_limit_event names it).
    deciding = max(windows, key=lambda w: w.utilization or 0)
    limit = RateLimit(
        status=deciding.status,
        limit_type=deciding.name,
        resets_at=deciding.resets_at,
        windows=windows,
    )
    return limit, blocks


# -- running one -----------------------------------------------------------------------------


async def _default_computer(db: AsyncSession, engine: CodeEngine = "claude") -> uuid.UUID:
    """The computer a command runs on when none is named: the one that can, or of several
    the one whose job started last."""
    able = [
        d
        for d in await control.devices(db)
        if d.start
        and d.commands
        and (
            engine == "claude"
            or (
                d.engines_known
                and engine in d.engines
                and (engine != "opencode" or d.opencode_supported)
            )
        )
    ]
    if not able:
        if engine == "opencode":
            raise NoComputer(
                "No computer can run OpenCode commands now: one needs Anemo Desktop 1.13.0 "
                "with OpenCode CLI (opencode) installed, online, and job starting enabled."
            )
        if engine == "antigravity":
            raise NoComputer(
                "No computer can run Antigravity commands now: one needs Anemo Desktop 1.12.0 "
                "with Antigravity CLI (agy) installed, online, and job starting enabled."
            )
        raise NoComputer(
            "No computer can run Claude Code commands now: one needs Anemo Desktop 1.11.0, "
            "online, with “Let Anemo start Claude Code jobs” on."
        )
    if len(able) == 1:
        return able[0].id
    ids = [d.id for d in able]
    newest = await db.scalar(
        select(CodeJob.device_id)
        .where(CodeJob.device_id.in_(ids), CodeJob.engine == engine)
        .order_by(CodeJob.started_at.desc())
        .limit(1)
    )
    return newest or ids[0]


async def run(
    db: AsyncSession,
    command: CodeCommand,
    *,
    engine: CodeEngine = "claude",
    device_id: uuid.UUID | None = None,
    job_id: uuid.UUID | None = None,
) -> CodeCommandOut:
    """Run an allowlisted command on a computer and answer its text."""
    allowed_by_engine: dict[CodeEngine, tuple[str, ...]] = {
        "claude": COMMANDS,
        "antigravity": AGY_COMMANDS,
        "opencode": OPENCODE_COMMANDS,
    }
    labels: dict[CodeEngine, str] = {
        "claude": "Claude Code",
        "antigravity": "Antigravity",
        "opencode": "OpenCode",
    }
    if command not in allowed_by_engine[engine]:
        raise CommandNeedsJob(f"/{command} is not available for {labels[engine]}.")
    job: CodeJob | None = None
    if job_id is not None:
        if engine != "claude" or command != "context":
            raise CommandNeedsJob("Only Claude Code /context runs against a job.")
        job = await service.get(db, job_id)
        if not job.session_id:
            raise control.NoSession("This job has no session yet.")
        device_id = job.device_id
    if device_id is None:
        device_id = await _default_computer(db, engine)
    device, offer = await control.checked_computer(db, device_id, need="start")
    if "code.commands" not in offer.capabilities:
        raise CommandsUnsupported(
            f"Anemo Desktop on “{device.name}” can't run commands yet: update it "
            "to 1.11.0 or later."
        )
    control.check_engine(device, offer, engine)
    fields: dict[str, str] = {"command": command}
    if engine != "claude":
        fields["engine"] = engine
    if job is not None and job.session_id:
        fields["job_id"] = job.job_key
        fields["session"] = job.session_id
    zone = limits.zone(await settings_service.user_timezone(db))
    device_name = device.name
    await db.close()  # nothing is held while the computer answers
    state = await control.send_command(device, "code_command", fields, COMMAND_TIMEOUT_S)
    text = str(state.get("text") or "")[:MAX_TEXT]
    log.info(
        "code command run",
        extra={"ctx": {"device_id": str(device_id), "command": command, "engine": engine}},
    )
    out = CodeCommandOut(
        command=command, engine=engine, device_id=device_id, device_name=device_name, text=text
    )
    if command != "usage":
        return out
    if engine == "antigravity":
        from app.features.code_sessions import parse_agy

        limit = parse_agy.parse_agy_usage(text)
        blocks: list[CodeContributingOut] = []
    else:
        limit, blocks = parse_usage(text, datetime.now(UTC), zone)
    out.contributing = blocks
    if limit is not None:
        if await usage.keep(db, device_id, limit, observed=datetime.now(UTC), engine=engine):
            await db.commit()
            await bus.publish_global("code.usage", {"device_id": str(device_id), "engine": engine})
        found = [
            u
            for u in (await usage.list_usage(db)).usage
            if u.device_id == device_id and u.engine == engine
        ]
        out.usage = found[0] if found else None
    return out

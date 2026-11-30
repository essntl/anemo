"""When Day plan's timed steps happen (docs/specs/31-day-plan.md): pure functions,
no IO, so the rules are easy to test.

  planning_time()  the morning "Plan your day" of a day, if that weekday is on
  midpoint()       the midday check-in: halfway between the start of the plan's first
                   timed task and the end of its last
  streaks()        planning streaks that count only the days that are switched on
"""

from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from app.features.settings.sections import DayPlanSettings

# A timed task without an end counts as this long (for the midpoint and the timeline).
DEFAULT_BLOCK = timedelta(minutes=30)
# A step that is later than this (the app was off at the time) is skipped.
GRACE = timedelta(hours=1)


def hhmm(value: str) -> time:
    hours, minutes = value.split(":")
    return time(int(hours), int(minutes))


def at(day: date, moment: time, tz: str) -> datetime:
    """A local wall-clock time of a day, as a UTC instant."""
    return datetime.combine(day, moment, ZoneInfo(tz)).astimezone(UTC)


def local_day(now: datetime, tz: str) -> date:
    return now.astimezone(ZoneInfo(tz)).date()


@dataclass(frozen=True)
class Change:
    """A one-off change of the planning times (a date override, models.DayPlanOverride):
    from `start` to `end`, both included; `time` None means skip those days."""

    start: date
    end: date
    time: time | None


def change_for(day: date, changes: Sequence[Change]) -> Change | None:
    """The change that covers `day`. Changes don't overlap (the API refuses that); should
    two ever do, the one listed last (the newest) wins."""
    found = [c for c in changes if c.start <= day <= c.end]
    return found[-1] if found else None


def day_on(settings: DayPlanSettings, day: date, changes: Sequence[Change] = ()) -> bool:
    """Whether `day` gets a morning prompt and counts for the streak: its weekday's switch,
    unless a change covers it (another time turns it on, a skip turns it off)."""
    if not settings.enabled:
        return False
    change = change_for(day, changes)
    if change is not None:
        return change.time is not None
    return settings.days[day.weekday()].on


def planning_time(
    settings: DayPlanSettings, day: date, tz: str, changes: Sequence[Change] = ()
) -> datetime | None:
    """When the morning notification of `day` goes (the change of that date first, then
    the weekly time); None when the feature or that day is off."""
    if not day_on(settings, day, changes):
        return None
    change = change_for(day, changes)
    moment = change.time if change and change.time else hhmm(settings.days[day.weekday()].time)
    return at(day, moment, tz)


NEXT_PROMPT_DAYS = 120  # how far ahead the next prompt is looked for


def next_prompt(
    settings: DayPlanSettings,
    changes: Sequence[Change],
    now: datetime,
    tz: str,
    *,
    today_planned: bool = False,
) -> datetime | None:
    """The next morning prompt from `now` on: today's while its time is still ahead (and
    today isn't planned yet), else the next day that has one."""
    today = local_day(now, tz)
    for offset in range(NEXT_PROMPT_DAYS):
        day = today + timedelta(days=offset)
        moment = planning_time(settings, day, tz, changes)
        if moment is None or (offset == 0 and (today_planned or moment <= now)):
            continue
        return moment
    return None


def log_time(settings: DayPlanSettings, day: date, tz: str) -> datetime | None:
    return at(day, hhmm(settings.log_time), tz) if settings.enabled else None


def weekly_time(settings: DayPlanSettings, day: date, tz: str) -> datetime | None:
    """The weekly summary's time, when `day` is a Sunday and it is on."""
    if not (settings.enabled and settings.weekly and day.weekday() == 6):
        return None
    return at(day, hhmm(settings.weekly_time), tz)


@dataclass(frozen=True)
class Block:
    """A timed task of a plan, by its local times."""

    start: time
    end: time | None


def block_end(block: Block) -> time:
    if block.end is not None:
        return block.end
    moment = datetime.combine(date(2000, 1, 1), block.start) + DEFAULT_BLOCK
    return moment.time() if moment.date() == date(2000, 1, 1) else time(23, 59)


def midpoint(day: date, blocks: Iterable[Block], tz: str) -> datetime | None:
    """Halfway between the start of the first timed task and the end of the last one;
    None without timed tasks. Computed from the plan as it is now, so a re-plan moves it."""
    found = list(blocks)
    if not found:
        return None
    first = min(at(day, b.start, tz) for b in found)
    last = max(at(day, block_end(b), tz) for b in found)
    return first + (last - first) / 2


def due(moment: datetime | None, now: datetime) -> bool:
    """A step whose time has come and is not over an hour late."""
    return moment is not None and moment <= now < moment + GRACE


def streaks(
    planned: set[date], is_on: Callable[[date], bool], today: date, since: date | None
) -> tuple[int, int]:
    """(current, longest) planning streaks. A planned day always counts, also one planned
    by hand on a day that is off (a bonus day). A day that is on and wasn't planned breaks
    the streak; a day that is off (its weekday, or skipped by a change) never does. Today,
    still unplanned, doesn't break the current streak either. `since`: the first planned day."""
    if since is None:
        return 0, 0
    longest = run = 0
    day = since
    while day <= today:
        if day in planned:
            run += 1
            longest = max(longest, run)
        elif is_on(day) and day != today:
            run = 0
        day += timedelta(days=1)
    return run, longest

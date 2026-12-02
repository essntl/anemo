"""Reading and writing iCalendar (RFC 5545) for calendar subscriptions and the published
feed (docs/specs/35-calendar-subscriptions.md).

Only what calendars send for events: VEVENT with UID, SUMMARY, DESCRIPTION, LOCATION,
DTSTART/DTEND (or DURATION) as UTC, floating, TZID or all-day (VALUE=DATE), RRULE, EXDATE,
RECURRENCE-ID (a changed occurrence) and STATUS:CANCELLED. Time zones are IANA names
(Google, iCloud) or Windows names (Outlook, Teams), mapped for the common ones; an unknown
zone counts as the calendar's own zone (X-WR-TIMEZONE), else UTC. Pure: no IO.
"""

import re
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

# Outlook and Teams name zones the Windows way. The common ones; the rest fall back.
WINDOWS_ZONES = {
    "W. Europe Standard Time": "Europe/Berlin",
    "Central Europe Standard Time": "Europe/Budapest",
    "Romance Standard Time": "Europe/Paris",
    "Central European Standard Time": "Europe/Warsaw",
    "GMT Standard Time": "Europe/London",
    "Greenwich Standard Time": "Atlantic/Reykjavik",
    "FLE Standard Time": "Europe/Kyiv",
    "E. Europe Standard Time": "Europe/Chisinau",
    "Russian Standard Time": "Europe/Moscow",
    "GTB Standard Time": "Europe/Bucharest",
    "Eastern Standard Time": "America/New_York",
    "Central Standard Time": "America/Chicago",
    "Mountain Standard Time": "America/Denver",
    "Pacific Standard Time": "America/Los_Angeles",
    "UTC": "UTC",
    "Coordinated Universal Time": "UTC",
    "India Standard Time": "Asia/Kolkata",
    "China Standard Time": "Asia/Shanghai",
    "Tokyo Standard Time": "Asia/Tokyo",
    "AUS Eastern Standard Time": "Australia/Sydney",
}

MAX_EVENTS = 5000  # a feed with more than this is cut (the newest are kept)


@dataclass
class IcsEvent:
    uid: str
    title: str
    description: str = ""
    location: str = ""
    start: datetime | None = None  # an instant (UTC); for all-day: midnight in `tz`
    end: datetime | None = None
    all_day: bool = False
    tz: str = "UTC"
    rrule: str | None = None
    exdates: list[datetime] = field(default_factory=list)
    # For a changed occurrence: the start it replaces.
    recurrence_id: datetime | None = None
    cancelled: bool = False


def unfold(text: str) -> list[str]:
    """Content lines: a line starting with a space or tab continues the one before."""
    lines: list[str] = []
    for raw in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        if raw[:1] in (" ", "\t") and lines:
            lines[-1] += raw[1:]
        elif raw:
            lines.append(raw)
    return lines


def _split(line: str) -> tuple[str, dict[str, str], str]:
    """NAME;PARAM=VALUE:value → (NAME, params, value); a colon inside quotes stays."""
    head, value = line, ""
    in_quotes = False
    for i, ch in enumerate(line):
        if ch == '"':
            in_quotes = not in_quotes
        elif ch == ":" and not in_quotes:
            head, value = line[:i], line[i + 1 :]
            break
    name, *params = head.split(";")
    parsed = {}
    for p in params:
        key, _, val = p.partition("=")
        parsed[key.upper()] = val.strip('"')
    return name.upper(), parsed, value


def _text(value: str) -> str:
    return re.sub(r"\\([\\;,nN])", lambda m: "\n" if m.group(1) in "nN" else m.group(1), value)


def zone_name(tzid: str | None, default: str) -> str:
    """An IANA zone for a TZID, a Windows zone name or nothing."""
    if not tzid:
        return default
    tzid = tzid.strip().removeprefix("/")
    name = WINDOWS_ZONES.get(tzid, tzid)
    try:
        ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        return default
    return name


def _when(value: str, params: dict[str, str], default_tz: str) -> tuple[datetime, bool, str]:
    """(an instant, all-day?, zone) for a DTSTART/DTEND/RECURRENCE-ID/EXDATE value."""
    value = value.strip()
    tz = zone_name(params.get("TZID"), default_tz)
    if params.get("VALUE") == "DATE" or re.fullmatch(r"\d{8}", value):
        day = datetime.strptime(value[:8], "%Y%m%d").date()
        return datetime(day.year, day.month, day.day, tzinfo=ZoneInfo(tz)).astimezone(UTC), True, tz
    if value.endswith("Z"):
        return datetime.strptime(value[:15], "%Y%m%dT%H%M%S").replace(tzinfo=UTC), False, tz
    local = datetime.strptime(value[:15], "%Y%m%dT%H%M%S")
    return local.replace(tzinfo=ZoneInfo(tz)).astimezone(UTC), False, tz


def _duration(value: str) -> timedelta:
    m = re.fullmatch(
        r"([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?", value.strip()
    )
    if not m:
        return timedelta(0)
    sign = -1 if m.group(1) == "-" else 1
    weeks, days, hours, minutes, seconds = (int(g or 0) for g in m.groups()[1:])
    return sign * timedelta(weeks=weeks, days=days, hours=hours, minutes=minutes, seconds=seconds)


def parse(text: str) -> tuple[list[IcsEvent], str | None]:
    """The events of a feed, and its own time zone (X-WR-TIMEZONE), if it says."""
    lines = unfold(text)
    cal_tz = None
    for line in lines:
        name, _, value = _split(line)
        if name == "X-WR-TIMEZONE":
            cal_tz = zone_name(value, "UTC")
            break
        if name == "BEGIN" and value.upper() == "VEVENT":
            break
    default_tz = cal_tz or "UTC"
    events: list[IcsEvent] = []
    current: dict[str, list[tuple[dict[str, str], str]]] | None = None
    depth = 0
    for line in lines:
        name, params, value = _split(line)
        if name == "BEGIN":
            if value.upper() == "VEVENT" and current is None:
                current = {}
            elif current is not None:
                depth += 1  # VALARM inside an event: skipped
            continue
        if name == "END":
            if current is not None and depth:
                depth -= 1
            elif current is not None and value.upper() == "VEVENT":
                event = _event(current, default_tz)
                if event is not None:
                    events.append(event)
                current = None
            continue
        if current is not None and not depth:
            current.setdefault(name, []).append((params, value))
    return events[-MAX_EVENTS:], cal_tz


def _event(props: dict[str, list[tuple[dict[str, str], str]]], default_tz: str) -> IcsEvent | None:
    def one(name: str) -> tuple[dict[str, str], str] | None:
        return props.get(name, [None])[0]  # type: ignore[list-item]

    uid = one("UID")
    start = one("DTSTART")
    if uid is None or start is None:
        return None
    begin, all_day, tz = _when(start[1], start[0], default_tz)
    end_prop, duration = one("DTEND"), one("DURATION")
    if end_prop is not None:
        end = _when(end_prop[1], end_prop[0], default_tz)[0]
    elif duration is not None:
        end = begin + _duration(duration[1])
    else:
        end = begin + (timedelta(days=1) if all_day else timedelta(0))
    if end < begin:
        end = begin
    title = one("SUMMARY")
    rrule = one("RRULE")
    exdates: list[datetime] = []
    for params, value in props.get("EXDATE", []):
        exdates += [_when(v, params, tz)[0] for v in value.split(",") if v.strip()]
    rid = one("RECURRENCE-ID")
    status = one("STATUS")
    return IcsEvent(
        uid=uid[1].strip()[:150],
        title=_text(title[1]).strip()[:300] if title else "(no title)",
        description=_text(one("DESCRIPTION")[1])[:20_000] if one("DESCRIPTION") else "",  # type: ignore[index]
        location=_text(one("LOCATION")[1])[:300] if one("LOCATION") else "",  # type: ignore[index]
        start=begin,
        end=end,
        all_day=all_day,
        tz=tz,
        rrule=rrule[1].strip() if rrule else None,
        exdates=exdates,
        recurrence_id=_when(rid[1], rid[0], tz)[0] if rid else None,
        cancelled=bool(status and status[1].strip().upper() == "CANCELLED"),
    )


# -- writing the published feed -----------------------------------------------------------


def _escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")


def _fold(line: str) -> str:
    """Lines of at most 75 octets, continued with a leading space."""
    out, chunk = [], ""
    for ch in line:
        if len((chunk + ch).encode()) > 75:
            out.append(chunk)
            chunk = " "
        chunk += ch
    out.append(chunk)
    return "\r\n".join(out)


def _utc(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")


@dataclass
class FeedEvent:
    uid: str
    title: str
    start: datetime
    end: datetime
    all_day: bool = False
    tz: str = "UTC"
    description: str = ""
    location: str = ""
    rrule: str | None = None
    updated: datetime | None = None


def write(name: str, events: list[FeedEvent]) -> str:
    """A VCALENDAR with these events (all-day ones as dates, the rest in UTC)."""
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Anemo//Calendar//EN",
        "CALSCALE:GREGORIAN",
        f"X-WR-CALNAME:{_escape(name)}",
    ]
    for e in events:
        lines += ["BEGIN:VEVENT", f"UID:{e.uid}", f"DTSTAMP:{_utc(e.updated or datetime.now(UTC))}"]
        if e.all_day:
            first = e.start.astimezone(ZoneInfo(e.tz)).date()
            last = e.end.astimezone(ZoneInfo(e.tz)).date()
            lines += [
                f"DTSTART;VALUE=DATE:{first:%Y%m%d}",
                f"DTEND;VALUE=DATE:{max(last, first + timedelta(days=1)):%Y%m%d}",
            ]
        else:
            lines += [f"DTSTART:{_utc(e.start)}", f"DTEND:{_utc(e.end)}"]
        lines.append(f"SUMMARY:{_escape(e.title)}")
        if e.description:
            lines.append(f"DESCRIPTION:{_escape(e.description)}")
        if e.location:
            lines.append(f"LOCATION:{_escape(e.location)}")
        if e.rrule:
            lines.append(f"RRULE:{e.rrule}")
        lines.append("END:VEVENT")
    lines.append("END:VCALENDAR")
    return "\r\n".join(_fold(line) for line in lines) + "\r\n"


def day_of(moment: datetime, tz: str) -> date:
    return moment.astimezone(ZoneInfo(tz)).date()

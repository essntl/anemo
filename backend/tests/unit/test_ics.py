"""Reading and writing iCalendar (features/calendar/ics.py)."""

from datetime import UTC, datetime, timedelta

from app.features.calendar import ics

GOOGLE = "\r\n".join(
    [
        "BEGIN:VCALENDAR",
        "PRODID:-//Google Inc//Google Calendar 70.9054//EN",
        "X-WR-TIMEZONE:Europe/Oslo",
        "BEGIN:VEVENT",
        "DTSTART;TZID=Europe/Oslo:20261207T090000",
        "DTEND;TZID=Europe/Oslo:20261207T093000",
        "RRULE:FREQ=WEEKLY;BYDAY=MO",
        "EXDATE;TZID=Europe/Oslo:20261214T090000",
        "UID:standup@google.com",
        r"SUMMARY:Stand-up\, team",
        r"DESCRIPTION:Line one\nLine two with a long text that goes on and is fo",
        " lded here",
        "BEGIN:VALARM",
        "ACTION:DISPLAY",
        "TRIGGER:-P0DT0H10M0S",
        "END:VALARM",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "DTSTART;TZID=Europe/Oslo:20261221T100000",
        "DTEND;TZID=Europe/Oslo:20261221T103000",
        "RECURRENCE-ID;TZID=Europe/Oslo:20261221T090000",
        "UID:standup@google.com",
        "SUMMARY:Stand-up (moved)",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "DTSTART;VALUE=DATE:20261224",
        "DTEND;VALUE=DATE:20261227",
        "UID:holiday@google.com",
        "SUMMARY:Christmas",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "DTSTART:20261210T120000Z",
        "DURATION:PT1H30M",
        "UID:lunch@x",
        "SUMMARY:Lunch",
        "STATUS:CANCELLED",
        "END:VEVENT",
        "END:VCALENDAR",
    ]
)


def test_reads_a_google_feed() -> None:
    events, tz = ics.parse(GOOGLE)
    assert tz == "Europe/Oslo"
    standup, moved, christmas, lunch = events
    assert standup.title == "Stand-up, team" and standup.rrule == "FREQ=WEEKLY;BYDAY=MO"
    assert standup.start == datetime(2026, 12, 7, 8, 0, tzinfo=UTC)  # 09:00 in Oslo (winter)
    assert standup.end - standup.start == timedelta(minutes=30)
    assert standup.exdates == [datetime(2026, 12, 14, 8, 0, tzinfo=UTC)]
    assert "Line two" in standup.description and "folded here" in standup.description
    assert moved.recurrence_id == datetime(2026, 12, 21, 8, 0, tzinfo=UTC)
    assert christmas.all_day and christmas.end - christmas.start == timedelta(days=3)
    assert lunch.cancelled and lunch.end - lunch.start == timedelta(minutes=90)


def test_windows_zone_names_and_unknown_ones() -> None:
    text = (
        "BEGIN:VEVENT\nUID:a\nSUMMARY:x\n"
        "DTSTART;TZID=W. Europe Standard Time:20260701T100000\nEND:VEVENT\n"
    )
    [event], _ = ics.parse(text)
    assert event.tz == "Europe/Berlin" and event.start == datetime(2026, 7, 1, 8, tzinfo=UTC)
    text = text.replace("W. Europe Standard Time", "Somewhere Odd")
    [event], _ = ics.parse(text)
    assert event.tz == "UTC"


def test_an_event_without_uid_or_start_is_skipped() -> None:
    assert ics.parse("BEGIN:VEVENT\nSUMMARY:x\nEND:VEVENT\n")[0] == []


def test_writes_a_feed_calendars_can_read_back() -> None:
    start = datetime(2026, 12, 7, 8, tzinfo=UTC)
    feed = ics.write(
        "Anemo",
        [
            ics.FeedEvent(
                uid="a@anemo",
                title="Plan; review, week",
                start=start,
                end=start + timedelta(hours=1),
                rrule="FREQ=WEEKLY",
            ),
            ics.FeedEvent(
                uid="b@anemo",
                title="Off",
                start=datetime(2026, 12, 23, 23, tzinfo=UTC),
                end=datetime(2026, 12, 24, 23, tzinfo=UTC),
                all_day=True,
                tz="Europe/Oslo",
            ),
        ],
    )
    assert all(len(line.encode()) <= 75 for line in feed.split("\r\n"))
    events, _ = ics.parse(feed)
    assert [e.title for e in events] == ["Plan; review, week", "Off"]
    assert events[0].start == start and events[0].rrule == "FREQ=WEEKLY"
    assert events[1].all_day and str(ics.day_of(events[1].start, "UTC")) == "2026-12-24"

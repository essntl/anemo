"""Day plan's rules without a database (docs/specs/31-day-plan.md): when the timed steps
happen, the planning streaks, the day document's sections and the runs' tool lists."""

from datetime import UTC, date, datetime, time, timedelta

from app.features.day_plan import document
from app.features.day_plan.runs import READ_TOOLS, WRITE_TOOL, tools_for
from app.features.day_plan.timing import (
    GRACE,
    Block,
    Change,
    change_for,
    day_on,
    due,
    log_time,
    midpoint,
    next_prompt,
    planning_time,
    streaks,
    weekly_time,
)
from app.features.settings.sections import DayPlanSettings, PlanningDay
from app.tools import registry
from app.tools.builtin.day_plan import DAY_PLAN_TOOL_NAMES

MONDAY = date(2026, 11, 30)
KYIV = "Europe/Kyiv"  # UTC+2 in winter


def artem() -> DayPlanSettings:
    """Mon/Tue/Thu 07:30, Wed/Fri 08:00, the weekend off (set by the user, not shipped)."""
    times = ["07:30", "07:30", "08:00", "07:30", "08:00", "08:00", "08:00"]
    return DayPlanSettings(
        enabled=True, days=[PlanningDay(on=i < 5, time=t) for i, t in enumerate(times)]
    )


# -- settings ------------------------------------------------------------------------------


def test_the_feature_is_off_by_default_and_switching_it_on_gives_weekdays_at_eight():
    shipped = DayPlanSettings()
    assert shipped.enabled is False
    assert [d.on for d in shipped.days] == [True] * 5 + [False] * 2
    assert {d.time for d in shipped.days} == {"08:00"}
    assert (shipped.log_time, shipped.weekly, shipped.weekly_time) == ("22:00", True, "20:00")
    assert shipped.remind_minutes == 5 and shipped.model_id is None
    assert planning_time(shipped, MONDAY, "UTC") is None  # off: nothing is sent

    on = shipped.model_copy(update={"enabled": True})
    assert planning_time(on, MONDAY, "UTC") == datetime(2026, 11, 30, 8, 0, tzinfo=UTC)
    assert planning_time(on, MONDAY + timedelta(days=5), "UTC") is None  # Saturday


def test_planning_time_per_weekday_in_the_users_time_zone():
    settings = artem()
    by_day = [planning_time(settings, MONDAY + timedelta(days=i), KYIV) for i in range(7)]
    assert by_day[0] == datetime(2026, 11, 30, 5, 30, tzinfo=UTC)  # 07:30 in Kyiv
    assert by_day[2] == datetime(2026, 12, 2, 6, 0, tzinfo=UTC)  # Wednesday 08:00
    assert by_day[3] == datetime(2026, 12, 3, 5, 30, tzinfo=UTC)
    assert by_day[4] == datetime(2026, 12, 4, 6, 0, tzinfo=UTC)
    assert by_day[5] is None and by_day[6] is None


def test_log_and_weekly_times():
    settings = artem().model_copy(update={"log_time": "21:15", "weekly_time": "19:00"})
    assert log_time(settings, MONDAY, KYIV) == datetime(2026, 11, 30, 19, 15, tzinfo=UTC)
    sunday = MONDAY + timedelta(days=6)
    assert weekly_time(settings, sunday, KYIV) == datetime(2026, 12, 6, 17, 0, tzinfo=UTC)
    assert weekly_time(settings, MONDAY, KYIV) is None  # only on Sundays
    assert weekly_time(settings.model_copy(update={"weekly": False}), sunday, KYIV) is None


def test_bad_times_and_a_short_week_are_refused():
    import pytest
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        DayPlanSettings(log_time="24:00")
    with pytest.raises(ValidationError):
        DayPlanSettings(days=[PlanningDay(on=True)] * 6)


def test_a_step_is_due_from_its_time_until_an_hour_later():
    moment = datetime(2026, 11, 30, 8, 0, tzinfo=UTC)
    assert not due(moment, moment - timedelta(seconds=1))
    assert due(moment, moment)
    assert due(moment, moment + GRACE - timedelta(seconds=1))
    assert not due(moment, moment + GRACE)  # the app was off: skipped, not caught up
    assert not due(None, moment)


# -- the midday check-in ---------------------------------------------------------------------


def test_midpoint_is_halfway_between_the_first_start_and_the_last_end():
    blocks = [Block(time(9, 0), time(10, 30)), Block(time(15, 0), time(16, 0))]
    assert midpoint(MONDAY, blocks, "UTC") == datetime(2026, 11, 30, 12, 30, tzinfo=UTC)
    # In the user's zone, as wall-clock times.
    assert midpoint(MONDAY, blocks, KYIV) == datetime(2026, 11, 30, 10, 30, tzinfo=UTC)


def test_midpoint_without_an_end_counts_half_an_hour_and_none_without_timed_tasks():
    assert midpoint(MONDAY, [Block(time(9, 0), None)], "UTC") == datetime(
        2026, 11, 30, 9, 15, tzinfo=UTC
    )
    assert midpoint(MONDAY, [], "UTC") is None


def test_midpoint_follows_the_plan_when_it_changes():
    before = [Block(time(9, 0), time(10, 0)), Block(time(13, 0), time(14, 0))]
    after = [*before, Block(time(17, 0), time(18, 0))]  # a re-plan added an evening task
    assert midpoint(MONDAY, before, "UTC") == datetime(2026, 11, 30, 11, 30, tzinfo=UTC)
    assert midpoint(MONDAY, after, "UTC") == datetime(2026, 11, 30, 13, 30, tzinfo=UTC)


# -- streaks ---------------------------------------------------------------------------------


def weekdays_on(day: date) -> bool:
    return day.weekday() < 5


def test_off_days_never_break_a_streak():
    # Thu, Fri, (weekend off), Mon, Tue planned; today Wednesday not planned yet.
    planned = {date(2026, 11, d) for d in (26, 27)} | {date(2026, 12, 1), MONDAY}
    today = date(2026, 12, 2)
    assert streaks(planned, weekdays_on, today, min(planned)) == (4, 4)


def test_a_missed_on_day_breaks_the_streak_and_the_longest_is_kept():
    planned = {date(2026, 11, d) for d in (16, 17, 18, 19, 20, 24, 25)}  # Mon 23 missed
    today = date(2026, 11, 26)
    assert streaks(planned, weekdays_on, today, min(planned)) == (2, 5)
    # Today not planned is no break; yesterday not planned is.
    assert streaks(planned, weekdays_on, date(2026, 11, 27), min(planned)) == (0, 5)
    assert streaks(set(), weekdays_on, today, None) == (0, 0)


def test_a_day_planned_on_an_off_day_counts_as_a_bonus_day():
    planned = {date(2026, 11, 27), date(2026, 11, 28), MONDAY}  # Fri, Sat (off), Mon
    assert streaks(planned, weekdays_on, MONDAY, min(planned)) == (3, 3)


def test_skipped_days_count_as_off_days_for_the_streak():
    settings = artem()
    # Mon 30 Nov to Wed 2 Dec skipped (a sick spell), Thu 3 planned again.
    skip = [Change(MONDAY, MONDAY + timedelta(days=2), None)]
    planned = {date(2026, 11, 27), date(2026, 12, 3)}  # Fri, Thu

    def on(d: date) -> bool:
        return day_on(settings, d, skip)

    assert streaks(planned, on, date(2026, 12, 3), min(planned)) == (2, 2)
    # Without the skip the missed days break it.
    assert streaks(planned, weekdays_on, date(2026, 12, 3), min(planned)) == (1, 1)


# -- one-off changes (date overrides) ----------------------------------------------------------


def test_a_change_sets_another_time_for_its_days_only():
    settings = artem()  # Monday 07:30
    later = [Change(MONDAY, MONDAY, time(9, 15))]
    assert planning_time(settings, MONDAY, "UTC", later) == datetime(
        2026, 11, 30, 9, 15, tzinfo=UTC
    )
    # The next Monday is back to the weekly time.
    next_monday = MONDAY + timedelta(days=7)
    assert planning_time(settings, next_monday, "UTC", later) == datetime(
        2026, 12, 7, 7, 30, tzinfo=UTC
    )


def test_a_range_is_skipped_both_ends_included():
    settings = artem()
    skip = [Change(MONDAY, MONDAY + timedelta(days=2), None)]
    assert [planning_time(settings, MONDAY + timedelta(days=i), "UTC", skip) for i in range(3)] == [
        None
    ] * 3
    assert planning_time(settings, MONDAY + timedelta(days=3), "UTC", skip) is not None
    assert not day_on(settings, MONDAY + timedelta(days=1), skip)


def test_a_time_on_an_off_weekday_turns_that_date_on():
    settings = artem()
    saturday = MONDAY + timedelta(days=5)
    extra = [Change(saturday, saturday, time(10, 0))]
    assert planning_time(settings, saturday, "UTC") is None
    assert planning_time(settings, saturday, "UTC", extra) == datetime(
        2026, 12, 5, 10, 0, tzinfo=UTC
    )
    assert day_on(settings, saturday, extra)
    assert not day_on(settings, saturday + timedelta(days=7), extra)  # just that date
    # The feature switched off wins over any change.
    off = settings.model_copy(update={"enabled": False})
    assert planning_time(off, saturday, "UTC", extra) is None


def test_overlapping_changes_the_newest_wins():
    settings = artem()
    changes = [
        Change(MONDAY, MONDAY + timedelta(days=4), None),
        Change(MONDAY, MONDAY, time(11, 0)),
    ]
    assert change_for(MONDAY, changes) == changes[1]
    assert planning_time(settings, MONDAY, "UTC", changes) == datetime(
        2026, 11, 30, 11, 0, tzinfo=UTC
    )
    assert planning_time(settings, MONDAY + timedelta(days=1), "UTC", changes) is None


def test_past_changes_are_ignored_for_the_days_ahead():
    settings = artem()
    last_week = [Change(MONDAY - timedelta(days=7), MONDAY - timedelta(days=1), None)]
    assert planning_time(settings, MONDAY, "UTC", last_week) == datetime(
        2026, 11, 30, 7, 30, tzinfo=UTC
    )


def test_the_next_prompt_is_today_until_it_fired_then_the_next_day_that_has_one():
    settings = artem()  # Mon/Tue/Thu 07:30, Wed/Fri 08:00, weekend off
    early = datetime(2026, 11, 30, 6, 0, tzinfo=UTC)
    assert next_prompt(settings, [], early, "UTC") == datetime(2026, 11, 30, 7, 30, tzinfo=UTC)
    assert next_prompt(settings, [], early, "UTC", today_planned=True) == datetime(
        2026, 12, 1, 7, 30, tzinfo=UTC
    )
    after = datetime(2026, 11, 30, 7, 31, tzinfo=UTC)
    assert next_prompt(settings, [], after, "UTC") == datetime(2026, 12, 1, 7, 30, tzinfo=UTC)
    # Friday evening: over the weekend to Monday; a skip of Monday moves it to Tuesday.
    friday = datetime(2026, 12, 4, 20, 0, tzinfo=UTC)
    assert next_prompt(settings, [], friday, "UTC") == datetime(2026, 12, 7, 7, 30, tzinfo=UTC)
    skip = [Change(date(2026, 12, 7), date(2026, 12, 7), None)]
    assert next_prompt(settings, skip, friday, "UTC") == datetime(2026, 12, 8, 7, 30, tzinfo=UTC)
    # An extra Saturday comes first.
    saturday = [Change(date(2026, 12, 5), date(2026, 12, 5), time(9, 0))]
    assert next_prompt(settings, saturday, friday, "UTC") == datetime(2026, 12, 5, 9, 0, tzinfo=UTC)
    assert next_prompt(settings.model_copy(update={"enabled": False}), [], friday, "UTC") is None


# -- the day document ------------------------------------------------------------------------


def test_sections_keep_their_order_and_the_users_text():
    content = document.new_day(MONDAY)
    assert content.startswith("---\ntype: day-plan\ndate: 2026-11-30\n---\n")
    content = document.set_section(content, "Plan", "- 09:00 · task")
    content = document.set_section(content, "Note", "A note.")
    content = document.set_section(content, "Input", "Busy day.")
    content = document.set_section(content, "Log", "**Done** (1)")
    content = document.set_section(content, "Update 12:30", "> moved")
    content = document.set_section(content, "Update 15:00", "> again")
    assert document.section_names(content) == [
        "Input",
        "Plan",
        "Update 12:30",
        "Update 15:00",
        "Log",
        "Note",
    ]
    # The user's own words in a section are kept when another one is written.
    edited = content.replace("Busy day.", "Busy day. (My own words.)")
    edited = document.set_section(edited, "Log", "**Done** (2)")
    assert "(My own words.)" in edited and "**Done** (2)" in edited and "(1)" not in edited
    assert document.set_section(edited, "Note", "More.", append=True).count("A note.") == 1
    assert "A note.\n\nMore." in document.set_section(edited, "Note", "More.", append=True)


def test_a_heading_inside_a_code_block_is_not_a_section():
    content = "# Day\n\n## Plan\n\n```\n## not a heading\n```\n"
    assert document.section_names(content) == ["Plan"]
    assert "## not a heading" in document.set_section(content, "Log", "x")


def test_week_paths():
    assert document.week_key(MONDAY) == "2026-W49"
    assert document.week_path(date(2026, 12, 6)) == "documents/plans/weekly/2026-W49.md"
    assert document.day_path(MONDAY) == "documents/plans/2026-11-30.md"


# -- the runs' tools -------------------------------------------------------------------------

FORBIDDEN = ("shell.", "computer.", "browser.", "http.", "net.", "notify.", "code.", "mcp.")


def test_each_run_has_a_fixed_short_list_of_tools_that_cannot_reach_out_or_delete():
    for created_by, write in WRITE_TOOL.items():
        names = tools_for(created_by)
        assert names == [*READ_TOOLS, write]
        for name in names:
            tool = registry.get(name)
            assert tool is not None, name
            caps = (tool.capability, *tool.extra_capabilities)
            assert not any(c.startswith(FORBIDDEN) or c.endswith(".delete") for c in caps), name
            assert "delete" not in name and "send" not in name
            # Only the run's own tool changes anything.
            assert tool.capability.endswith(".read") or tool.name in (write, "get_current_time")


def test_day_plan_tools_are_offered_to_no_other_run():
    from app.policy.models import Policy, Rule

    policy = Policy(name="all", default="allow", rules=[Rule(cap="*", decision="allow")])
    chat = {t.name for t in registry.toolset_for("agent", policy, None)}
    assert not chat & DAY_PLAN_TOOL_NAMES
    # An automation without a list gets everything but these.
    every = registry.toolset_for("agent", policy, None, is_automation=True, unattended=True)
    assert not {t.name for t in registry.allowed(every, None, unattended=True)} & (
        DAY_PLAN_TOOL_NAMES
    )
    # Day plan's own list names them.
    listed = {t.name for t in registry.allowed(every, tools_for("dp.plan"), unattended=True)}
    assert "set_day_plan" in listed and "write_day_log" not in listed

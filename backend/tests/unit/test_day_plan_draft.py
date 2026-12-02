"""The day plan's scheduler without a model (docs/specs/36-planning.md)."""

import uuid
from datetime import date

from app.features.day_plan.apply import base_title
from app.features.day_plan.draft import Want, free_time, order, schedule


def want(title: str, minutes: int = 30, **fields) -> Want:
    return Want(task_id=uuid.uuid4(), title=title, minutes=minutes, estimated=True, **fields)


def hm(value: int) -> str:
    return f"{value // 60:02d}:{value % 60:02d}"


def blocks(slots) -> list[tuple[str, str, str]]:
    return [(s.want.title, hm(s.start), hm(s.end)) for s in slots]


def test_free_time_leaves_out_the_busy_stretches():
    assert free_time((540, 1020), [(600, 660), (700, 720), (1000, 1100)]) == [
        (540, 600),
        (660, 700),
        (720, 1000),
    ]
    assert free_time((540, 600), [(500, 700)]) == []


def test_urgent_then_priority_then_deadline():
    soon, later = date(2026, 12, 3), date(2026, 12, 9)
    wants = [
        want("someday"),
        want("important", priority=3),
        want("due later", priority=1, due=later),
        want("due soon", priority=1, due=soon),
        want("overdue", urgent=True),
    ]
    assert [w.title for w in order(wants)] == [
        "overdue",
        "important",
        "due soon",
        "due later",
        "someday",
    ]


def test_blocks_keep_a_break_and_a_maximum_length():
    slots, left = schedule(
        [want("A", 30, urgent=True), want("B", 120, priority=1), want("C", 45)],
        [(540, 1020)],
        max_block=90,
        break_minutes=10,
    )
    assert blocks(slots) == [
        ("A", "09:00", "09:30"),
        ("B", "09:40", "11:10"),  # 90 of its 120 minutes today
        ("C", "11:20", "12:05"),
    ]
    assert left == []


def test_important_tasks_go_in_the_focus_hours_first():
    slots, _ = schedule(
        [want("email", 30, urgent=True), want("deep work", 60, priority=3)],
        [(480, 1020)],
        break_minutes=0,
        focus=(600, 720),
    )
    assert blocks(slots) == [("email", "08:00", "08:30"), ("deep work", "10:00", "11:00")]


def test_what_does_not_fit_is_left_out_and_blocks_start_on_five_minutes():
    slots, left = schedule(
        [want("long", 60, urgent=True), want("short", 20)],
        [(543, 590)],  # 09:03-09:50: no room for an hour
        break_minutes=0,
    )
    assert blocks(slots) == [("short", "09:05", "09:25")]
    assert [w.title for w in left] == ["long"]


def test_a_continued_title_is_the_same_task():
    assert base_title("Polish Anemo (continued)") == "polish anemo"
    assert base_title("Polish  Anemo – part 2") == "polish anemo"
    assert base_title("Polish Anemo (2)") == "polish anemo"
    assert base_title("Polish Anemo, cont.") == "polish anemo"
    assert base_title("Відпочинок (продовження)") == "відпочинок"
    assert base_title("Polish Anemo") == "polish anemo"

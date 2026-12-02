"""The day document, documents/plans/YYYY-MM-DD.md, and the week's review,
documents/plans/weekly/YYYY-Www.md (docs/specs/31-day-plan.md §5).

Plain Markdown the user may edit. Each part of the feature writes only its own section
("## Input", "## Plan", "## Changes", "## Log", "## Note"; days before spec 36 have
"## Update HH:MM" sections instead of "## Changes") and leaves the rest of
the text as it is, so edits elsewhere survive. The sections keep this order; a section
that is missing is put in its place.
"""

import re
from datetime import date

from app.features.daily_notes.service import heading as day_heading
from app.features.documents.service import DOCS_DIR
from app.features.tasks.models import Task

FOLDER = f"{DOCS_DIR}/plans"
WEEK_FOLDER = f"{FOLDER}/weekly"
DAY_TYPE = "day-plan"
WEEK_TYPE = "week-review"
CHANGES = "Changes"  # the change log: a line per re-plan (docs/specs/36-planning.md)
_SECTION = re.compile(r"^## (.+?)\s*$")
_FRONT_MATTER = re.compile(r"\A---\n.*?\n---\n", re.S)


def day_path(day: date) -> str:
    return f"{FOLDER}/{day.isoformat()}.md"


def week_key(day: date) -> str:
    """The ISO week of a day, e.g. "2026-W48"."""
    year, week, _ = day.isocalendar()
    return f"{year}-W{week:02d}"


def week_path(day: date) -> str:
    return f"{WEEK_FOLDER}/{week_key(day)}.md"


def new_day(day: date) -> str:
    return f"---\ntype: {DAY_TYPE}\ndate: {day.isoformat()}\n---\n# Plan · {day_heading(day)}\n"


def new_week(day: date, body: str) -> str:
    monday = day.fromordinal(day.toordinal() - day.weekday())
    return (
        f"---\ntype: {WEEK_TYPE}\ndate: {monday.isoformat()}\n---\n"
        f"# Week {week_key(day)}\n\n{body.strip()}\n"
    )


def _rank(name: str) -> int:
    """Where a section goes: Input, Plan, the change log (and the "Update HH:MM" sections
    of older days), Log, Note; others after."""
    if name.startswith("Update ") or name == CHANGES:
        return 2
    return {"Input": 0, "Plan": 1, "Log": 3, "Note": 4}.get(name, 5)


def split(content: str) -> tuple[str, list[tuple[str, str]]]:
    """(the text before the first "## " heading, [(section name, its text)])."""
    head: list[str] = []
    sections: list[tuple[str, list[str]]] = []
    in_code = False
    for line in content.splitlines():
        if line.startswith("```"):
            in_code = not in_code
        match = None if in_code else _SECTION.match(line)
        if match:
            sections.append((match.group(1), []))
        elif sections:
            sections[-1][1].append(line)
        else:
            head.append(line)
    return "\n".join(head), [(n, "\n".join(lines).strip("\n")) for n, lines in sections]


def join(head: str, sections: list[tuple[str, str]]) -> str:
    parts = [head.rstrip("\n")] if head.strip() else []
    parts += [
        f"## {name}\n\n{body.strip()}" if body.strip() else f"## {name}" for name, body in sections
    ]
    return "\n\n".join(parts) + "\n"


def set_section(content: str, name: str, body: str, *, append: bool = False) -> str:
    """The document with section `name` set to `body` (`append`: added to what it
    says). A new section goes where its kind belongs."""
    head, sections = split(content)
    for i, (existing, text) in enumerate(sections):
        if existing == name:
            sections[i] = (name, f"{text}\n\n{body}".strip() if append else body)
            return join(head, sections)
    rank = _rank(name)
    at = next((i for i, (n, _) in enumerate(sections) if _rank(n) > rank), len(sections))
    sections.insert(at, (name, body))
    return join(head, sections)


def section_names(content: str) -> list[str]:
    return [name for name, _ in split(content)[1]]


def task_link(task: Task) -> str:
    """A Markdown link to the task (its title, brackets made safe)."""
    title = " ".join(task.title.replace("[", "(").replace("]", ")").split())
    return f"[{title}](/tasks?task={task.id})"

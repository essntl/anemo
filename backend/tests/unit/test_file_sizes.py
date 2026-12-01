"""The size ratchet (spec 33, phase 3): no backend module grows past MAX_LINES.

The files that were already longer when this was added are listed with their size then.
They may shrink but not grow, and once one is under MAX_LINES it comes off the list (this
test says so). A file that grows past the limit is split along its seams instead:
docs/code-map.md, "Splitting a big module".
"""

from pathlib import Path

APP = Path(__file__).parents[2] / "app"
MAX_LINES = 600

# path under app/ -> lines when the ratchet was added (30 Nov 2026). Only shrinks.
ALLOWED: dict[str, int] = {
    "policy/shell_risk.py": 870,
    "features/activity/service.py": 853,
    "features/day_plan/service.py": 807,
    "features/tasks/service.py": 784,
    "features/code_sessions/ingest.py": 774,
    "tools/builtin/code.py": 759,
    "providers/adapters/claude_code.py": 737,
    "tools/builtin/plugins.py": 691,
    "features/documents/service.py": 680,
    "tools/builtin/events.py": 658,
    "tools/builtin/triggers.py": 630,
    "features/devices/relay.py": 619,
    "features/calendar/service.py": 601,
}


def _sizes() -> dict[str, int]:
    return {
        p.relative_to(APP).as_posix(): len(p.read_text(encoding="utf-8").splitlines())
        for p in APP.rglob("*.py")
    }


def test_no_module_grows_past_the_limit() -> None:
    sizes = _sizes()
    too_long = {
        path: lines for path, lines in sizes.items() if lines > ALLOWED.get(path, MAX_LINES)
    }
    assert not too_long, (
        f"over {MAX_LINES} lines (or over its size on the list): {too_long}. "
        "Split the module along its seams (docs/code-map.md) instead of raising the limit."
    )


def test_the_list_only_holds_files_that_still_need_it() -> None:
    sizes = _sizes()
    done = sorted(p for p in ALLOWED if sizes.get(p, 0) <= MAX_LINES)
    assert not done, f"now {MAX_LINES} lines or fewer (or gone): take them off ALLOWED: {done}"
    shrunk = {p: sizes[p] for p in ALLOWED if p in sizes and sizes[p] < ALLOWED[p]}
    assert not shrunk, f"smaller now: lower their numbers in ALLOWED to {shrunk}"

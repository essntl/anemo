"""The `home.widget` and `island` slots in the manifest and the review
(docs/specs/27-plugin-platform-gaps.md §1-2): a widget names its title and sizes, an island
activity its title, and the review shows both as low risk."""

from typing import Any

import pytest

from app.features.plugins import manifest as m
from app.features.plugins import permissions
from tests.unit.test_plugin_manifest import problems
from tests.unit.test_plugin_package import manifest


def widget(**changes: Any) -> dict[str, Any]:
    item: dict[str, Any] = {
        "id": "departures",
        "slot": "home.widget",
        "title": "Next departures",
        "icon": "bus",
        "entry": "ui/panel.html",
        "sizes": {"min": [1, 1], "default": [2, 1], "max": [3, 2]},
    }
    item.update(changes)
    return {k: v for k, v in item.items() if v is not None}


def test_a_plugin_may_have_several_widgets() -> None:
    data = manifest(contributes={"ui": [widget(), widget(id="stops", title="Favourite stops")]})
    assert problems(data) == []


def test_sizes_are_optional() -> None:
    assert problems(manifest(contributes={"ui": [widget(sizes=None)]})) == []


@pytest.mark.parametrize(
    ("item", "expected"),
    [
        (widget(title=None), "contributes.ui[0].title: A home.widget needs a title"),
        (
            widget(height=200),
            "contributes.ui[0].height: Only panels and chat blocks have a height.",
        ),
        (
            widget(sizes={"min": [2, 1], "default": [1, 1], "max": [3, 3]}),
            "min ≤ default ≤ max",
        ),
        (widget(sizes={"default": [4, 1]}), "contributes.ui[0].sizes.default[0]"),
        (widget(sizes={"default": [1]}), "contributes.ui[0].sizes.default"),
        (widget(sizes={"largest": [1, 1]}), "Anemo doesn't know “largest” here"),
        (
            {"id": "p", "slot": "page", "title": "P", "entry": "ui/panel.html", "sizes": {}},
            "contributes.ui[0].sizes: Only a home.widget has sizes.",
        ),
    ],
)
def test_widget_rules(item: dict[str, Any], expected: str) -> None:
    found = problems(manifest(contributes={"ui": [item]}))
    assert any(expected in p for p in found), found


def test_the_review_shows_a_widget_as_low_risk() -> None:
    parsed = m.Manifest.model_validate(manifest(contributes={"ui": [widget()]}))
    (item,) = permissions.contributions(parsed)
    assert (item.kind, item.risk, item.label) == ("ui", "low", "Next departures")
    assert "Home" in item.detail


def test_an_island_activity_needs_a_title_but_no_entry() -> None:
    item = {"id": "island", "slot": "island", "title": "Departures"}
    assert problems(manifest(contributes={"ui": [item]})) == []
    found = problems(manifest(contributes={"ui": [{**item, "title": None}]}))
    assert any("An island activity needs a title" in p for p in found), found


def test_other_slots_still_need_an_entry() -> None:
    found = problems(manifest(contributes={"ui": [{"id": "p", "slot": "page", "title": "P"}]}))
    assert any("contributes.ui[0].entry: This is required." in p for p in found), found


def test_the_review_says_an_island_activity_makes_no_sound() -> None:
    item = {"id": "island", "slot": "island", "title": "Departures"}
    parsed = m.Manifest.model_validate(manifest(contributes={"ui": [item]}))
    (out,) = permissions.contributions(parsed)
    assert out.risk == "low" and "no sound" in out.detail

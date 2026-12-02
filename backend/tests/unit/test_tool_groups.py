"""A profile's tool groups are the app's feature groups of tools."""

from app.features.profiles.models import TOOL_GROUPS
from app.features.profiles.router import ToolGroup
from app.tools.registry import FEATURE_TOOLS


def test_the_groups_a_profile_can_choose_are_the_feature_groups() -> None:
    assert set(TOOL_GROUPS) == set(FEATURE_TOOLS)
    assert set(ToolGroup.__args__) == set(FEATURE_TOOLS)  # type: ignore[attr-defined]

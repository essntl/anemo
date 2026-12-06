"""A profile's tool groups cover feature groups plus documents, browser, computer, plugins, mcp."""

from app.features.profiles.models import TOOL_GROUPS
from app.features.profiles.router import ToolGroup
from app.tools.registry import FEATURE_TOOLS, PROFILE_TOOL_GROUPS


def test_the_groups_a_profile_can_choose_match_the_registry() -> None:
    expected = set(PROFILE_TOOL_GROUPS) | {"mcp"}
    assert set(FEATURE_TOOLS) <= set(PROFILE_TOOL_GROUPS)
    assert set(TOOL_GROUPS) == expected
    assert set(ToolGroup.__args__) == expected  # type: ignore[attr-defined]

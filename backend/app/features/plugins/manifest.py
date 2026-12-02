"""The plugin manifest (`anemo-plugin.json`), version 1: its models and its checks
(docs/specs/CONTRACTS-plugins.md §2).

Validation is strict on purpose: unknown keys are refused (a plugin made for a newer
Anemo would otherwise half-work), every string has a length limit, and every reference
(a file, a script id, a template id, a property key used by a view) must resolve inside
the package. The messages are written for two readers: the user who installs a plugin
and the assistant that builds one, so each names the place in the JSON
("contributes.ui[0].entry") and says how to fix it.

    parse(data, paths) -> (Manifest | None, [ManifestProblem])

This module is pure (no IO). Checks that need the permission list are in
permissions.check_coverage; checks that need the database (does a property key exist)
are done at install (service.install_files).
"""

import json
from typing import Any

from pydantic import (
    ValidationError,
)

from app.features.plugins.manifest_checks import ManifestProblem, check_references, problems_of
from app.features.plugins.manifest_checks import json_path as json_path
from app.features.plugins.manifest_models import CODE_FONTS as CODE_FONTS
from app.features.plugins.manifest_models import EVENT_PATTERN as EVENT_PATTERN
from app.features.plugins.manifest_models import FENCE_PATTERN as FENCE_PATTERN
from app.features.plugins.manifest_models import HOST_PATTERN as HOST_PATTERN
from app.features.plugins.manifest_models import ICON_PATTERN as ICON_PATTERN
from app.features.plugins.manifest_models import ID_PATTERN as ID_PATTERN
from app.features.plugins.manifest_models import ITEM_ID_PATTERN as ITEM_ID_PATTERN
from app.features.plugins.manifest_models import MANIFEST_FILE as MANIFEST_FILE
from app.features.plugins.manifest_models import MAX_ITEMS as MAX_ITEMS
from app.features.plugins.manifest_models import MAX_SCHEMA_CHARS as MAX_SCHEMA_CHARS
from app.features.plugins.manifest_models import MAX_TOOL_NAME as MAX_TOOL_NAME
from app.features.plugins.manifest_models import OAUTH_PRESETS as OAUTH_PRESETS
from app.features.plugins.manifest_models import PERMISSION_PATTERN as PERMISSION_PATTERN
from app.features.plugins.manifest_models import RESERVED_FENCES as RESERVED_FENCES
from app.features.plugins.manifest_models import TOOL_NAME_PATTERN as TOOL_NAME_PATTERN
from app.features.plugins.manifest_models import UI_FONTS as UI_FONTS
from app.features.plugins.manifest_models import VERSION_PATTERN as VERSION_PATTERN

# Others import these from here (`X as X` marks a re-export).
from app.features.plugins.manifest_models import Author as Author
from app.features.plugins.manifest_models import AutomationItem as AutomationItem
from app.features.plugins.manifest_models import CommandAction as CommandAction
from app.features.plugins.manifest_models import CommandItem as CommandItem
from app.features.plugins.manifest_models import Contributes as Contributes
from app.features.plugins.manifest_models import HostName as HostName
from app.features.plugins.manifest_models import HttpsUrl as HttpsUrl
from app.features.plugins.manifest_models import IconName as IconName
from app.features.plugins.manifest_models import Item as Item
from app.features.plugins.manifest_models import ItemId as ItemId
from app.features.plugins.manifest_models import Manifest
from app.features.plugins.manifest_models import McpServerItem as McpServerItem
from app.features.plugins.manifest_models import NewFromTemplate as NewFromTemplate
from app.features.plugins.manifest_models import OAuthItem as OAuthItem
from app.features.plugins.manifest_models import ObjectKind as ObjectKind
from app.features.plugins.manifest_models import OpenPage as OpenPage
from app.features.plugins.manifest_models import PackagePath as PackagePath
from app.features.plugins.manifest_models import ProfileItem as ProfileItem
from app.features.plugins.manifest_models import PropertyItem as PropertyItem
from app.features.plugins.manifest_models import RunScript as RunScript
from app.features.plugins.manifest_models import Schedule as Schedule
from app.features.plugins.manifest_models import Scope as Scope
from app.features.plugins.manifest_models import ScriptItem as ScriptItem
from app.features.plugins.manifest_models import SecretItem as SecretItem
from app.features.plugins.manifest_models import SecretName as SecretName
from app.features.plugins.manifest_models import SendToUi as SendToUi
from app.features.plugins.manifest_models import SkillItem as SkillItem
from app.features.plugins.manifest_models import SortKey as SortKey
from app.features.plugins.manifest_models import Strict as Strict
from app.features.plugins.manifest_models import TemplateItem as TemplateItem
from app.features.plugins.manifest_models import TemplateTask as TemplateTask
from app.features.plugins.manifest_models import Text as Text
from app.features.plugins.manifest_models import ThemeAppearance as ThemeAppearance
from app.features.plugins.manifest_models import ThemeItem as ThemeItem
from app.features.plugins.manifest_models import ToolItem as ToolItem
from app.features.plugins.manifest_models import ToolName as ToolName
from app.features.plugins.manifest_models import TriggerItem as TriggerItem
from app.features.plugins.manifest_models import UiItem as UiItem
from app.features.plugins.manifest_models import ViewItem as ViewItem
from app.features.plugins.manifest_models import ViewQuery as ViewQuery
from app.features.plugins.manifest_models import WidgetSize as WidgetSize
from app.features.plugins.manifest_models import WidgetSizes as WidgetSizes
from app.features.plugins.manifest_models import agent_tool_name as agent_tool_name


def parse(raw: bytes, paths: set[str]) -> tuple[Manifest | None, list[ManifestProblem]]:
    """The manifest in `raw` (the file's bytes), checked against the package's paths."""
    try:
        data = json.loads(raw.decode("utf-8"))
    except UnicodeDecodeError:
        return None, [ManifestProblem("", "The manifest isn't UTF-8 text.")]
    except json.JSONDecodeError as exc:
        return None, [
            ManifestProblem("", f"The manifest isn't valid JSON: {exc.msg} (line {exc.lineno}).")
        ]
    if not isinstance(data, dict):
        return None, [ManifestProblem("", "The manifest is a JSON object: { ... }.")]
    if data.get("manifestVersion") not in (1, None) and isinstance(
        data.get("manifestVersion"), int
    ):
        return None, [
            ManifestProblem(
                "manifestVersion",
                f"This Anemo knows manifest version 1, not {data['manifestVersion']}: "
                "update Anemo.",
            )
        ]
    try:
        manifest = Manifest.model_validate(data)
    except ValidationError as exc:
        return None, problems_of(exc)
    problems = check_references(manifest, paths)
    return (manifest if not problems else None), problems


def load(stored: dict[str, Any]) -> Manifest:
    """A stored manifest (already checked when it was installed)."""
    return Manifest.model_validate(stored)


def view_keys(manifest: Manifest) -> set[str]:
    """Property keys the manifest's views use that it doesn't declare itself (they must
    exist in Anemo)."""
    declared = {p.key for p in manifest.contributes.properties}
    keys: set[str] = set()
    for view in manifest.contributes.views:
        keys |= view.query.property_keys()
    return keys - declared


def semver_key(version: str) -> tuple[int, int, int, int, tuple[tuple[int, int | str], ...]]:
    """A sort key for semver: a release sorts after its prereleases; prerelease parts
    compare numerically when they are numbers (semver.org §11)."""
    core, _, pre = version.partition("-")
    major, minor, patch = (int(p) for p in core.split("."))
    if not pre:
        return (major, minor, patch, 1, ())
    parts: list[tuple[int, int | str]] = []
    for part in pre.split("."):
        parts.append((0, int(part)) if part.isdigit() else (1, part))
    return (major, minor, patch, 0, tuple(parts))


def is_higher(version: str, than: str) -> bool:
    return semver_key(version) > semver_key(than)

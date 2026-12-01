"""What is wrong with a manifest, said so a plugin author can fix it
(features/plugins/manifest.py): validation messages with hints, and the checks across
its parts (ids, files, references)."""

import json
from dataclasses import dataclass
from typing import Any

from pydantic import (
    ValidationError,
)
from pydantic.alias_generators import to_camel

from app.features.plugins.manifest_models import (
    ITEM_ID_PATTERN,
    MAX_SCHEMA_CHARS,
    MAX_TOOL_NAME,
    RESERVED_FENCES,
    Contributes,
    Item,
    Manifest,
    NewFromTemplate,
    OpenPage,
    RunScript,
    SendToUi,
    agent_tool_name,
)
from app.features.triggers import catalogue as trigger_catalogue
from app.features.triggers import matching as trigger_matching

# -- problems -------------------------------------------------------------------------


@dataclass(frozen=True)
class ManifestProblem:
    """One thing wrong with a manifest: where (a JSON path) and what to do about it."""

    field: str  # e.g. "contributes.ui[0].entry"; "" for the manifest as a whole
    message: str


# Explanations for the patterns, by the name of the field they apply to.
_PATTERN_HINTS = {
    "id": "Ids are lower-case letters, digits and dashes",
    "version": (
        "A version is MAJOR.MINOR.PATCH with an optional -prerelease, e.g. 1.0.0 or 1.1.0-beta.1"
    ),
    "key": (
        "A property key is a short lower-case name: letters, digits, - or _, starting with a letter"
    ),
    "fence": "A fence is 3 to 40 lower-case letters, digits or dashes, starting with a letter",
    "icon": "An icon is a lucide icon name such as calendar-check",
    "accent": "A colour is written #rrggbb",
    "tint": "A colour is written #rrggbb",
    "license": "A license is an SPDX id such as MIT or Apache-2.0",
    "uiFont": "One of default, system, serif, rounded, inter, plex-sans, nunito, source-serif",
    "codeFont": "One of default, system, jetbrains-mono, fira-code, plex-mono",
    "event": (
        "An event name is 1 to 40 letters, digits, _ . : or -, starting with a letter, e.g. toggle"
    ),
}
_ID_HINT = (
    "A plugin id is 3 to 64 characters: at least two parts separated by dots, each of "
    "lower-case letters, digits and dashes, e.g. artem.today-board"
)
_ITEM_ID_HINT = (
    "An item id is 1 to 40 characters: a lower-case letter, then lower-case letters, digits "
    "or dashes"
)
_PERMISSION_HINT = (
    "A permission is one of tasks:read, tasks:write, documents:read, documents:write, "
    "events:read, events:write, projects:read, code:read, notifications:send, network:<host> "
    "or tools:<tool name>"
)


def json_path(loc: tuple[int | str, ...]) -> str:
    """("contributes", "ui", 0, "entry") -> "contributes.ui[0].entry"."""
    out = ""
    for part in loc:
        if isinstance(part, int):
            out += f"[{part}]"
        else:
            out += f".{part}" if out else str(part)
    return out


def _hint(loc: tuple[int | str, ...], pattern: str) -> str:
    name = next((p for p in reversed(loc) if isinstance(p, str)), "")
    if len(loc) == 1 and name == "id":
        return _ID_HINT
    if name == "id" or (
        name in ("skills", "page", "script", "template", "ui") and pattern == ITEM_ID_PATTERN
    ):
        return _ITEM_ID_HINT
    if "permissions" in loc:
        return _PERMISSION_HINT
    return _PATTERN_HINTS.get(name, f"It must match {pattern}")


def _message(error: Any) -> str:
    """One pydantic error, said for a person."""
    kind = error["type"]
    ctx = error.get("ctx") or {}
    loc = tuple(error["loc"])
    if kind == "extra_forbidden":
        return (
            f"Anemo doesn't know “{loc[-1]}” here. Remove it or check its spelling (fields "
            "this version of Anemo doesn't know are refused, so a plugin never half-works)."
        )
    if kind == "missing":
        return "This is required."
    if kind == "string_too_long":
        return f"This is too long: at most {ctx.get('max_length')} characters."
    if kind == "string_too_short":
        if ctx.get("min_length") == 1:
            return "This can't be empty."
        return f"This is too short: at least {ctx.get('min_length')} characters."
    if kind == "too_long":
        return f"This has too many entries: at most {ctx.get('max_length')}."
    if kind == "too_short":
        return f"This needs at least {ctx.get('min_length')} entries."
    if kind == "string_pattern_mismatch":
        return f"“{error.get('input')}” isn't valid. {_hint(loc, str(ctx.get('pattern')))}."
    if kind in ("literal_error", "enum"):
        return f"This must be {ctx.get('expected')}."
    if kind == "union_tag_invalid":
        return f"The type must be {ctx.get('expected_tags')}."
    msg = str(error.get("msg", "is not valid"))
    return msg[0].upper() + msg[1:] + ("" if msg.endswith(".") else ".")


def _strip_union_tags(loc: tuple[int | str, ...]) -> tuple[int | str, ...]:
    """Pydantic puts the chosen union member in the location ("action", "openPage",
    "page"); the JSON has no such level."""
    tags = {
        "openPage",
        "runScript",
        "newFromTemplate",
        "sendToUi",
        "str",
        "Schedule",
        "literal['manual']",
    }
    return tuple(
        p for p in loc if not (isinstance(p, str) and (p in tags or p.startswith("literal[")))
    )


def problems_of(exc: ValidationError) -> list[ManifestProblem]:
    found: list[ManifestProblem] = []
    for error in exc.errors():
        loc = _strip_union_tags(tuple(error["loc"]))
        found.append(ManifestProblem(json_path(loc), _message({**error, "loc": loc})))
    return found


# -- references ---------------------------------------------------------------------------


def _unique_ids(manifest: Manifest) -> list[ManifestProblem]:
    found: list[ManifestProblem] = []
    for kind in Contributes.model_fields:
        if kind == "tools":
            continue  # named by `name`, checked with the tools (check_references)
        items: list[Item] = getattr(manifest.contributes, kind)
        seen: set[str] = set()
        alias = to_camel(kind)
        for i, item in enumerate(items):
            if item.id in seen:
                found.append(
                    ManifestProblem(
                        f"contributes.{alias}[{i}].id",
                        f"The id “{item.id}” is used twice in {alias}: ids must be unique within "
                        "their kind.",
                    )
                )
            seen.add(item.id)
    return found


def _file(
    paths: set[str], field: str, path: str | None, suffixes: tuple[str, ...], what: str
) -> list[ManifestProblem]:
    if path is None:
        return []
    if path not in paths:
        return [ManifestProblem(field, f"The file “{path}” isn't in the package.")]
    if not path.lower().endswith(suffixes):
        return [ManifestProblem(field, f"{what} must be a {' or '.join(suffixes)} file.")]
    return []


def check_references(manifest: Manifest, paths: set[str]) -> list[ManifestProblem]:
    """Everything a manifest names must be in the package or in the manifest itself."""
    c = manifest.contributes
    found = _unique_ids(manifest)
    found += _file(paths, "icon", manifest.icon, (".png", ".webp"), "The icon")
    found += _file(paths, "readme", manifest.readme, (".md",), "The readme")

    settings_slots = 0
    overlay_slots = 0
    island_slots = 0
    for i, ui in enumerate(c.ui):
        at = f"contributes.ui[{i}]"
        found += _file(paths, f"{at}.entry", ui.entry, (".html",), "A UI entry")
        if ui.entry is None and ui.slot != "island":
            found.append(ManifestProblem(f"{at}.entry", "This is required."))
        if ui.slot == "island":
            island_slots += 1
            if island_slots > 1:
                found.append(
                    ManifestProblem(f"{at}.slot", "A plugin has at most one island activity.")
                )
            if not ui.title:
                found.append(
                    ManifestProblem(
                        f"{at}.title",
                        "An island activity needs a title (Settings > Island lists it).",
                    )
                )
        if ui.slot == "object.panel" and not ui.objects:
            found.append(
                ManifestProblem(
                    f"{at}.objects",
                    "A panel says where it appears: objects is a list of task, document, event.",
                )
            )
        if ui.slot != "object.panel" and ui.objects is not None:
            found.append(ManifestProblem(f"{at}.objects", "Only an object.panel has objects."))
        if ui.slot == "chat.block":
            if not ui.fence:
                found.append(
                    ManifestProblem(
                        f"{at}.fence",
                        "A chat.block names the fenced code block language it draws (fence).",
                    )
                )
            elif ui.fence in RESERVED_FENCES:
                found.append(
                    ManifestProblem(
                        f"{at}.fence",
                        f"Anemo draws “{ui.fence}” blocks itself: choose another fence name.",
                    )
                )
        elif ui.fence is not None:
            found.append(ManifestProblem(f"{at}.fence", "Only a chat.block has a fence."))
        if ui.slot == "settings":
            settings_slots += 1
            if settings_slots > 1:
                found.append(ManifestProblem(f"{at}.slot", "A plugin has at most one settings UI."))
        if ui.slot == "overlay":
            overlay_slots += 1
            if overlay_slots > 1:
                found.append(ManifestProblem(f"{at}.slot", "A plugin has at most one overlay UI."))
        if ui.slot == "page" and not ui.title:
            found.append(
                ManifestProblem(f"{at}.title", "A page needs a title (the menu shows it).")
            )
        if ui.slot == "code.panel" and not ui.title:
            found.append(
                ManifestProblem(
                    f"{at}.title", "A code.panel needs a title (its tab on the Code page shows it)."
                )
            )
        if ui.slot == "home.widget" and not ui.title:
            found.append(
                ManifestProblem(
                    f"{at}.title", "A home.widget needs a title (Home's widget tray shows it)."
                )
            )
        if ui.sizes is not None and ui.slot != "home.widget":
            found.append(ManifestProblem(f"{at}.sizes", "Only a home.widget has sizes."))
        if ui.height is not None and ui.slot not in ("object.panel", "chat.block", "island"):
            found.append(
                ManifestProblem(f"{at}.height", "Only panels and chat blocks have a height.")
            )

    for i, template in enumerate(c.templates):
        at = f"contributes.templates[{i}]"
        if template.kind == "document":
            if template.file is None:
                found.append(
                    ManifestProblem(f"{at}.file", "A document template needs a Markdown file.")
                )
            found += _file(paths, f"{at}.file", template.file, (".md",), "A document template")
            if template.task is not None:
                found.append(ManifestProblem(f"{at}.task", "Only a task template has task."))
        else:
            if template.task is None:
                found.append(
                    ManifestProblem(f"{at}.task", "A task template needs task: {title, ...}.")
                )
            if template.file is not None:
                found.append(ManifestProblem(f"{at}.file", "Only a document template has a file."))

    for i, script in enumerate(c.scripts):
        found += _file(paths, f"contributes.scripts[{i}].file", script.file, (".ts",), "A script")

    skill_ids = {s.id for s in c.skills}
    for i, skill in enumerate(c.skills):
        found += _file(paths, f"contributes.skills[{i}].file", skill.file, (".md",), "A skill")
    for i, profile in enumerate(c.profiles):
        for j, name in enumerate(profile.skills):
            if name not in skill_ids:
                found.append(
                    ManifestProblem(
                        f"contributes.profiles[{i}].skills[{j}]",
                        f"There is no skill “{name}” in this plugin's contributes.skills.",
                    )
                )

    for i, server in enumerate(c.mcp_servers):
        at = f"contributes.mcpServers[{i}]"
        if server.transport == "stdio":
            if not (server.command or "").strip():
                found.append(ManifestProblem(f"{at}.command", "A stdio server needs a command."))
            if server.url is not None:
                found.append(ManifestProblem(f"{at}.url", "A stdio server has no url."))
        else:
            if not (server.url or "").lower().startswith("https://"):
                found.append(ManifestProblem(f"{at}.url", "A remote server needs an https:// url."))
            if server.command is not None or server.args:
                found.append(
                    ManifestProblem(f"{at}.command", "Only a stdio server has a command and args.")
                )

    pages = {u.id for u in c.ui if u.slot == "page"}
    uis = {u.id for u in c.ui}
    scripts = {s.id for s in c.scripts}
    templates = {t.id for t in c.templates}
    for i, command in enumerate(c.commands):
        at = f"contributes.commands[{i}].action"
        action = command.action
        if isinstance(action, OpenPage) and action.page not in pages:
            found.append(
                ManifestProblem(
                    f"{at}.page", f"There is no page UI “{action.page}” in contributes.ui."
                )
            )
        if isinstance(action, RunScript):
            if action.script not in scripts:
                found.append(
                    ManifestProblem(
                        f"{at}.script",
                        f"There is no script “{action.script}” in contributes.scripts.",
                    )
                )
            if len(json.dumps(action.input)) > 10_000:
                found.append(
                    ManifestProblem(f"{at}.input", "The input is too large (10,000 characters).")
                )
        if isinstance(action, SendToUi) and action.ui not in uis:
            found.append(
                ManifestProblem(f"{at}.ui", f"There is no UI “{action.ui}” in contributes.ui.")
            )
        if isinstance(action, NewFromTemplate) and action.template not in templates:
            found.append(
                ManifestProblem(
                    f"{at}.template",
                    f"There is no template “{action.template}” in contributes.templates.",
                )
            )

    declared = [s.name for s in manifest.secrets]
    for i, secret in enumerate(manifest.secrets):
        if secret.name in declared[:i]:
            found.append(
                ManifestProblem(
                    f"secrets[{i}].name", f"The secret {secret.name} is declared twice."
                )
            )
    for i, script in enumerate(c.scripts):
        for j, name in enumerate(script.secrets):
            if name not in declared:
                found.append(
                    ManifestProblem(
                        f"contributes.scripts[{i}].secrets[{j}]",
                        f"There is no secret {name} in secrets: a plugin's scripts use the "
                        "plugin's secrets, so declare it there.",
                    )
                )
    script_ids = {s.id for s in c.scripts}
    for i, trigger in enumerate(c.triggers):
        at = f"contributes.triggers[{i}]"
        if trigger.script not in script_ids:
            found.append(
                ManifestProblem(
                    f"{at}.script", f"There is no script “{trigger.script}” in contributes.scripts."
                )
            )
        if trigger.webhook == (trigger.event is not None):
            found.append(
                ManifestProblem(
                    at, "A trigger has either an event (e.g. task.created) or webhook: true."
                )
            )
        elif trigger.event is not None:
            known = trigger_catalogue.get(trigger.event)
            if known is None or trigger.event == "webhook.received":
                found.append(
                    ManifestProblem(
                        f"{at}.event",
                        f"Anemo has no event “{trigger.event}” for a plugin trigger: one of "
                        + ", ".join(n for n in trigger_catalogue.names() if n != "webhook.received")
                        + " (for incoming requests use webhook: true).",
                    )
                )
            else:
                try:
                    trigger_matching.check_filter(known, trigger.filter)
                except ValueError as exc:
                    found.append(ManifestProblem(f"{at}.filter", f"{exc}."))
        elif trigger.filter:
            found.append(ManifestProblem(f"{at}.filter", "A webhook trigger has no filter."))

    tool_names: set[str] = set()
    for i, tool in enumerate(c.tools):
        at = f"contributes.tools[{i}]"
        if tool.script not in script_ids:
            found.append(
                ManifestProblem(
                    f"{at}.script", f"There is no script “{tool.script}” in contributes.scripts."
                )
            )
        if tool.name in tool_names:
            found.append(ManifestProblem(f"{at}.name", f"The tool {tool.name} is declared twice."))
        tool_names.add(tool.name)
        full = agent_tool_name(manifest.id, tool.name)
        if len(full) > MAX_TOOL_NAME:
            found.append(
                ManifestProblem(
                    f"{at}.name",
                    f"Agents would call it {full}, which is longer than {MAX_TOOL_NAME} "
                    "characters: choose a shorter name.",
                )
            )
        found += _schema_problems(f"{at}.inputSchema", tool.input_schema)

    for i, oauth in enumerate(c.oauth):
        at = f"contributes.oauth[{i}]"
        authorize, token, _ = oauth.urls()
        if not authorize or not token:
            found.append(
                ManifestProblem(
                    at, "A generic provider needs authorizeUrl and tokenUrl (https:// addresses)."
                )
            )
        named: list[tuple[str, str | None]] = [
            ("clientIdSecret", oauth.client_id_secret),
            ("clientSecretSecret", oauth.client_secret_secret),
        ]
        for key, secret_name in named:
            if secret_name is not None and secret_name not in declared:
                found.append(
                    ManifestProblem(
                        f"{at}.{key}",
                        f"There is no secret {secret_name} in secrets: declare it "
                        "there, so the user can enter it in the plugin's settings.",
                    )
                )

    # A view's property keys that aren't declared here must exist in Anemo: checked at
    # install (view_keys below), where the database is at hand.
    for i, view in enumerate(c.views):
        if view.layout == "board" and not view.query.group_by:
            found.append(
                ManifestProblem(
                    f"contributes.views[{i}].query.group_by",
                    "A board groups by a select property: set group_by.",
                )
            )
    return found


def _schema_problems(field: str, schema: dict[str, Any]) -> list[ManifestProblem]:
    """A tool's input schema: a valid JSON Schema of an object, at most 8,000 characters."""
    from jsonschema import Draft202012Validator
    from jsonschema.exceptions import SchemaError

    if len(json.dumps(schema)) > MAX_SCHEMA_CHARS:
        return [
            ManifestProblem(
                field, f"The schema is too long: at most {MAX_SCHEMA_CHARS:,} characters."
            )
        ]
    if schema.get("type") != "object":
        return [ManifestProblem(field, 'A tool\'s input is an object: give "type": "object".')]
    try:
        Draft202012Validator.check_schema(schema)
    except SchemaError as exc:
        return [ManifestProblem(field, f"This isn't a valid JSON Schema: {exc.message[:200]}.")]
    return []

"""The computers an agent can use (tools/builtin/computer.py): who is online, their
permission levels, grants and approval options, and how they show in the turn context."""

import hashlib
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select

from app.core.db import get_sessionmaker
from app.features.devices import permissions as perms
from app.features.devices import profiles as device_profiles
from app.features.devices import relay
from app.features.runs.models import Approval
from app.policy.computer_risk import is_powershell
from app.policy.models import Decision, Risk
from app.tools.base import ToolContext

SEE = "computer.see"
ACT = "computer.act"
SHELL = "computer.shell"
COMPUTER_CAPS = (SEE, ACT, SHELL)

# How long the worker waits for an answer (CONTRACTS-devices.md §1): 90 s, and for
# PowerShell the command's own timeout plus 15 s.
SEND_TIMEOUT_S = 90.0
SHELL_DEFAULT_TIMEOUT_S = 60
SHELL_MAX_TIMEOUT_S = 600
SHELL_GRACE_S = 15

STOPPED = "The user stopped control"
WATCHED_ASKS = "an action on a watched computer"
NO_TYPING_SECRETS = (
    "That is a password field: you may not type into it. Ask the user to type the password "
    "themselves, then continue."
)
DEVICE_DESCRIPTION = "The computer's name, as listed in the turn context (case doesn't matter)"

DEVICES = "computers"  # ctx.state: {casefolded name: device info}, refreshed every step
CONTROLS = "computer_controls"  # ctx.state: {casefolded name: {ref: description}}
PASSWORDS = "computer_passwords"  # ctx.state: {casefolded name: refs of password fields}
WINDOWS = "computer_windows"  # ctx.state: {casefolded name: {window ref: title}}
ANALYSES = "computer_shell_analyses"  # ctx.state: {device id + command hash: shell.analyze answer}
_GRANTS = "computer_device_grants"  # ctx.state: {device id: [active "next hour" grants]}
TOUCHED = "computer_touched_folders"  # ctx.state: folders this run changed on computers
USED_GRANT = (
    "computer_used_grant"  # ctx.state: {device id + command hash: the grant that allowed it}
)
# How long the server waits for the device's analysis before falling back (spec 25 §6.1).
ANALYZE_TIMEOUT_S = 3.0
NOT_CHECKED = " (Anemo Desktop couldn't check this command, so the old rules decided)"


def computer_key(name: str) -> str:
    return name.strip().casefold()


def _info(device: relay.DeviceInfo) -> dict[str, Any]:
    return {
        "id": str(device.id),
        "name": device.name,
        "kind": device.kind,
        "trust": device.trust,
        "control": device.control,
        "shell": device.shell,
        "platform": device.platform,
        "shell_kind": device.shell_kind,
        "files": device.files,
        "profile_name": device.profile_name,
        "preset": device.preset,
        "categories": perms.categories_for(device.categories, device.trust),
        "capabilities": list(device.capabilities),
        "permissions_version": device.permissions_version,
        "relevance_check": device.relevance_check,
        "automations_unrestricted": device.automations_unrestricted,
    }


def is_watched(level: dict[str, perms.Level]) -> bool:
    """The levels of the Watched preset (messages then say "a watched computer")."""
    return level == perms.PRESETS["watched"].categories


def levels(device: dict[str, Any] | None) -> dict[str, perms.Level]:
    """The category levels of a device the last refresh saw. One it didn't see counts as
    Watched (asked about), and run() checks it live."""
    if device is None:
        return dict(perms.PRESETS["watched"].categories)
    found = device.get("categories")
    return dict(found) if found else perms.categories_for(None, device.get("trust"))


def device_layer(
    device: dict[str, Any] | None, category: perms.Category, what: str
) -> tuple[Decision | None, str | None, str | None]:
    """(device_decision, its reason, blocked) of an action in `category` on this device.
    "folders" is decided by the work folders, which needs the Desktop analyser; until the
    device has one, it is left to the policy as Trusted (legacy) does (spec 25 §6.1)."""
    level = levels(device)[category]
    name = device["name"] if device else "this computer"
    profile = (device or {}).get("profile_name") or "Watched"
    if level == "deny":
        if is_watched(levels(device)):
            return None, None, f"{what} is not offered on the watched computer “{name}”"
        return None, None, f"{what} is not allowed on “{name}” (profile {profile})"
    if level == "ask":
        return "ask", f"profile {profile} of “{name}” asks first", None
    if level == "allow":
        return "allow", f"profile {profile} of “{name}”", None
    return None, None, None


async def online_devices() -> list[relay.DeviceInfo]:
    """The devices online now; none when the list can't be read."""
    try:
        return await relay.list_online()
    except Exception:  # noqa: BLE001 - an unreadable list means "nothing is online"
        return []


async def refresh(ctx: ToolContext) -> None:
    """Remember which devices are online now, with their trust and the client's switches,
    for the next `actions()`. Called by the agent loop before every step when the computer
    tools are offered."""
    found = {computer_key(d.name): _info(d) for d in await online_devices()}
    if ctx.automation_id is not None:
        for info in found.values():
            as_automation(info)
    ctx.state[DEVICES] = found


def as_automation(info: dict[str, Any]) -> None:
    """An automation on an Unrestricted computer works as Scoped with the same work folders,
    unless its "Unrestricted for automations" switch is on (spec 25 §9)."""
    if info.get("preset") == "unrestricted" and not info.get("automations_unrestricted"):
        info["categories"] = {**perms.PRESETS["scoped"].categories, "see": "allow"}
        info["profile_name"] = (
            f"{info.get('profile_name') or 'Unrestricted'} (as Scoped for automations)"
        )


_OS_NAMES = {"windows": "Windows", "macos": "macOS"}
_SHELL_NAMES = {"powershell": "PowerShell", "pwsh": "PowerShell", "zsh": "zsh", "bash": "bash"}


def shell_name(shell_kind: object) -> str:
    """The shell's name for the model and the user: PowerShell, zsh or bash."""
    return _SHELL_NAMES.get(str(shell_kind), "PowerShell")


def _profile_label(device: relay.DeviceInfo) -> str:
    """ "profile Scoped (writes only in work folders)": short, it is in every request. The
    profiles the migration gives (Watched, Trusted (legacy)) read as before: "watched",
    "trusted"."""
    if device.preset in ("watched", "legacy") or not device.profile_name:
        return device.trust
    hint = perms.preset_hint(device.preset)
    return f"profile {device.profile_name}" + (f" ({hint})" if hint else "")


def line(device: relay.DeviceInfo) -> str:
    if device.kind != "computer":
        return f"- {device.name}: phone (not controllable)"
    shell = shell_name(device.shell_kind)
    level = perms.categories_for(device.categories, device.trust)
    asks = ", every action is asked" if level["act"] == "ask" else ""
    if not device.control:
        control = "control is off (looking only)"
    elif level["shell"] == "deny":
        control = f"control allowed{asks}; no {shell}"
    elif device.shell:
        control = f"control allowed{asks}, {shell} on"
    else:
        control = f"control allowed{asks}, {shell} off"
    # Files (device_file_get / device_file_put): when the profile allows them and the
    # computer offers them.
    files = ", files on" if level["files"] != "deny" and device.files else ""
    profile = _profile_label(device)
    if device.platform == "windows" and is_powershell(device.shell_kind):
        # A Windows computer reads as it always did: its shell is PowerShell.
        return f"- {device.name}: computer, {profile}, {control}{files}"
    system = _OS_NAMES.get(device.platform, device.platform)
    return f"- {device.name}: computer ({system}, shell: {shell}), {profile}, {control}{files}"


def turn_context_section(lines: list[str]) -> str:
    """The turn context's part about devices, one line each ("" when none is online)."""
    if not lines:
        return ""
    return (
        "## Devices online now\n"
        "Use a computer with computer_look, computer_act and computer_shell (device = its "
        "name). A computer runs Windows with PowerShell unless its line names another system "
        "and shell. Copy files between a computer and the workspace with device_file_get "
        "and device_file_put when its line says files on.\n" + "\n".join(lines)
    )


def computer_known(ctx: ToolContext, name: str) -> dict[str, Any] | None:
    found: dict[str, Any] | None = (ctx.state.get(DEVICES) or {}).get(computer_key(name))
    return found


def known_device(ctx: ToolContext, name: str) -> dict[str, Any] | None:
    """What the last refresh saw of the device of this name ({id, name, kind, trust,
    control, shell, platform, shell_kind, files}), or None (not online then, or no computer tool
    was offered)."""
    return computer_known(ctx, name)


def resource(ctx: ToolContext, name: str) -> str:
    """What an "allow for this run" approval is scoped to: the device, by its id (a name
    may contain "/", which would widen the approval to other devices)."""
    device = computer_known(ctx, name)
    return f"device:{device['id']}" if device else "device:unknown"


def analysis_key(device_id: str, command: str) -> str:
    return f"{device_id}:{hashlib.sha256(command.encode()).hexdigest()}"


def analysis_for(ctx: ToolContext, device: dict[str, Any], command: str) -> dict[str, Any] | None:
    """The device's `shell.analyze` answer for this command, when there is a usable one."""
    found = (ctx.state.get(ANALYSES) or {}).get(analysis_key(device["id"], command))
    if isinstance(found, dict) and found.get("verdict") in ("allow", "ask", "deny"):
        return found
    return None


def risk_of(analysis: dict[str, Any]) -> Risk:
    """The analysis as the Agent Permissions' risk: no change is safe, an allowed change
    moderate, and anything the device asks about or refuses dangerous."""
    if analysis.get("verdict") != "allow":
        return "dangerous"
    effects = analysis.get("effects") or []
    changes = any(isinstance(e, dict) and e.get("kind") != "read" for e in effects)
    return "moderate" if changes or analysis.get("unknown") else "safe"


async def decision_fields(ctx: ToolContext, device: Any, command: str) -> dict[str, Any]:
    """What `shell` carries about the decision (spec 25 §6.1 step 5): the approval the user
    gave, or the rule that allowed it, and the profile version it was decided with."""
    fields: dict[str, Any] = {"profile_version": getattr(device, "permissions_version", 0)}
    approval = await _approval_of(ctx)
    used = (ctx.state.get(USED_GRANT) or {}).get(analysis_key(str(device.id), command))
    if approval is not None:
        fields["approval"] = approval
    elif used is not None:
        fields["approval"] = {"id": str(used.get("approval_id") or used["id"]), "scope": "hour"}
    else:
        known = computer_known(ctx, device.name)
        analysis = analysis_for(ctx, known, command) if known is not None else None
        rule = str((analysis or {}).get("rule") or "as the Agent Permissions say")
        fields["auto"] = {"rule": rule[:300]}
    return fields


async def _approval_of(ctx: ToolContext) -> dict[str, Any] | None:
    """The user's approval of this call, if it needed one."""
    if ctx.call_id is None:
        return None
    async with get_sessionmaker()() as db:
        approval = await db.scalar(
            select(Approval)
            .where(Approval.tool_call_id == ctx.call_id, Approval.status == "approved")
            .order_by(Approval.decided_at.desc())
            .limit(1)
        )
    if approval is None:
        return None
    scope = approval.scope if approval.scope in ("folder", "hour", "command") else "once"
    return {"id": str(approval.id), "scope": scope}


async def load_grants(ctx: ToolContext, device_id: str) -> None:
    """The device's active "next hour" grants, for `actions()`. Never in an automation run
    (spec 25 §9: automations use the profile and its work folders, never these grants)."""
    if ctx.automation_id is not None:
        return
    async with get_sessionmaker()() as db:
        rows = await device_profiles.active_grants(db, uuid.UUID(device_id))
    ctx.state.setdefault(_GRANTS, {})[device_id] = [
        {
            "id": str(g.id),
            "folder": g.folder,
            "command_hash": g.command_hash,
            "approval_id": str(g.approval_id) if g.approval_id else None,
            "expires_at": g.expires_at.timestamp(),
        }
        for g in rows
    ]


def grant_for(
    ctx: ToolContext, device: dict[str, Any], command: str, analysis: dict[str, Any]
) -> dict[str, Any] | None:
    """An active grant that covers this command: the exact command (by its hash), or a
    folder that holds every write, delete and run of a command the device could read and
    that touches no protected folder (spec 25 §6.2)."""
    now = datetime.now(UTC).timestamp()
    grants = [
        g for g in (ctx.state.get(_GRANTS) or {}).get(device["id"], []) if g["expires_at"] > now
    ]
    digest = hashlib.sha256(command.encode()).hexdigest()
    for grant in grants:
        if grant.get("command_hash") == digest:
            return grant
    effects = [e for e in analysis.get("effects") or [] if isinstance(e, dict)]
    if analysis.get("unknown") or any(e.get("protected") for e in effects):
        return None
    changes = [str(e.get("path") or "") for e in effects if e.get("kind") != "read"]
    if not changes:
        return None
    for grant in grants:
        folder = grant.get("folder")
        if folder and all(_win_inside_or_same(folder, path) for path in changes):
            return grant
    return None


def _win_inside_or_same(folder: str, path: str) -> bool:
    a, b = folder.rstrip("\\").casefold(), path.rstrip("\\").casefold()
    return b == a or b.startswith(a + "\\")


def approval_options(
    device: dict[str, Any], command: str, analysis: dict[str, Any], level: str
) -> dict[str, Any]:
    """What the approval of this command offers (spec 25 §6.2): Once always; This folder and
    The next hour for a command the device could read, in a folder that isn't protected;
    "this exact command" for one it couldn't read."""
    folder = analysis.get("folder") if level == "folders" else None
    opaque = bool(analysis.get("unknown"))
    if opaque:
        scopes = ["once", "command"]
    elif folder:
        scopes = ["once", "folder", "hour"]
    else:
        scopes = ["once"]
    effects = [
        {"kind": str(e.get("kind")), "path": str(e.get("path"))[:400]}
        for e in (analysis.get("effects") or [])[:20]
        if isinstance(e, dict)
    ]
    return {
        "device_id": device["id"],
        "device_name": device["name"],
        "rule": str(analysis.get("rule") or "")[:300],
        "effects": effects,
        "unknown": [str(u)[:200] for u in (analysis.get("unknown") or [])[:5]],
        "folder": folder,
        "parent_folder": analysis.get("parent_folder") if folder else None,
        "scopes": scopes,
        "command_hash": hashlib.sha256(command.encode()).hexdigest(),
    }


def blocked_for_acting(ctx: ToolContext, name: str) -> str | None:
    """Why acting on this device is not possible now, from the last refresh. A device the
    refresh didn't see is not blocked (it may have come online during this step): it is
    treated as watched, and `run()` checks it live."""
    device = computer_known(ctx, name)
    if device is None:
        return None
    if device["kind"] != "computer":
        return f"“{device['name']}” is a phone, not a computer"
    if not device["control"]:
        return f"Control is switched off on “{device['name']}” (Allow control in Anemo Desktop)"
    return None


# -- what the model reads ---------------------------------------------------------

# Caps on what a client sends, before any of it reaches the model (device-contracts §3).

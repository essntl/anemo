"""What a computer's screen looks like to the agent (tools/builtin/computer.py): cleaning
and rendering the window state, remembering controls and windows, checking a call and
sending it to the device."""

import asyncio
import base64
import binascii
from dataclasses import dataclass
from typing import Any, Literal

from app.core.db import get_sessionmaker
from app.features.attachments import images
from app.features.devices import permissions as perms
from app.features.devices import relay
from app.features.devices import service as devices
from app.policy.computer_risk import is_powershell
from app.tools.base import ToolContext, ToolResult
from app.tools.builtin.computer_devices import (
    CONTROLS,
    DEVICES,
    PASSWORDS,
    STOPPED,
    WINDOWS,
    computer_key,
    computer_known,
    is_watched,
    levels,
    shell_name,
)
from app.tools.builtin.web import UNTRUSTED

MAX_CONTROLS = 300
MAX_TEXT = 12_000  # the window's text (the controls come on top of it)
MAX_WINDOWS = 200
MAX_LABEL = 300  # a title, an app, a control's role or name
MAX_VALUE = 1_000  # a control's value, a note
MAX_REF = 40
SHELL_HEAD = 8_000
SHELL_TAIL = 4_000


def _cut(value: Any, limit: int) -> str | None:
    if value is None:
        return None
    text = str(value)
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _clean_window(window: Any) -> dict[str, Any]:
    if not isinstance(window, dict):
        return {}
    return {
        "ref": _cut(window.get("ref"), MAX_REF),
        "title": _cut(window.get("title"), MAX_LABEL),
        "app": _cut(window.get("app"), MAX_LABEL),
        **({"minimized": bool(window["minimized"])} if "minimized" in window else {}),
    }


def _clean_control(control: dict[str, Any]) -> dict[str, Any]:
    password = bool(control.get("password"))
    return {
        "ref": _cut(control.get("ref"), MAX_REF),
        "role": _cut(control.get("role"), MAX_LABEL),
        "name": _cut(control.get("name"), MAX_LABEL),
        # A password field's value never reaches the model, whatever the client sent.
        "value": None if password else _cut(control.get("value"), MAX_VALUE),
        "enabled": control.get("enabled") is not False,
        "password": password,
    }


def clean_state(state: dict[str, Any]) -> dict[str, Any]:
    """The client's `state`, capped, and without the values of password fields."""
    controls = [c for c in state.get("controls") or [] if isinstance(c, dict)]
    text = str(state.get("text") or "")
    screenshot = state.get("screenshot")
    return {
        "window": _clean_window(state.get("window")),
        "screenshot": screenshot if isinstance(screenshot, str) else "",
        "scale": state.get("scale"),
        "controls": [_clean_control(c) for c in controls[:MAX_CONTROLS]],
        "text": text[:MAX_TEXT],
        "truncated": bool(state.get("truncated"))
        or len(controls) > MAX_CONTROLS
        or len(text) > MAX_TEXT,
        "note": _cut(state.get("note"), MAX_VALUE),
    }


def clean_windows(state: dict[str, Any]) -> list[dict[str, Any]]:
    windows = [w for w in state.get("windows") or [] if isinstance(w, dict)]
    return [_clean_window(w) for w in windows[:MAX_WINDOWS]]


def head_tail(text: str, head: int = SHELL_HEAD, tail: int = SHELL_TAIL) -> str:
    """At most head + tail characters: the start and the end (the contract's shell output)."""
    if len(text) <= head + tail:
        return text
    left_out = len(text) - head - tail
    return f"{text[:head]}\n… [{left_out} characters left out] …\n{text[-tail:]}"


def _control_line(control: dict[str, Any]) -> str:
    role = control.get("role") or "control"
    name = control.get("name") or ""
    parts = [f"[{control.get('ref')}] {role}"]
    if name:
        parts.append(f"“{name}”")
    if control.get("value") not in (None, "") and not control.get("password"):
        parts.append(f"= “{control['value']}”")
    if control.get("enabled") is False:
        parts.append("(disabled)")
    if control.get("password"):
        parts.append("(password field: ask the user to type it)")
    return " ".join(parts)


def render(device: str, state: dict[str, Any]) -> str:
    """The window as the model reads it."""
    window = state.get("window") or {}
    lines = [f"Computer: {device}"]
    if window:
        lines.append(
            f"Window: {window.get('title') or '(no title)'} ({window.get('app') or '?'}), "
            f"ref {window.get('ref') or '?'}"
        )
    if state.get("note"):
        lines.append(f"Note: {state['note']}")
    if state.get("scale"):
        lines.append(
            "Coordinates (x, y) are in screenshot pixels; prefer a control's ref when it has one."
        )
    controls = state.get("controls") or []
    lines += ["", f"Controls (use the ref with computer_act) {UNTRUSTED}"]
    lines += [_control_line(c) for c in controls if isinstance(c, dict)] or ["(none)"]
    text = state.get("text") or ""
    lines += ["", f"Window text {UNTRUSTED}", text or "(no text)"]
    if state.get("truncated"):
        lines.append("[... cut off: the window has more controls or text]")
    lines.append("Refs are valid until your next command on this computer.")
    return "\n".join(lines)


def render_windows(device: str, windows: list[dict[str, Any]]) -> str:
    lines = [f"Open windows on {device} {UNTRUSTED}"]
    for w in windows:
        minimized = " (minimized)" if w.get("minimized") else ""
        lines.append(
            f"[{w.get('ref')}] {w.get('title') or '(no title)'} ({w.get('app') or '?'}){minimized}"
        )
    if not windows:
        lines.append("(none)")
    lines.append("Use computer_look with what='window' and window_ref, or focus_window.")
    return "\n".join(lines)


def remember(ctx: ToolContext, device: str, state: dict[str, Any]) -> None:
    """Keep the controls, so the next approval can say what is clicked or typed into, and
    the password fields, which are never typed into."""
    names: dict[str, str] = {}
    passwords: set[str] = set()
    for control in state.get("controls") or []:
        if not isinstance(control, dict) or not control.get("ref"):
            continue
        ref = str(control["ref"])
        role = control.get("role") or "control"
        names[ref] = f"{role} “{control['name']}”" if control.get("name") else f"{role} {ref}"
        if control.get("password"):
            passwords.add(ref)
    ctx.state.setdefault(CONTROLS, {})[computer_key(device)] = names
    ctx.state.setdefault(PASSWORDS, {})[computer_key(device)] = passwords


def remember_windows(ctx: ToolContext, device: str, windows: list[dict[str, Any]]) -> None:
    titles = {str(w["ref"]): str(w.get("title") or "") for w in windows if w.get("ref")}
    ctx.state.setdefault(WINDOWS, {})[computer_key(device)] = titles


def computer_control(ctx: ToolContext, device: str, ref: str) -> str:
    names: dict[str, str] = (ctx.state.get(CONTROLS) or {}).get(computer_key(device)) or {}
    return names.get(ref, f"control {ref}")


def computer_window(ctx: ToolContext, device: str, ref: str) -> str:
    titles: dict[str, str] = (ctx.state.get(WINDOWS) or {}).get(computer_key(device)) or {}
    title = titles.get(ref)
    return f"the window “{title}”" if title else f"window {ref}"


def is_password(ctx: ToolContext, device: str, ref: str | None) -> bool:
    if ref is None:
        return False
    return ref in ((ctx.state.get(PASSWORDS) or {}).get(computer_key(device)) or set())


def short(text: str, n: int = 60) -> str:
    one_line = " ".join(text.split())
    return one_line if len(one_line) <= n else one_line[: n - 1] + "…"


async def computer_screenshot(
    ctx: ToolContext, state: dict[str, Any]
) -> tuple[str | None, dict[str, Any]]:
    """Stores the step's screenshot. Returns (attachment id, data for the timeline)."""
    raw = state.get("screenshot") or ""
    if not raw:
        return None, {}
    try:
        image = await asyncio.to_thread(images.prepare, base64.b64decode(raw))
    except (images.NotAnImage, binascii.Error, ValueError):
        return None, {}
    attachment_id = await ctx.add_image("computer.jpg", image)
    shown = {"attachment_id": attachment_id, "width": image.width, "height": image.height}
    return attachment_id, {"image": shown}


# -- sending a command -------------------------------------------------------------

Need = Literal["see", "act", "shell"]


async def check(ctx: ToolContext, name: str, need: Need) -> tuple[Any, str] | ToolResult:
    """The device, checked live just before a command: it exists, is a computer, is
    online, and allows what the command needs. Returns (device, its display name) or the
    error for the model. Updates what `actions()` decides from."""
    async with get_sessionmaker()() as db:
        device = await devices.by_name(db, name)
        live = await devices.levels_of(db, device) if device is not None else None
    online = [d["name"] for d in (ctx.state.get(DEVICES) or {}).values()]
    if device is None or device.kind != "computer":
        listing = ", ".join(online) or "none"
        return ToolResult(
            content=f"There is no computer named “{name}”. Computers online now: {listing}.",
            is_error=True,
        )
    offer = await relay.online(device.id)  # the 90-second rule (CONTRACTS-devices.md §1)
    before = computer_known(ctx, name)  # what actions() decided from (this step's list)
    if offer is None:
        (ctx.state.get(DEVICES) or {}).pop(computer_key(name), None)
        return ToolResult(
            content=f"“{device.name}” isn't connected right now (Anemo Desktop isn't running "
            "or can't reach Anemo). Tell the user, or use another computer.",
            is_error=True,
        )
    # The list actions() decides from is not updated here: within a step it stays what
    # the decisions were made from. The next step reads it again.
    assert live is not None
    if need == "see":
        if live["see"] == "deny":
            return ToolResult(
                content=f"Looking is not allowed on “{device.name}” (its permission profile).",
                is_error=True,
            )
        decided = levels(before)["see"] if before is not None else "policy"
        if perms.stricter(live["see"], decided):
            return _stricter_now(device.name)
        return device, device.name
    if not offer.control:
        return ToolResult(
            content=f"Control is switched off on “{device.name}”: you can only look. Ask the "
            "user to switch on Allow control in Anemo Desktop if you need to act there.",
            is_error=True,
        )
    if need == "shell":
        shell = shell_name(offer.shell_kind)
        if live["shell"] == "deny":
            why = "it is a watched computer" if is_watched(live) else "its profile doesn't allow it"
            return ToolResult(
                content=f"{shell} is not offered on “{device.name}”: {why}. Use computer_act, "
                "or ask the user.",
                is_error=True,
            )
        if not offer.shell:
            return ToolResult(
                content=f"{shell} is switched off in Anemo Desktop on “{device.name}”. Ask "
                "the user to switch it on, or use computer_act.",
                is_error=True,
            )
        if before is not None and is_powershell(before.get("shell_kind")) != is_powershell(
            offer.shell_kind
        ):
            # Rated by the other shell's rules (the device changed meanwhile): rate it again.
            return ToolResult(
                content=f"“{device.name}” now has another shell ({shell}). Call the tool again.",
                is_error=True,
            )
    if before is not None and before.get("id") != str(device.id):
        # Decided for another device of that name (deleted and added again): ask again.
        return ToolResult(
            content=f"“{device.name}” is not the computer this call was checked for. Call the "
            "tool again.",
            is_error=True,
        )
    # A device the decision didn't know counted as watched (asked about). One whose profile
    # became stricter since the decision got no question it now needs: ask now.
    # (An unknown device's act was asked about; its shell went by the policy alone.)
    decided = levels(before)[need] if before is not None else ("ask" if need == "act" else "policy")
    if perms.stricter(live[need], decided):
        return _stricter_now(device.name, watched=is_watched(live))
    if live["act"] == "deny" and need == "act":
        return ToolResult(
            content=f"Acting is not allowed on “{device.name}” (its permission profile).",
            is_error=True,
        )
    return device, device.name


def _stricter_now(name: str, *, watched: bool = False) -> ToolResult:
    if watched:
        return ToolResult(
            content=f"“{name}” is a watched computer now, so the user is asked about every "
            "action there. Call the tool again to ask them.",
            is_error=True,
        )
    return ToolResult(
        content=f"The permission profile of “{name}” is stricter now, so the user may need to "
        "be asked. Call the tool again.",
        is_error=True,
    )


@dataclass
class Stale:
    """The device refused a shell as decided with a newer profile than its copy."""

    message: str


async def send(
    ctx: ToolContext, device: Any, action: str, fields: dict[str, Any], timeout_s: float
) -> Any:
    """One command; a relay error becomes the error the model sees (a `Stale` for a
    shell decided with a newer profile than the device's copy)."""
    try:
        return await relay.send(device.id, action, fields, timeout_s=timeout_s)
    except relay.ProfileStale as exc:
        return Stale(str(exc))
    except relay.Stopped:
        known = computer_known(ctx, device.name)
        if known is not None:
            known["control"] = False
        # The sentence of device-contracts.md §3. Acting there is blocked from now on, until
        # the client offers control again.
        return ToolResult(content=STOPPED, is_error=True)
    except (relay.Refused, relay.ActionFailed, relay.Unavailable) as exc:
        return ToolResult(content=str(exc) or "The computer couldn't do that.", is_error=True)


async def state_result(
    ctx: ToolContext, name: str, state: dict[str, Any], **data: Any
) -> ToolResult:
    """The state after a look or an action: text for the model, the screenshot for the
    timeline (and for the model, when it can see images)."""
    state = clean_state(state)
    remember(ctx, name, state)
    attachment_id, shown = await computer_screenshot(ctx, state)
    window = state.get("window") or {}
    content = render(name, state)
    shown_images: list[str] = []
    if attachment_id is not None:
        if ctx.can_view_images:
            content += f"\n\nThe screenshot follows. {UNTRUSTED}"
            shown_images = [attachment_id]
        else:
            content += "\n\n(A screenshot was saved for the user; this model can't view images.)"
    return ToolResult(
        content=content,
        data={
            "computer": {"device": name, "window": window.get("title"), "app": window.get("app")}
            | data,
            **shown,
        },
        images=shown_images,
    )


# -- computer_look -----------------------------------------------------------------

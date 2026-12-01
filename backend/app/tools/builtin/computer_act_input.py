"""What computer_act takes (tools/builtin/computer.py): its input, keys, and the one-line
summary of an action."""

import re
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from app.tools.base import ToolContext
from app.tools.builtin.browser import KEY_MODIFIERS, clean_key
from app.tools.builtin.computer_devices import DEVICE_DESCRIPTION
from app.tools.builtin.computer_state import computer_control, computer_window, short

ActKind = Literal[
    "click",
    "double_click",
    "right_click",
    "type",
    "press",
    "scroll",
    "focus_window",
    "open",
    "clipboard_set",
]
_CLICKS = ("click", "double_click", "right_click")
# Acting that can send something to someone (a form, a message, Enter in a chat):
# automation runs ask about these unless the automation allows the tool, as in the browser.
REACHES_PEOPLE = {"click", "double_click", "type", "press"}
_WIN = {"win", "windows", "super"}
_CMD = {"cmd", "command"}
_PROGRAM_NAME = re.compile(r"(?:[^\W_]|[ .+-])+")


def is_url(target: str | None) -> bool:
    return bool(target and re.match(r"(?i)^https?://", target))


_FORBIDDEN_KEYS = {"Control+Alt+Delete"}


def clean_computer_key(key: str) -> str:
    """A key as in the browser contract, plus `Win` as a modifier ("win+r" → "Win+r") and
    `Cmd` for a Mac ("cmd+s" → "Cmd+s"; a Mac takes Win as Cmd, Windows refuses Cmd).
    Raises ValueError otherwise; Ctrl+Alt+Del is never pressed."""
    parts = [p.strip() for p in key.split("+")] if key != "+" else [key]
    win = [p for p in parts[:-1] if p.lower() in _WIN]
    cmd = [p for p in parts[:-1] if p.lower() in _CMD]
    if len(win) + len(cmd) > 1:
        raise ValueError(f"'{key}': Win or Cmd only once")
    rest = "+".join(p for p in parts if p not in win and p not in cmd)
    cleaned = clean_key(rest)
    if cleaned in _FORBIDDEN_KEYS or cleaned.startswith("Alt+Control+Delete"):
        raise ValueError("Ctrl+Alt+Del can't be pressed")
    if cmd:
        return f"Cmd+{cleaned}"
    return f"Win+{cleaned}" if win else cleaned


class ActInput(BaseModel):
    device: str = Field(min_length=1, max_length=100, description=DEVICE_DESCRIPTION)
    action: ActKind = Field(
        description="click / double_click / right_click (ref, or x and y); type (text, "
        "optionally into ref); press (keys); scroll (direction, amount, optionally ref); "
        "focus_window (window_ref); open (target); clipboard_set (text)"
    )
    ref: str | None = Field(
        None, max_length=40, description="A control's ref from the last look, e.g. c12"
    )
    x: int | None = Field(None, ge=0, le=20_000, description="Screenshot pixels, with y")
    y: int | None = Field(None, ge=0, le=20_000, description="Screenshot pixels, with x")
    text: str | None = Field(
        None,
        max_length=20_000,
        description="type: the text (at most 5000 characters); clipboard_set: the text",
    )
    keys: list[str] = Field(
        default_factory=list,
        max_length=10,
        description="press: keys one after the other: Enter, Escape, Tab, Backspace, Delete, "
        "Space, Home, End, PageUp, PageDown, ArrowUp/Down/Left/Right, or a letter or digit, "
        f"with modifiers ({', '.join(KEY_MODIFIERS)}, Win, Cmd) in front, e.g. Control+s, "
        "Win+r; on a Mac Cmd+s (Alt is Option there)",
    )
    direction: Literal["up", "down", "left", "right"] | None = None
    amount: int = Field(3, ge=1, le=10, description="scroll: how far (1-10)")
    window_ref: str | None = Field(None, max_length=40, description="focus_window: its ref")
    target: str | None = Field(
        None,
        min_length=1,
        max_length=2000,
        description="open: a program's name (the Start menu's on Windows, the Applications "
        "folder's on a Mac) or an http(s) URL",
    )

    @field_validator("keys")
    @classmethod
    def _keys(cls, v: list[str]) -> list[str]:
        return [clean_computer_key(k) for k in v]

    @field_validator("target")
    @classmethod
    def _target(cls, v: str | None) -> str | None:
        if v is None:
            return v
        v = v.strip()
        if is_url(v):
            if not re.fullmatch(r"(?i)https?://[^\s/?#]+\S*", v):
                raise ValueError("not a valid http(s):// URL")
            return v
        # A name from the Start menu: letters, digits, spaces and . + - only; no paths,
        # no environment variables, no arguments.
        if (
            len(v) > 200
            or not _PROGRAM_NAME.fullmatch(v)
            or ".." in v
            or re.search(r"\s[-/]", v)
            or v.startswith(("-", "."))
        ):
            raise ValueError(
                "target is a program's name as in the Start menu (letters, digits, spaces and "
                ". + - only, no path or arguments) or an http(s):// URL"
            )
        return v

    @model_validator(mode="after")
    def _fields(self) -> "ActInput":
        a = self.action
        if a in _CLICKS:
            point = self.x is not None and self.y is not None
            if (self.ref is None) == (not point) or (self.x is None) != (self.y is None):
                raise ValueError(f"{a} needs either ref, or both x and y")
        elif a == "type":
            if self.text is None or self.text == "":
                raise ValueError("type needs text")
            if len(self.text) > 5000:
                raise ValueError("type takes at most 5000 characters")
        elif a == "press":
            if not self.keys:
                raise ValueError("press needs keys")
        elif a == "scroll":
            if self.direction is None:
                raise ValueError("scroll needs direction")
        elif a == "focus_window":
            if not self.window_ref:
                raise ValueError("focus_window needs window_ref")
        elif a == "open":
            if not self.target:
                raise ValueError("open needs target")
        elif a == "clipboard_set" and self.text is None:
            raise ValueError("clipboard_set needs text")
        return self

    def fields(self) -> dict[str, Any]:
        """What goes over the wire for this action (device-contracts.md §3)."""
        a = self.action
        if a in _CLICKS:
            return {"ref": self.ref} if self.ref else {"x": self.x, "y": self.y}
        if a == "type":
            return {"text": self.text, **({"ref": self.ref} if self.ref else {})}
        if a == "press":
            return {"keys": self.keys}
        if a == "scroll":
            ref = {"ref": self.ref} if self.ref else {}
            return {"direction": self.direction, "amount": self.amount, **ref}
        if a == "focus_window":
            return {"window_ref": self.window_ref}
        if a == "open":
            return {"target": self.target}
        return {"text": self.text}


def act_summary(args: ActInput, ctx: ToolContext) -> str:
    d = args.device
    a = args.action
    if a in _CLICKS:
        verb = {"click": "Click", "double_click": "Double-click", "right_click": "Right-click"}[a]
        what = computer_control(ctx, d, args.ref) if args.ref else f"at ({args.x}, {args.y})"
        return f"{verb} {what} on {d}"
    if a == "type":
        into = f" into {computer_control(ctx, d, args.ref)}" if args.ref else ""
        return f"Type “{short(args.text or '')}”{into} on {d}"
    if a == "press":
        return f"Press {', '.join(args.keys)} on {d}"
    if a == "scroll":
        where = f" in {computer_control(ctx, d, args.ref)}" if args.ref else ""
        return f"Scroll {args.direction}{where} on {d}"
    if a == "focus_window":
        return f"Bring {computer_window(ctx, d, args.window_ref or '')} to the front on {d}"
    if a == "open":
        return f"Open {args.target} on {d}"
    return f"Put “{short(args.text or '')}” on the clipboard of {d}"

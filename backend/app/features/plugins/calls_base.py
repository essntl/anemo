"""What every plugin call handler (features/plugins/calls.py) uses: the limits, the call
itself with its checks, and reading its parameters."""

import asyncio
import hashlib
import json
import logging
import secrets
import uuid
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError
from pydantic.alias_generators import to_camel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.actor import Actor, acting_as
from app.core.errors import AppError
from app.core.ids import uuid7
from app.core.redis import get_redis
from app.features.audit import service as audit
from app.features.plugins import permissions
from app.features.plugins.manifest import Manifest
from app.features.plugins.models import (
    Plugin,
    PluginVersion,
)
from app.features.settings import service as settings_service
from app.features.tasks.models import Project
from app.policy.engine import combine, evaluate
from app.policy.models import Action, Policy, Rule
from app.web.settings import WebSettings
from app.workspace.access import WorkspaceSettings

log = logging.getLogger(__name__)


log = logging.getLogger(__name__)

RATE_LIMIT = 120  # calls a minute per plugin
CONFIRM_TTL_S = 120
MAX_STORAGE_BYTES = 1024 * 1024
MAX_HTTP_BYTES = 1024 * 1024
MAX_MESSAGE_CHARS = 1024 * 1024  # a message on the port is at most 1 MB (§6.2)
MAX_ASSET_BYTES = 10 * 1024 * 1024  # one asset (as ui.pickFile gives at most)
MAX_ASSETS_BYTES = 25 * 1024 * 1024  # all of a plugin's assets
# assets.set carries a picture as a data: URL (base64), so its call may be larger.
MAX_ASSET_MESSAGE_CHARS = (MAX_ASSET_BYTES * 4) // 3 + 4 + 1000
# (ui.broadcast is a ui.* method the server answers: it reaches every tab.)
HOST_ONLY = frozenset(
    {
        "context.get",
        "layout.get",
        "ui.resize",
        "ui.toast",
        "ui.open",
        "ui.setHitRegions",
        "ui.setVisible",
        "ui.pickFile",
    }
)
# What a plugin's script can't call through anemo.api: it has anemo.call for tools, and a
# script starting scripts would be a loop. (http.fetch is open to scripts since spec 27:
# the JSON answer, with the plugin's secrets filled in, as its frames get it.)
NOT_FOR_SCRIPTS = frozenset({"tools.call", "scripts.run"})
# Methods that change something: in a script's run they are in its change list, and one
# that was running when the worker stopped is not repeated (its outcome is unknown).
WRITE_METHODS = frozenset(
    {
        "storage.set",
        "storage.delete",
        "assets.set",
        "assets.delete",
        "tasks.create",
        "tasks.update",
        "documents.create",
        "documents.update",
        "events.create",
        "events.update",
        "notifications.send",
        "templates.apply",
        "island.set",
        "island.clear",
        "island.alert",
    }
)
# Set by the client itself (and never a cookie of Anemo's).
DROPPED_HEADERS = {"host", "content-length", "transfer-encoding", "connection", "cookie"}

ErrorCode = Literal[
    "permission_denied",
    "not_found",
    "invalid_params",
    "declined",
    "rate_limited",
    "unavailable",
    "failed",
    "unknown_method",
    "confirm_required",
    "needs_approval",
    "exists",
]
_STATUS: dict[str, int] = {
    "permission_denied": 403,
    "not_found": 404,
    "invalid_params": 400,
    "declined": 403,
    "rate_limited": 429,
    "unavailable": 503,
    "failed": 422,
    "unknown_method": 404,
    "confirm_required": 409,
    "needs_approval": 409,  # a script's method that would need the user (call_from_script)
    "exists": 409,  # documents.create: a document is at that path already
}


class CallError(AppError):
    """A call's error as the contract names it (§6.3 Errors), plus confirm_required."""

    def __init__(self, code: ErrorCode, message: str, details: Any = None) -> None:
        super().__init__(message, code=code, details=details)
        self.status_code = _STATUS[code]


# -- the call ------------------------------------------------------------------------------


@dataclass
class Call:
    db: AsyncSession
    plugin: Plugin
    version: PluginVersion
    manifest: Manifest
    preview: bool
    method: str
    params: dict[str, Any]
    confirm_token: str | None
    policy: Policy
    confirmed: bool = False  # the user allowed this call in Anemo's dialog
    # False for a script's call: nobody is looking at a dialog, so a call that would ask is
    # refused (needs_approval) instead of answered with a confirmation token.
    can_confirm: bool = True

    @property
    def from_script(self) -> bool:
        """A script's `anemo.api` call (it can't wait for the user's confirmation)."""
        return not self.can_confirm

    @property
    def actor(self) -> Actor:
        return Actor.plugin(self.plugin.plugin_id, self.version.version)

    async def record(self, outcome: str) -> None:
        """A `plugin.call` entry in the security log (committed now: a refused call
        raises next, which would roll it back)."""
        audit.record(
            self.db,
            "plugin.call",
            actor="system",
            target_type="plugin",
            target_id=self.plugin.plugin_id,
            details={
                "plugin": self.plugin.plugin_id,
                "version": self.version.version,
                "method": self.method,
                "outcome": outcome,
                **({"preview": True} if self.preview else {}),
            },
        )
        await self.db.commit()

    async def refuse(self, code: ErrorCode, message: str) -> CallError:
        await self.record("refused")
        return CallError(code, message)

    # -- tools -------------------------------------------------------------------------

    def _tool(self, name: str) -> Any:
        from app.tools import registry  # the registry imports the agent tools (a cycle)

        return registry.get(name)

    async def _mcp_tool(self, name: str) -> Any:
        from app.tools import mcp_tool  # as above

        for server, tool in await _mcp_usable(self.db):
            built = mcp_tool.build(server, tool, from_plugin=False)
            if built.name == name:
                return built, server, tool
        return None

    async def check(self, tool_name: str, args: dict[str, Any], need: str) -> tuple[Any, Any, Any]:
        """Everything before a tool runs: the permission, the arguments and the policy.
        `need`: the permission named in the refusal. Returns (tool, args, context)."""
        from app.tools.base import ToolContext

        if tool_name not in permissions.covered_tools(self.manifest.permissions):
            raise await self.refuse("permission_denied", f"This plugin may not {need}.")
        extra_rules: list[Rule] = []
        tool = self._tool(tool_name)
        if tool is None and tool_name.startswith("mcp__"):
            found = await self._mcp_tool(tool_name)
            if found is not None:
                tool = found[0]
                from app.features.mcp import service as mcp

                # The user's choice for this MCP tool (Settings > MCP) comes first.
                extra_rules = mcp.policy_rules([(found[1], found[2])])
        if tool is None:
            raise CallError("not_found", f"There is no tool {tool_name}.")
        try:
            parsed = tool.Input.model_validate(args)
        except ValidationError as exc:
            raise CallError("invalid_params", _first_error(exc)) from exc
        ctx = ToolContext(
            run_id=uuid7(),
            emit=_no_emit,
            workspace=await settings_service.get_section(self.db, WorkspaceSettings, "workspace"),
            web=await settings_service.get_section(self.db, WebSettings, "web"),
            actor=self.actor,
        )
        policy = self.policy
        if extra_rules:
            policy = policy.model_copy(update={"rules": [*extra_rules, *policy.rules]})
        actions = tool.actions(parsed, ctx) or [
            Action(capability=tool.capability, summary=tool.name)
        ]
        await self.decide(actions, policy)
        return tool, parsed, ctx

    async def decide(self, actions: list[Action], policy: Policy) -> None:
        """The policy engine's verdict on these actions: allow returns, deny raises
        permission_denied, ask raises confirm_required unless the call carries a valid
        token for exactly this call."""
        evaluation = combine([evaluate(a, policy) for a in actions])
        if evaluation.decision == "deny":
            raise await self.refuse(
                "permission_denied", f"This plugin may not do this: {evaluation.reason}."
            )
        if evaluation.decision == "ask":
            if not self.can_confirm:
                raise await self.refuse(
                    "needs_approval",
                    "This needs the user's approval, which a plugin method in a script can't "
                    "wait for: use anemo.call with the tool instead, so the run asks.",
                )
            if self.confirm_token and await _use_token(self, self.confirm_token):
                self.confirmed = True
                return
            summary = "; ".join(a.summary for a in actions if a.summary) or self.method
            risk = (
                "critical"
                if any(permissions.is_critical(a.capability) for a in actions)
                else ("high" if any(a.risk == "dangerous" for a in actions) else "medium")
            )
            token = await _new_token(self)
            raise CallError(
                "confirm_required",
                "This needs your confirmation.",
                details={"token": token, "summary": summary[:300], "risk": risk},
            )

    async def run(self, tool_name: str, args: dict[str, Any], need: str) -> Any:
        """Check, then run the tool as the plugin. A tool's error becomes `failed`."""
        tool, parsed, ctx = await self.check(tool_name, args, need)
        try:
            with acting_as(ctx.actor):  # what the tool writes is the plugin's
                result = await asyncio.wait_for(tool.run(parsed, ctx), timeout=tool.timeout_s)
        except TimeoutError as exc:
            await self.record("failed")
            raise CallError("failed", f"{tool_name} took too long.") from exc
        except Exception as exc:  # noqa: BLE001 - a tool's bug is a failed call, not a 500
            log.exception("plugin tool call failed", extra={"ctx": {"tool": tool_name}})
            await self.record("failed")
            raise CallError("failed", f"{tool_name} failed.") from exc
        changed = tool.changes(parsed) if result.changed is None else result.changed
        if self.confirmed or (changed and not result.is_error):
            await self.record("confirmed" if self.confirmed else "written")
        return result


async def _no_emit(event: str, data: dict[str, Any]) -> None:
    return None


async def _mcp_usable(db: AsyncSession) -> list[Any]:
    from app.features.mcp import service as mcp

    return await mcp.usable_tools(db)


def _first_error(exc: ValidationError) -> str:
    error = exc.errors()[0]
    where = ".".join(str(p) for p in error.get("loc", ()))
    return f"{where}: {error.get('msg')}" if where else str(error.get("msg"))


# -- confirmation tokens -------------------------------------------------------------------


def _binding(call: Call) -> str:
    params = json.dumps(call.params, sort_keys=True, separators=(",", ":"), default=str)
    raw = f"{call.plugin.plugin_id}\n{call.version.version}\n{call.method}\n{params}"
    return hashlib.sha256(raw.encode()).hexdigest()


async def _new_token(call: Call) -> str:
    token = secrets.token_urlsafe(24)
    await get_redis().set(f"plugin-confirm:{token}", _binding(call), ex=CONFIRM_TTL_S)
    return token


async def _use_token(call: Call, token: str) -> bool:
    """Whether the token was issued for exactly this call; it is used up either way."""
    stored = await get_redis().getdel(f"plugin-confirm:{token}")
    return stored is not None and secrets.compare_digest(str(stored), _binding(call))


# -- parameters ----------------------------------------------------------------------------


class Params(BaseModel):
    """A method's parameters: camelCase, unknown ones refused."""

    model_config = ConfigDict(extra="forbid", alias_generator=to_camel, populate_by_name=True)


def plugin_params[P: Params](model: type[P], call: Call) -> P:
    try:
        return model.model_validate(call.params)
    except ValidationError as exc:
        raise CallError("invalid_params", _first_error(exc)) from exc


class IdParams(Params):
    id: str = Field(min_length=1, max_length=100)


def plugin_uuid(value: str) -> uuid.UUID:
    try:
        return uuid.UUID(value)
    except ValueError as exc:
        raise CallError("not_found", f"There is nothing with the id {value[:100]}.") from exc


async def project_name(db: AsyncSession, project_id: str | None) -> str | None:
    if project_id is None:
        return None
    project = await db.get(Project, plugin_uuid(project_id))
    if project is None:
        raise CallError("not_found", "There is no such project.")
    return project.name


def id_from(result: Any, kind: str) -> uuid.UUID:
    item = (result.data or {}).get(kind) or {}
    return uuid.UUID(str(item["id"]))


def failed(result: Any) -> None:
    if result.is_error:
        raise CallError("failed", result.content[:1000])

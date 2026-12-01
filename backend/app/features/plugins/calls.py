"""A plugin's calls, checked and carried out on the server (docs/specs/CONTRACTS-plugins.md
§6.3–§6.5).

Anemo's page checks a call before sending it; this is the check that counts:

1. the kill switch is off, the plugin is enabled and its approved version is fine (a
   preview: the version under review, with stricter rules, §6.5);
2. at most 120 calls a minute per plugin;
3. the method exists and the permission is in the version's manifest (never what the
   page says);
4. the call becomes an existing agent tool call: the tool's own `actions()` go through
   the policy engine with the plugin's policy (permissions.policy_for). "ask" answers
   `confirm_required` with a one-time token (Valkey, 2 minutes, bound to this exact
   call); the page shows Anemo's dialog and sends the call again with the token;
5. the tool runs as the actor `plugin:<id>@<version>`, so what it writes carries that;
6. writes, confirmed calls and refused calls go into the security log (`plugin.call`:
   plugin, version, method, outcome; never the data).

Reads are checked as the tool's call but answered from the same services the tool uses:
the agent tools answer in text for a model, a plugin needs the JSON shapes of shapes.py.
Writes run the tool itself and then read back what it wrote.

Methods the page answers itself (`context.get`, `ui.*`) are refused here with
`unknown_method`: the server has no frame, no context and no screen.
"""

import asyncio
import base64
import binascii
import json
import re
import time
import uuid
from collections.abc import Awaitable, Callable
from typing import Any

from pydantic import Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import get_redis
from app.events import bus
from app.features.documents import service as documents
from app.features.plugins import gate, island, package, permissions, store

# Others import these from here (`X as X` marks a re-export).
from app.features.plugins.calls_base import CONFIRM_TTL_S as CONFIRM_TTL_S
from app.features.plugins.calls_base import DROPPED_HEADERS as DROPPED_HEADERS
from app.features.plugins.calls_base import (
    HOST_ONLY,
    MAX_ASSET_BYTES,
    MAX_ASSET_MESSAGE_CHARS,
    MAX_ASSETS_BYTES,
    MAX_MESSAGE_CHARS,
    MAX_STORAGE_BYTES,
    NOT_FOR_SCRIPTS,
    RATE_LIMIT,
    Call,
    CallError,
    Params,
    plugin_params,
)
from app.features.plugins.calls_base import MAX_HTTP_BYTES as MAX_HTTP_BYTES
from app.features.plugins.calls_base import WRITE_METHODS as WRITE_METHODS
from app.features.plugins.calls_base import ErrorCode as ErrorCode
from app.features.plugins.calls_base import IdParams as IdParams
from app.features.plugins.calls_objects import ChecklistEntry as ChecklistEntry
from app.features.plugins.calls_objects import CodeDeviceParams as CodeDeviceParams
from app.features.plugins.calls_objects import CodeProjectsParams as CodeProjectsParams
from app.features.plugins.calls_objects import DocumentCreateParams as DocumentCreateParams
from app.features.plugins.calls_objects import DocumentListParams as DocumentListParams
from app.features.plugins.calls_objects import DocumentSearchParams as DocumentSearchParams
from app.features.plugins.calls_objects import DocumentUpdateParams as DocumentUpdateParams
from app.features.plugins.calls_objects import EventCreateParams as EventCreateParams
from app.features.plugins.calls_objects import EventListParams as EventListParams
from app.features.plugins.calls_objects import EventUpdateParams as EventUpdateParams
from app.features.plugins.calls_objects import FetchParams as FetchParams
from app.features.plugins.calls_objects import GitCommitParams as GitCommitParams
from app.features.plugins.calls_objects import GitGraphParams as GitGraphParams
from app.features.plugins.calls_objects import GitWhereParams as GitWhereParams
from app.features.plugins.calls_objects import (
    NoParams,
    code_git_commit,
    code_git_graph,
    code_projects,
    document_out,
    documents_create,
    documents_get,
    documents_list,
    documents_search,
    documents_update,
    events_create,
    events_get,
    events_list,
    events_update,
    http_fetch,
    notifications_send,
    projects_list,
    scripts_run,
    task_out,
    tasks_create,
    tasks_get,
    tasks_list,
    tasks_update,
    tools_call,
)
from app.features.plugins.calls_objects import NotifyParams as NotifyParams
from app.features.plugins.calls_objects import ScriptRunParams as ScriptRunParams
from app.features.plugins.calls_objects import TaskCreateParams as TaskCreateParams
from app.features.plugins.calls_objects import TaskListParams as TaskListParams
from app.features.plugins.calls_objects import TaskUpdateParams as TaskUpdateParams
from app.features.plugins.calls_objects import ToolParams as ToolParams
from app.features.plugins.manifest import load
from app.features.plugins.models import (
    Plugin,
    PluginAsset,
    PluginStorage,
    PluginVersion,
)
from app.workspace import files as workspace_files


async def _rate_limited(plugin: Plugin) -> bool:
    redis = get_redis()
    key = f"plugin-calls:{plugin.plugin_id}:{int(time.time() // 60)}"
    count = await redis.incr(key)
    if count == 1:
        await redis.expire(key, 90)
    return int(count) > RATE_LIMIT


# -- storage (no permission: the plugin's own) ----------------------------------------------


class KeyParams(Params):
    key: str = Field(min_length=1, max_length=100)


class SetParams(KeyParams):
    value: Any


class ListParams(Params):
    prefix: str | None = Field(None, max_length=100)


async def _storage_row(call: Call, key: str) -> PluginStorage | None:
    return await call.db.scalar(
        select(PluginStorage).where(
            PluginStorage.plugin_id == call.plugin.id, PluginStorage.key == key
        )
    )


async def storage_get(call: Call) -> Any:
    p = plugin_params(KeyParams, call)
    row = await _storage_row(call, p.key)
    return row.value if row is not None else None


async def storage_set(call: Call) -> Any:
    p = plugin_params(SetParams, call)
    size = len(json.dumps(p.value, ensure_ascii=False).encode())
    row = await _storage_row(call, p.key)
    used = await call.db.scalar(
        select(func.coalesce(func.sum(PluginStorage.size), 0)).where(
            PluginStorage.plugin_id == call.plugin.id
        )
    )
    if int(used or 0) - (row.size if row else 0) + size > MAX_STORAGE_BYTES:
        raise CallError("invalid_params", "The plugin's storage is full (1 MB).")
    if row is None:
        call.db.add(PluginStorage(plugin_id=call.plugin.id, key=p.key, value=p.value, size=size))
    else:
        row.value, row.size = p.value, size
    await call.db.commit()
    await _stored(call, p.key)
    return {}


async def _stored(call: Call, key: str) -> None:
    """A script wrote the plugin's storage: its open frames hear `storage.changed` (the
    store is shared by its scripts and frames, spec 27 §4). A frame's own writes are
    announced by the page to the plugin's other frames."""
    if call.from_script:
        await bus.publish_global("plugin.storage", {"plugin": call.plugin.plugin_id, "key": key})


async def storage_delete(call: Call) -> Any:
    p = plugin_params(KeyParams, call)
    row = await _storage_row(call, p.key)
    if row is not None:
        await call.db.delete(row)
        await call.db.commit()
        await _stored(call, p.key)
    return {}


async def storage_list(call: Call) -> Any:
    p = plugin_params(ListParams, call)
    stmt = select(PluginStorage.key).where(PluginStorage.plugin_id == call.plugin.id)
    if p.prefix:
        stmt = stmt.where(PluginStorage.key.startswith(p.prefix, autoescape=True))
    return {"keys": sorted(await call.db.scalars(stmt))}


# -- assets (no permission: the plugin's own pictures) ----------------------------------------

_DATA_URL = re.compile(r"^data:(image/(?:png|webp|gif|jpeg));base64,([A-Za-z0-9+/]*={0,2})$")


class AssetSetParams(KeyParams):
    data_url: str = Field(min_length=1, max_length=MAX_ASSET_MESSAGE_CHARS)


def _picture(data_url: str) -> tuple[str, bytes]:
    """(media type, bytes) of a data: URL of a PNG, WebP, GIF or JPEG picture, checked
    by its content. Raises invalid_params."""
    found = _DATA_URL.match(data_url)
    if found is None:
        raise CallError(
            "invalid_params",
            "dataUrl must be a data:image/png|webp|gif|jpeg;base64,… URL (pictures only).",
        )
    try:
        data = base64.b64decode(found.group(2), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise CallError("invalid_params", "dataUrl isn't valid base64.") from exc
    if len(data) > MAX_ASSET_BYTES:
        raise CallError("invalid_params", "An asset can be at most 10 MB.")
    kind = package.image_kind(data)
    if kind is None:
        raise CallError("invalid_params", "dataUrl isn't a PNG, WebP, GIF or JPEG picture.")
    media = package.IMAGE_MEDIA_TYPES[kind]
    if media != found.group(1):
        raise CallError("invalid_params", f"The picture is {media}, not {found.group(1)}.")
    return media, data


async def _asset_row(call: Call, key: str) -> PluginAsset | None:
    return await call.db.scalar(
        select(PluginAsset).where(PluginAsset.plugin_id == call.plugin.id, PluginAsset.key == key)
    )


async def assets_get(call: Call) -> Any:
    p = plugin_params(KeyParams, call)
    row = await _asset_row(call, p.key)
    if row is None:
        return None
    data = await call.db.scalar(select(PluginAsset.data).where(PluginAsset.id == row.id))
    return {"dataUrl": f"data:{row.media_type};base64,{base64.b64encode(data or b'').decode()}"}


async def assets_set(call: Call) -> Any:
    p = plugin_params(AssetSetParams, call)
    media, data = _picture(p.data_url)
    row = await _asset_row(call, p.key)
    used = await call.db.scalar(
        select(func.coalesce(func.sum(PluginAsset.size), 0)).where(
            PluginAsset.plugin_id == call.plugin.id
        )
    )
    if int(used or 0) - (row.size if row else 0) + len(data) > MAX_ASSETS_BYTES:
        raise CallError("invalid_params", "The plugin's assets are full (25 MB).")
    if row is None:
        call.db.add(
            PluginAsset(
                plugin_id=call.plugin.id, key=p.key, media_type=media, size=len(data), data=data
            )
        )
    else:
        row.media_type, row.size, row.data = media, len(data), data
    await call.db.commit()
    return {}


async def assets_delete(call: Call) -> Any:
    p = plugin_params(KeyParams, call)
    row = await _asset_row(call, p.key)
    if row is not None:
        await call.db.delete(row)
        await call.db.commit()
    return {}


async def assets_list(call: Call) -> Any:
    plugin_params(NoParams, call)
    rows = await call.db.execute(
        select(PluginAsset.key, PluginAsset.media_type, PluginAsset.size)
        .where(PluginAsset.plugin_id == call.plugin.id)
        .order_by(PluginAsset.key)
    )
    return {"assets": [{"key": k, "type": t, "size": n} for k, t, n in rows]}


# -- the Island (spec 27 §2; no permission: a plugin with an island UI) -----------------------

ICON = r"^[a-z0-9]+(-[a-z0-9]+)*$"


class IslandSetParams(Params):
    text: str = Field(min_length=1, max_length=40)
    icon: str | None = Field(None, max_length=40, pattern=ICON)
    badge: str | None = Field(None, min_length=1, max_length=8)
    progress: float | None = Field(None, ge=0, le=1)
    tone: island.Tone | None = None
    ttl: int | None = Field(None, ge=island.MIN_TTL_S, le=island.MAX_TTL_S)


class IslandAlertParams(Params):
    text: str = Field(min_length=1, max_length=80)
    icon: str | None = Field(None, max_length=40, pattern=ICON)
    tone: island.Tone | None = None


async def _island(call: Call) -> None:
    if not any(u.slot == "island" for u in call.manifest.contributes.ui):
        raise await call.refuse(
            "permission_denied", "This plugin has no island activity (contributes.ui)."
        )
    if call.preview:
        raise CallError("unavailable", "A version under review can't use the Island.")


async def island_set(call: Call) -> Any:
    p = plugin_params(IslandSetParams, call)
    await _island(call)
    state = await island.set_state(
        call.plugin.plugin_id,
        text=" ".join(p.text.split()),
        icon=p.icon,
        badge=p.badge,
        progress=p.progress,
        tone=p.tone,
        ttl_s=p.ttl,
    )
    return {"expiresAt": state.expires_at.isoformat()}


async def island_clear(call: Call) -> Any:
    plugin_params(NoParams, call)
    await _island(call)
    await island.clear(call.plugin.plugin_id)
    return {}


async def island_alert(call: Call) -> Any:
    p = plugin_params(IslandAlertParams, call)
    await _island(call)
    outcome = await island.alert(
        call.db, call.plugin.plugin_id, text=" ".join(p.text.split()), icon=p.icon, tone=p.tone
    )
    if outcome == "rate_limited":
        raise CallError("rate_limited", "At most one Island alert a minute.")
    return {"shown": outcome == "shown"}


# -- events for the plugin's open frames (spec 27 §4) ------------------------------------------

BROADCAST_PER_MINUTE = 60
MAX_BROADCAST_CHARS = 16_000


class BroadcastParams(Params):
    event: str = Field(min_length=1, max_length=40, pattern=r"^[a-zA-Z][a-zA-Z0-9_.:-]{0,39}$")
    data: Any = None


async def ui_broadcast(call: Call) -> Any:
    """Send an event to every open frame of this plugin, in every tab
    (`anemo.on('plugin.event', ({event, data}) => …)`): a webhook's script or a poller
    updates its widget live. Only the plugin's own frames get it. At most 60 a minute."""
    p = plugin_params(BroadcastParams, call)
    if call.preview:
        raise CallError("unavailable", "A version under review can't broadcast.")
    if len(json.dumps(p.data, default=str)) > MAX_BROADCAST_CHARS:
        raise CallError("invalid_params", "The data can be at most 16,000 characters of JSON.")
    redis = get_redis()
    key = f"plugin-broadcast:{call.plugin.plugin_id}:{int(time.time() // 60)}"
    count = await redis.incr(key)
    if count == 1:
        await redis.expire(key, 90)
    if int(count) > BROADCAST_PER_MINUTE:
        raise CallError("rate_limited", "At most 60 broadcasts a minute.")
    await bus.publish_global(
        "plugin.event", {"plugin": call.plugin.plugin_id, "event": p.event, "data": p.data}
    )
    return {}


class TemplateParams(Params):
    template: str = Field(min_length=1, max_length=40)


async def templates_apply(call: Call) -> Any:
    p = plugin_params(TemplateParams, call)
    template = next((t for t in call.manifest.contributes.templates if t.id == p.template), None)
    if template is None:
        raise CallError("not_found", f"This plugin has no template “{p.template}”.")
    if template.kind == "task" and template.task is not None:
        args = {
            "title": template.task.title,
            "description": template.task.description,
            "priority": template.task.priority,
            "tags": list(template.task.tags),
            "checklist": list(template.task.checklist),
        }
        task = await task_out(call, await call.run("create_task", args, "create tasks"))
        return {"type": "task", "id": task["id"]}
    assert template.file is not None  # checked when the manifest was validated
    body = store.read_file(
        call.plugin.plugin_id, call.version.hash, template.file, call.version.files
    ).decode("utf-8")
    path = await _free_document_path(call.db, template.title)
    doc = await document_out(
        call, await call.run("write_document", {"path": path, "content": body}, "create documents")
    )
    return {"type": "document", "id": doc["id"]}


def _exists(path: str) -> bool:
    return workspace_files.resolve(path).exists()


async def _free_document_path(db: AsyncSession, title: str) -> str:
    base = documents.slugify(title)
    for n in range(1, 100):
        path = f"{documents.DOCS_DIR}/{base}{'' if n == 1 else f'-{n}'}.md"
        if await documents.by_path(db, path) is None and not await asyncio.to_thread(_exists, path):
            return path
    return f"{documents.DOCS_DIR}/{base}-{uuid.uuid4().hex[:6]}.md"


Handler = Callable[[Call], Awaitable[Any]]
METHODS: dict[str, Handler] = {
    "storage.get": storage_get,
    "storage.set": storage_set,
    "storage.delete": storage_delete,
    "storage.list": storage_list,
    "assets.get": assets_get,
    "assets.set": assets_set,
    "assets.delete": assets_delete,
    "assets.list": assets_list,
    "tasks.list": tasks_list,
    "tasks.get": tasks_get,
    "tasks.create": tasks_create,
    "tasks.update": tasks_update,
    "documents.list": documents_list,
    "documents.search": documents_search,
    "documents.get": documents_get,
    "documents.create": documents_create,
    "documents.update": documents_update,
    "events.list": events_list,
    "events.get": events_get,
    "events.create": events_create,
    "events.update": events_update,
    "projects.list": projects_list,
    "code.projects": code_projects,
    "code.gitGraph": code_git_graph,
    "code.gitCommit": code_git_commit,
    "notifications.send": notifications_send,
    "http.fetch": http_fetch,
    "tools.call": tools_call,
    "scripts.run": scripts_run,
    "templates.apply": templates_apply,
    "island.set": island_set,
    "island.clear": island_clear,
    "island.alert": island_alert,
    "ui.broadcast": ui_broadcast,
}


# -- the entry point ------------------------------------------------------------------------


def _check_size(method: str, params: dict[str, Any]) -> None:
    """A call's parameters are at most 1 MB; assets.set's picture may be up to 10 MB."""
    asset = method == "assets.set"
    if len(json.dumps(params, default=str)) > (
        MAX_ASSET_MESSAGE_CHARS if asset else MAX_MESSAGE_CHARS
    ):
        raise CallError(
            "invalid_params",
            "An asset can be at most 10 MB."
            if asset
            else "A call's parameters can be at most 1 MB.",
        )


async def _version(db: AsyncSession, plugin: Plugin, preview_version: str | None) -> PluginVersion:
    if preview_version is not None:
        version = await db.scalar(
            select(PluginVersion).where(
                PluginVersion.plugin_id == plugin.id, PluginVersion.version == preview_version
            )
        )
        if version is None or version.status == "rejected":
            raise CallError("not_found", f"There is no version {preview_version} to preview.")
        return version
    if not plugin.enabled or plugin.approved_version_id is None:
        raise CallError("unavailable", f"The plugin {plugin.name} is switched off.")
    if plugin.error:
        raise CallError("unavailable", f"The plugin {plugin.name} is stopped: {plugin.error}")
    version = await db.get(PluginVersion, plugin.approved_version_id)
    if version is None:
        raise CallError("unavailable", f"The plugin {plugin.name} has no approved version.")
    return version


async def call(
    db: AsyncSession,
    plugin: Plugin,
    *,
    ui: str | None,
    method: str,
    params: dict[str, Any],
    confirm_token: str | None = None,
    preview_version: str | None = None,
) -> Any:
    """Answer one call of a plugin's frame (§6.4). Raises CallError."""
    if await gate.kill_switch_on(db):
        raise CallError("unavailable", gate.KILL_SWITCH_ON)
    version = await _version(db, plugin, preview_version)
    preview = version.status != "approved"
    manifest = load(version.manifest)
    if ui is not None and not any(u.id == ui for u in manifest.contributes.ui):
        raise CallError("not_found", f"The plugin has no UI “{ui}”.")
    if await _rate_limited(plugin):
        raise CallError("rate_limited", "Too many calls: at most 120 a minute.")
    _check_size(method, params)
    if method in HOST_ONLY:
        raise CallError("unknown_method", f"{method} is answered by Anemo's page, not the server.")
    handler = METHODS.get(method)
    if handler is None:
        raise CallError("unknown_method", f"There is no method {method}.")
    this = Call(
        db=db,
        plugin=plugin,
        version=version,
        manifest=manifest,
        preview=preview,
        method=method,
        params=params,
        confirm_token=confirm_token,
        policy=permissions.preview_policy(manifest)
        if preview
        else permissions.policy_for(manifest),
    )
    return await handler(this)


async def call_from_script(
    db: AsyncSession, plugin: Plugin, method: str, params: dict[str, Any]
) -> Any:
    """Answer one `anemo.api(method, params)` of the plugin's own script, with the same
    JSON its panels get (docs/specs/CONTRACTS-plugins.md §2.3). The same checks as a
    frame's call against the approved version, as the plugin, except: no rate limit (the
    run's tool-call limit counts these), and a call that would ask the user is refused
    with needs_approval (anemo.call has the approval path). The script runner records it
    in the run's journal. Raises CallError."""
    if await gate.kill_switch_on(db):
        raise CallError("unavailable", gate.KILL_SWITCH_ON)
    version = await _version(db, plugin, None)
    _check_size(method, params)
    if method in HOST_ONLY or method in NOT_FOR_SCRIPTS:
        raise CallError("unknown_method", f"{method} is not available to scripts.")
    handler = METHODS.get(method)
    if handler is None:
        raise CallError("unknown_method", f"There is no method {method}.")
    manifest = load(version.manifest)
    this = Call(
        db=db,
        plugin=plugin,
        version=version,
        manifest=manifest,
        preview=False,
        method=method,
        params=params,
        confirm_token=None,
        policy=permissions.policy_for(manifest),
        can_confirm=False,
    )
    return await handler(this)

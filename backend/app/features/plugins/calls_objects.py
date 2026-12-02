"""Plugin call handlers for the user's things (features/plugins/calls.py): tasks,
documents, events, code projects, projects, notifications, fetching, tools and scripts."""

import asyncio
import json
import uuid
from collections.abc import Awaitable, Callable
from datetime import date, datetime, timedelta
from datetime import time as day_time
from typing import Any, Literal

import httpx
from pydantic import ConfigDict, Field
from sqlalchemy import select

from app.core.errors import AppError
from app.features.automations import service as automations
from app.features.automations.models import Automation
from app.features.calendar import recurrence
from app.features.calendar import service as calendar
from app.features.calendar.models import CalendarEvent
from app.features.code_sessions import control as code_control
from app.features.code_sessions import git
from app.features.documents import paths as document_paths
from app.features.documents import search as doc_search
from app.features.documents import service as documents
from app.features.documents.models import Document
from app.features.plugins import permissions, shapes
from app.features.plugins import secrets as plugin_secrets
from app.features.plugins.calls_base import (
    DROPPED_HEADERS,
    MAX_HTTP_BYTES,
    Call,
    CallError,
    ErrorCode,
    IdParams,
    Params,
    failed,
    id_from,
    plugin_params,
    plugin_uuid,
    project_name,
)
from app.features.plugins.models import (
    PluginResource,
)
from app.features.settings import service as settings_service
from app.features.tasks import service as tasks
from app.features.tasks.models import Project, Task
from app.web import safe_http
from app.workspace import files as workspace_files

# -- tasks ----------------------------------------------------------------------------------


class TaskListParams(Params):
    status: str | None = Field(None, max_length=20)
    project_id: str | None = None
    due: date | None = None  # due on or before this day
    query: str | None = Field(None, max_length=200)
    limit: int = Field(100, ge=1, le=500)


async def tasks_list(call: Call) -> Any:
    p = plugin_params(TaskListParams, call)
    # The tool's actions don't depend on the filters ("all" is no status of the tool's).
    await call.check("list_tasks", {"query": p.query}, "read tasks")
    try:
        found = await tasks.list_tasks(
            call.db,
            status=p.status or "open",
            project_id=plugin_uuid(p.project_id) if p.project_id else None,
            q=p.query,
            due_to=p.due,
            limit=p.limit,
        )
    except AppError as exc:
        raise CallError("invalid_params", exc.message) from exc
    return {"tasks": [shapes.task(t) for t in found]}


async def tasks_get(call: Call) -> Any:
    p = plugin_params(IdParams, call)
    await call.check("get_task", {"id": p.id}, "read tasks")
    task = await call.db.get(Task, plugin_uuid(p.id))
    if task is None:
        raise CallError("not_found", "There is no such task.")
    return shapes.task(task)


class TaskCreateParams(Params):
    title: str = Field(min_length=1, max_length=300)
    description: str = Field("", max_length=20_000)
    due_date: date | None = None
    due_time: day_time | None = None
    priority: int = Field(0, ge=0, le=3)
    project_id: str | None = None
    tags: list[str] = Field(default_factory=list, max_length=20)
    checklist: list[str] = Field(default_factory=list, max_length=50)


class ChecklistEntry(Params):
    id: str | None = None
    text: str = Field(min_length=1, max_length=300)
    done: bool = False


class TaskUpdateParams(IdParams):
    title: str | None = Field(None, min_length=1, max_length=300)
    description: str | None = Field(None, max_length=20_000)
    status: str | None = Field(None, max_length=20)
    due_date: date | None = None
    due_time: day_time | None = None
    priority: int | None = Field(None, ge=0, le=3)
    project_id: str | None = None
    tags: list[str] | None = Field(None, max_length=20)
    checklist: list[ChecklistEntry] | None = Field(None, max_length=50)


async def task_out(call: Call, result: Any) -> Any:
    failed(result)
    task = await call.db.get(Task, id_from(result, "task"))
    if task is None:
        raise CallError("failed", "The task wasn't saved.")
    await call.db.refresh(task)  # the tool wrote it in its own session
    return shapes.task(task)


async def tasks_create(call: Call) -> Any:
    p = plugin_params(TaskCreateParams, call)
    args = {
        "title": p.title,
        "description": p.description,
        "due_date": p.due_date,
        "due_time": p.due_time,
        "priority": p.priority,
        "project": await project_name(call.db, p.project_id),
        "tags": p.tags,
        "checklist": p.checklist,
    }
    return await task_out(call, await call.run("create_task", args, "create tasks"))


async def tasks_update(call: Call) -> Any:
    p = plugin_params(TaskUpdateParams, call)
    args: dict[str, Any] = {"id": p.id}
    for name in ("title", "description", "status", "due_date", "due_time", "priority", "tags"):
        if name in p.model_fields_set:
            args[name] = getattr(p, name)
    if "project_id" in p.model_fields_set:
        args["project"] = await project_name(call.db, p.project_id) or ""
    if p.checklist is not None:
        args["checklist"] = [c.model_dump(exclude_none=True) for c in p.checklist]
    return await task_out(call, await call.run("update_task", args, "change tasks"))


# -- documents ------------------------------------------------------------------------------


class DocumentListParams(Params):
    folder: str | None = Field(None, max_length=500)
    project_id: str | None = None
    limit: int = Field(100, ge=1, le=500)


class DocumentSearchParams(Params):
    query: str = Field(min_length=1, max_length=500)
    limit: int = Field(8, ge=1, le=20)


class DocumentCreateParams(Params):
    path: str = Field(min_length=1, max_length=500)
    markdown: str = Field(max_length=1_000_000)


class DocumentUpdateParams(IdParams):
    markdown: str = Field(max_length=1_000_000)


async def documents_list(call: Call) -> Any:
    p = plugin_params(DocumentListParams, call)
    await call.check("list_documents", {"folder": p.folder}, "read documents")
    await documents.reconcile(call.db)
    found = await doc_search.listing(
        call.db,
        doc_search.DocFilter(
            folder=p.folder, project_id=plugin_uuid(p.project_id) if p.project_id else None
        ),
    )
    await call.db.commit()
    return {"documents": [shapes.document_summary(d) for d in found[: p.limit]]}


async def documents_search(call: Call) -> Any:
    p = plugin_params(DocumentSearchParams, call)
    result = await call.run(
        "search_documents", {"query": p.query, "limit": p.limit}, "read documents"
    )
    failed(result)
    found: list[Document] = []
    for path in (result.data or {}).get("paths", []):
        doc = await documents.by_path(call.db, path)
        if doc is not None:
            found.append(doc)
    return {"documents": [shapes.document_summary(d) for d in found]}


async def _document(call: Call, ref: str) -> Document:
    try:
        return (await document_paths.resolve(call.db, ref)).doc
    except AppError as exc:
        raise CallError("not_found", "There is no such document.") from exc


async def documents_get(call: Call) -> Any:
    p = plugin_params(IdParams, call)
    await call.check("read_document", {"path": p.id}, "read documents")
    doc = await _document(call, p.id)
    text, _ = await asyncio.to_thread(workspace_files.read_text, doc.path, documents.MAX_DOC_BYTES)
    return shapes.document(doc, text)


async def document_out(call: Call, result: Any) -> Any:
    failed(result)
    path = (result.data or {}).get("path")
    doc = await documents.by_path(call.db, path) if path else None
    if doc is None:
        raise CallError("failed", "The document wasn't saved.")
    await call.db.refresh(doc)
    return shapes.document_summary(doc)


async def documents_create(call: Call) -> Any:
    p = plugin_params(DocumentCreateParams, call)
    # Its own code, so a plugin can tell "it's there already" from a failure without
    # reading the message (documents.update changes an existing one). Only for a plugin
    # that may create documents: otherwise it could probe which paths exist.
    if "write_document" not in permissions.covered_tools(call.manifest.permissions):
        raise await call.refuse("permission_denied", "This plugin may not create documents.")
    if await documents.by_path(call.db, p.path) is not None:
        raise CallError("exists", f"A document is at {p.path} already.")
    args = {"path": p.path, "content": p.markdown}
    return await document_out(call, await call.run("write_document", args, "create documents"))


async def documents_update(call: Call) -> Any:
    p = plugin_params(DocumentUpdateParams, call)
    doc = await _document(call, p.id)
    args = {"path": doc.path, "content": p.markdown, "overwrite": True}
    return await document_out(call, await call.run("write_document", args, "change documents"))


# -- events ---------------------------------------------------------------------------------


class EventListParams(Params):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    from_: date = Field(alias="from")
    to: date


class EventCreateParams(Params):
    title: str = Field(min_length=1, max_length=300)
    start: datetime
    end: datetime | None = None
    all_day: bool = False
    description: str = Field("", max_length=20_000)
    location: str = Field("", max_length=300)


class EventUpdateParams(IdParams):
    title: str | None = Field(None, min_length=1, max_length=300)
    start: datetime | None = None
    end: datetime | None = None
    all_day: bool | None = None
    description: str | None = Field(None, max_length=20_000)
    location: str | None = Field(None, max_length=300)


async def events_list(call: Call) -> Any:
    p = plugin_params(EventListParams, call)
    if p.to < p.from_ or (p.to - p.from_).days > 366:
        raise CallError("invalid_params", "Give a range of at most a year: from <= to.")
    await call.check("list_events", {"start": p.from_, "end": p.to}, "read your calendar")
    tz = await settings_service.user_timezone(call.db)
    found = await calendar.occurrences(
        call.db,
        recurrence.local_midnight(p.from_, tz),
        recurrence.local_midnight(p.to + timedelta(days=1), tz),  # `to` is the last day
    )
    return {"events": [shapes.occurrence(o) for o in found]}


async def events_get(call: Call) -> Any:
    p = plugin_params(IdParams, call)
    await call.check("get_event", {"id": p.id}, "read your calendar")
    event = await call.db.get(CalendarEvent, plugin_uuid(p.id))
    if event is None:
        raise CallError("not_found", "There is no such event.")
    return shapes.event(event)


async def _event_out(call: Call, result: Any) -> Any:
    failed(result)
    event = await call.db.get(CalendarEvent, id_from(result, "event"))
    if event is None:
        raise CallError("failed", "The event wasn't saved.")
    await call.db.refresh(event)
    return shapes.event(event)


async def events_create(call: Call) -> Any:
    p = plugin_params(EventCreateParams, call)
    args = p.model_dump()
    return await _event_out(call, await call.run("create_event", args, "create events"))


async def events_update(call: Call) -> Any:
    p = plugin_params(EventUpdateParams, call)
    args = {"id": p.id} | {
        name: getattr(p, name)
        for name in ("title", "start", "end", "all_day", "description", "location")
        if name in p.model_fields_set
    }
    return await _event_out(call, await call.run("update_event", args, "change events"))


# -- code (projects and git history on the user's computers) ---------------------------------


class CodeDeviceParams(Params):
    device: str = Field(min_length=1, max_length=100)


class CodeProjectsParams(CodeDeviceParams):
    # Also the owner's GitHub repositories that aren't cloned (gh asks GitHub: slower).
    remote: bool = True


class GitWhereParams(CodeDeviceParams, git.GitWhere):
    """`project` (a local checkout) or `repo` (owner/name, not cloned): exactly one."""


class GitGraphParams(GitWhereParams):
    limit: int = Field(git.DEFAULT_LIMIT, ge=1, le=git.MAX_LIMIT)
    all: bool = True
    fetch: bool = False


class GitCommitParams(GitWhereParams):
    hash: str = Field(pattern=git.HASH)


# What the computer's state means for a plugin (the control errors' codes).
_CODE_ERRORS: dict[str, ErrorCode] = {
    "not_found": "not_found",
    "device_failed": "failed",
    "device_refused": "failed",
}


async def _on_computer[T](
    call: Call, device_name: str, read: Callable[[uuid.UUID], Awaitable[T]]
) -> T:
    """Run a read on the named computer; its errors as a plugin's: not_found, failed, or
    unavailable (watched, offline, sharing off, busy, not signed in to GitHub, an Anemo
    Desktop without the git reads)."""
    try:
        device = await git.computer_named(call.db, device_name)
        return await read(device.id)
    except AppError as exc:
        raise CallError(_CODE_ERRORS.get(exc.code, "unavailable"), exc.message) from exc


def _git_args(p: GitWhereParams) -> dict[str, Any]:
    """The code_git_graph tool's arguments for the policy (its actions don't depend on
    the limit or a fetch, as for tasks.list)."""
    return {"device": p.device, **p.fields()}


async def code_projects(call: Call) -> Any:
    p = plugin_params(CodeProjectsParams, call)
    await call.check("code_projects", {"device": p.device}, "read projects on your computers")
    found = await _on_computer(
        call,
        p.device,
        lambda device_id: code_control.projects(call.db, device_id, local_only=not p.remote),
    )
    local = [
        {
            "name": x.name,
            "path": x.dir,
            "remote": git.without_credentials(x.remote) if x.remote else None,
            "repo": x.repo,
            "cloned": True,
        }
        for x in found.projects
    ]
    remote = [
        {
            "name": x.name,
            "path": None,
            "remote": git.without_credentials(x.url),
            "repo": x.repo,
            "cloned": False,
        }
        for x in found.remote
        if x.repo  # only what the git reads can take as `repo`
    ]
    return {"projects": local + remote}


async def code_git_graph(call: Call) -> Any:
    p = plugin_params(GitGraphParams, call)
    await call.check("code_git_graph", _git_args(p), "read git history on your computers")
    found = await _on_computer(
        call,
        p.device,
        lambda device_id: git.graph(
            call.db, device_id, p, limit=p.limit, all_refs=p.all, fetch=p.fetch
        ),
    )
    return found.out()


async def code_git_commit(call: Call) -> Any:
    p = plugin_params(GitCommitParams, call)
    await call.check("code_git_graph", _git_args(p), "read git history on your computers")
    found = await _on_computer(
        call, p.device, lambda device_id: git.commit(call.db, device_id, p, p.hash)
    )
    return found.out()


# -- the rest -------------------------------------------------------------------------------


class NoParams(Params):
    pass


async def projects_list(call: Call) -> Any:
    plugin_params(NoParams, call)
    await call.check("list_projects", {}, "see your projects")
    rows = await call.db.scalars(select(Project).where(~Project.archived).order_by(Project.name))
    return {"projects": [shapes.project(p) for p in rows]}


class NotifyParams(Params):
    title: str = Field(min_length=1, max_length=120)
    body: str = Field("", max_length=4000)


async def notifications_send(call: Call) -> Any:
    p = plugin_params(NotifyParams, call)
    result = await call.run(
        "send_notification", {"title": p.title, "message": p.body}, "send you notifications"
    )
    failed(result)
    return {}


class FetchParams(Params):
    url: str = Field(min_length=8, max_length=2000)
    method: Literal["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] = "GET"
    headers: dict[str, str] = Field(default_factory=dict, max_length=30)
    body: str | None = Field(None, max_length=1_000_000)


async def http_fetch(call: Call) -> Any:
    """Checked as the http_request tool, for a host a network: permission names; the
    response is returned as it is (text, at most 1 MB), through the guarded client."""
    from urllib.parse import urlsplit

    p = plugin_params(FetchParams, call)
    parts = urlsplit(p.url)
    host = parts.hostname or ""
    if parts.scheme not in ("http", "https") or not host:
        raise CallError("invalid_params", "url must be an http:// or https:// address.")
    if not permissions.host_allowed(host, call.manifest.permissions):
        raise await call.refuse("permission_denied", f"This plugin may not connect to {host}.")
    args = {"method": p.method, "url": p.url, "headers": p.headers, "text_body": p.body}
    # Checked with the placeholders as they are: the values never reach the policy, a log or
    # the audit; they are put in only now (spec 27 §3).
    _, _, ctx = await call.check("http_request", args, f"connect to {host}")
    allow = safe_http.parse_allowlist(ctx.web.allowed_private_hosts)
    headers = {k: v for k, v in p.headers.items() if k.lower() not in DROPPED_HEADERS}
    if p.body and plugin_secrets.PLACEHOLDER.search(p.body):
        raise CallError("invalid_params", "A secret can only go into a header or the query string.")
    try:
        filled = await plugin_secrets.fill(call.db, call.plugin, call.manifest, p.url, headers)
    except plugin_secrets.PlaceholderError as exc:
        raise CallError("invalid_params", exc.message) from exc
    try:
        async with safe_http.client(allow, timeout=30.0) as http:
            # A request carrying a secret doesn't follow redirects: the value would go along
            # to wherever the server points (the plugin gets the 3xx answer instead).
            http.follow_redirects = not filled.substituted
            async with http.stream(
                p.method,
                filled.url,
                headers=filled.headers,
                content=p.body.encode() if p.body else None,
            ) as response:
                data, _ = await safe_http.read_limited(response, MAX_HTTP_BYTES)
    except safe_http.BlockedAddress as exc:
        raise CallError("permission_denied", str(exc)) from exc
    except httpx.HTTPError as exc:
        raise CallError("failed", f"The request failed: {type(exc).__name__}") from exc
    if p.method not in ("GET", "HEAD", "OPTIONS") or call.confirmed:
        await call.record("confirmed" if call.confirmed else "written")
    body = data.decode(response.encoding or "utf-8", errors="replace")
    answer_headers = dict(response.headers)
    if filled.substituted:
        # An answer that echoes a key back gives the plugin the placeholder instead.
        body = plugin_secrets.redact(body, filled.used)
        answer_headers = {
            k: plugin_secrets.redact(v, filled.used) for k, v in answer_headers.items()
        }
    return {"status": response.status_code, "headers": answer_headers, "body": body}


class ToolParams(Params):
    name: str = Field(min_length=1, max_length=100)
    args: dict[str, Any] = Field(default_factory=dict)


async def tools_call(call: Call) -> Any:
    p = plugin_params(ToolParams, call)
    result = await call.run(p.name, p.args, f"use the tool {p.name}")
    return {"content": result.content, "data": result.data, "isError": result.is_error}


class ScriptRunParams(Params):
    script: str = Field(min_length=1, max_length=40)
    input: Any = None


async def scripts_run(call: Call) -> Any:
    """Start one of the plugin's own scripts (no permission: it was approved with the
    version). It runs through the script path of spec 08; the result is in its log."""
    p = plugin_params(ScriptRunParams, call)
    if call.preview:
        raise CallError("unavailable", "A version under review has no scripts yet.")
    if len(json.dumps(p.input, default=str)) > 10_000:
        raise CallError("invalid_params", "The input is too large.")
    row = await call.db.scalar(
        select(PluginResource).where(
            PluginResource.plugin_id == call.plugin.id,
            PluginResource.kind == "scripts",
            PluginResource.item_id == p.script,
        )
    )
    automation = await call.db.get(Automation, row.object_id) if row is not None else None
    if automation is None:
        raise CallError("not_found", f"This plugin has no script “{p.script}”.")
    if not automation.enabled:
        raise CallError("unavailable", "The script is switched off (Automations).")
    if await automations.busy_run(call.db, automation.id) is not None:
        raise CallError("unavailable", "The script is running already.")
    try:
        run = await automations.start_run(
            call.db, automation, trigger="manual", script_input=p.input
        )
    except AppError as exc:
        raise CallError("unavailable", exc.message) from exc
    await call.db.commit()
    await automations.notify_changed()
    await call.record("started")
    return {"runId": str(run.id)}

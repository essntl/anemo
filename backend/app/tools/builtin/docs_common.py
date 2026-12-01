"""What the document tools (tools/builtin/docs.py) share: paths, the sentences said once,
links, and the filters (folder, project, dates, properties) with their counts."""

import uuid
from collections.abc import Collection
from datetime import UTC, date, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.core.errors import AppError
from app.features.documents import paths, service
from app.features.documents import search as doc_search
from app.features.documents.models import Document
from app.features.projects import service as projects
from app.features.properties import service as properties
from app.features.tasks.models import Project
from app.providers.base import ToolSpec
from app.tools.base import Tool, ToolContext
from app.workspace import files

MAX_WRITE_CHARS = 1_000_000

# Said in every document tool that files or finds documents, so the model doesn't
# make a folder per topic.
FOLDERS_AND_PROPERTIES = (
    " Folders say where a document lives; properties (type, status, tags, client, ...) "
    "say what it is about: categorise with properties, not with new folders."
)


def new_path(path: str) -> str:
    """A path a document is written to (as given: never an old one resolved)."""
    try:
        return service.check_path(path)
    except AppError:
        return path


def safe_path(ref: str) -> str:
    """The path of the document `ref` names, for the approval and its "always allow":
    an id, link or old path is looked up, so it shows where the document is now. One
    that can't be found stands for that one unknown document, never the folder. An
    unusable path is left for path_action to refuse."""
    doc_id = paths.as_id(ref)
    if doc_id is not None:
        return paths.current_path_sync(ref) or f"{service.DOCS_DIR}/{doc_id}"
    try:
        path = service.check_path(ref)
    except AppError:
        return ref
    if files.resolve(path).is_file():
        return path
    return paths.current_path_sync(path) or path  # moved since (or a new document)


class NoInput(BaseModel):
    pass


# Answers link documents with the app's own address, never the file path: the path is
# not a page of the app. The link is given next to each document in these results.
LINKING = (
    " To link a document in your answer, write [its title](/documents/<id>) with the link "
    "given next to it here; add #text=<a few exact words from it> to point at a passage "
    "(or #<heading> for a section)."
)
DOCUMENT_REF = "The document: its path (documents/notes/idea.md), id or link (/documents/<id>)"

# Who says each shared sentence when several of these tools are in one request: the
# first of them by name (the order of the request); the others point there.
SHARED_SENTENCES = (
    (
        FOLDERS_AND_PROPERTIES,
        ("list_documents", "search_documents", "set_document_properties"),
        " Folders vs properties: as in {owner}.",
    ),
    (
        LINKING,
        ("list_documents", "read_document", "search_documents"),
        " How to link a document: as in {owner}.",
    ),
)


def say_shared_once(spec: ToolSpec, offered: Collection[str]) -> ToolSpec:
    """`spec` with the sentences it shares with another document tool of the same
    request (SHARED_SENTENCES) replaced by a pointer, unless it is the one that says them."""
    text = spec.description
    for sentence, group, pointer in SHARED_SENTENCES:
        owner = min((n for n in group if n in offered), default=spec.name)
        if sentence in text and owner != spec.name:
            text = text.replace(sentence, pointer.format(owner=owner))
    return ToolSpec(name=spec.name, description=text, input_schema=spec.input_schema)


class SharesSentences(Tool):
    """A document tool whose description has some of SHARED_SENTENCES."""

    def spec(self, offered: Collection[str] = ()) -> ToolSpec:
        return say_shared_once(super().spec(offered), offered)


def link(doc: Document) -> str:
    return f"/documents/{doc.id}"


async def _link_for(path: str) -> str | None:
    """The app link of the document at `path` (indexing it first if it is new)."""
    async with get_sessionmaker()() as db:
        doc = await service.by_path(db, path)
        if doc is None:
            await service.reconcile(db)
            doc = await service.by_path(db, path)
        return link(doc) if doc else None


# -- filters -----------------------------------------------------------------------------


class FilterInput(BaseModel):
    folder: str | None = Field(
        None, max_length=500, description="Only documents in this folder (and below it)"
    )
    project: str | None = Field(
        None, max_length=100, description="Only documents of this project (its folder)"
    )
    properties: dict[str, Any] | None = Field(
        None,
        description=(
            'Property conditions, all must hold: {"client": "ludmyla-doula"} (equals; for '
            'tags: has), {"status": {"in": ["draft", "active"]}}, {"tags": {"has": "legal"}}, '
            '{"type": {"missing": true}}. Values are slugs (see list_properties).'
        ),
    )
    updated_after: date | datetime | None = Field(None, description="Changed on or after (ISO)")
    updated_before: date | datetime | None = Field(None, description="Changed before (ISO)")
    include_archived: bool = Field(False, description="Also documents with status: archived")
    scope: Literal["project", "all"] | None = Field(
        None,
        description=(
            'In a project chat only that project\'s documents are used (default "project"); '
            '"all" also looks outside it. Only widen it when the request needs documents '
            "from elsewhere."
        ),
    )


def _when(value: date | datetime | None) -> datetime | None:
    if value is None:
        return None
    if not isinstance(value, datetime):
        value = datetime(value.year, value.month, value.day)
    return value if value.tzinfo else value.replace(tzinfo=UTC)


async def _project(db: AsyncSession, name: str) -> Project:
    project = await projects.find(db, name)
    if project is None:
        raise AppError(f"There is no project '{name}' (see list_projects).", code="not_found")
    return project


async def doc_filter(db: AsyncSession, args: FilterInput) -> doc_search.DocFilter:
    return doc_search.DocFilter(
        folder=args.folder,
        project_id=(await _project(db, args.project)).id if args.project else None,
        properties=await properties.check_filter(db, args.properties or {}),
        updated_after=_when(args.updated_after),
        updated_before=_when(args.updated_before),
        include_archived=args.include_archived,
    )


async def chat_scope(
    db: AsyncSession, ctx: ToolContext, args: FilterInput, f: doc_search.DocFilter
) -> bool:
    """In a project chat, keep to its project unless `scope: "all"`: the documents of
    other projects stay out of its context. Naming another project needs `scope: "all"`
    too. Whether the filter was narrowed to the chat's project."""
    if ctx.project_id is None or args.scope == "all":
        return False
    project = await db.get(Project, ctx.project_id)
    if project is None:
        return False
    if f.project_id is not None and f.project_id != project.id:
        raise AppError(
            f"This chat belongs to the project {project.name}. To use another project's "
            'documents, set scope: "all" (only if the request needs them).'
        )
    f.project_id = project.id
    return True


def elsewhere_text(outside: int) -> str:
    if not outside:
        return ""
    return (
        f"\n\n{outside} more match{'es' if outside != 1 else ''} outside this project. "
        'Ask again with scope: "all" only if the request needs them.'
    )


async def count_documents(db: AsyncSession, f: doc_search.DocFilter) -> int:
    return len(await doc_search.listing(db, f))


async def count_outside(
    db: AsyncSession, f: doc_search.DocFilter, project_id: uuid.UUID, count: Any
) -> int:
    """How many matches there are outside the chat's project (the same filter)."""
    f.project_id, f.outside_project_id = None, project_id
    try:
        return int(await count(f))
    finally:
        f.project_id, f.outside_project_id = project_id, None


def has_filters(args: FilterInput) -> bool:
    return bool(
        args.folder
        or args.project
        or args.properties
        or args.updated_after
        or args.updated_before
        or args.include_archived
    )


def props_line(props: dict[str, properties.Prop], doc: Document) -> str:
    return properties.summary(props, doc.properties or {})


async def record_write(
    ctx: ToolContext, path: str, before: str | None, after: str, backup: str | None
):
    await ctx.record_change(
        op="modify" if before else "create",
        path=path,
        before_hash=before,
        after_hash=after,
        backup_ref=backup,
    )


def notes_text(notes: list[str]) -> str:
    return "".join(f"\nNote: {n}." for n in notes)

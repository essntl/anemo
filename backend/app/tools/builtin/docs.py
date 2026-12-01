"""Document tools: the user's Markdown documents (workspace folder documents/).

Reading uses the file-read permission (fs.read) and the folder access from
Settings > Workspace; writing uses its own category, "Edit documents"
(docs.write). Changes by an agent get a revision in the document's history and
are listed under "Files changed" with Revert, like other file changes.

Folders say where a document lives (one per document); properties in its front
matter say what it is about (any number: type, status, tags, client, ...). The
tools take a document's path, id or link (`/documents/<id>`), and an old path still
finds a document that was moved, with a note to update the reference.
"""

import asyncio
from typing import Any

from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.core.errors import AppError
from app.core.refs import ObjectRef
from app.features.documents import meta, paths, service, sketch
from app.features.documents import properties as doc_properties
from app.features.documents import search as doc_search
from app.features.documents.models import Document
from app.features.properties import frontmatter
from app.features.properties import service as properties
from app.features.provenance import service as provenance
from app.knowledge import index
from app.policy.models import Action
from app.tools.base import Tool, ToolContext, ToolResult
from app.tools.builtin import linking
from app.tools.builtin.docs_common import (
    DOCUMENT_REF,
    FOLDERS_AND_PROPERTIES,
    LINKING,
    MAX_WRITE_CHARS,
    FilterInput,
    SharesSentences,
    chat_scope,
    count_documents,
    count_outside,
    doc_filter,
    elsewhere_text,
    has_filters,
    link,
    new_path,
    notes_text,
    props_line,
    record_write,
    safe_path,
)

# Others import these from here (`X as X` marks a re-export).
from app.tools.builtin.docs_common import say_shared_once as say_shared_once
from app.tools.builtin.docs_properties import ListProperties, SetDocumentProperties
from app.tools.builtin.sketch_read import sketch_result
from app.tools.builtin.workspace import backup_file, path_action
from app.workspace import files

# -- tools -------------------------------------------------------------------------------


class ListDocumentsInput(FilterInput):
    group_by: str | None = Field(
        None, max_length=60, description="A property key to group the list by, e.g. client"
    )


class ListDocuments(SharesSentences):
    name = "list_documents"
    description = (
        "List the user's documents (Markdown files under documents/) with their titles and "
        "properties, optionally filtered. "
        "The daily note on the user's Home page is documents/daily/<YYYY-MM-DD>.md "
        "(documents/<project folder>/daily/... for a project): one '- [ ] note' line each."
        + FOLDERS_AND_PROPERTIES
        + LINKING
    )
    capability = "fs.read"
    Input = ListDocumentsInput

    def actions(self, args: ListDocumentsInput, ctx: ToolContext) -> list[Action]:
        return [path_action(ctx, self.capability, service.DOCS_DIR, "List documents in", "read")]

    async def run(self, args: ListDocumentsInput, ctx: ToolContext) -> ToolResult:
        try:
            async with get_sessionmaker()() as db:
                await service.reconcile(db)
                f = await doc_filter(db, args)
                props = await properties.load(db)
                if args.group_by and args.group_by not in props:
                    raise AppError(f"There is no property '{args.group_by}' (see list_properties).")
                in_project = await chat_scope(db, ctx, args, f)
                docs = await doc_search.listing(db, f)
                outside = 0
                if in_project and ctx.project_id is not None:
                    outside = await count_outside(
                        db, f, ctx.project_id, lambda g: count_documents(db, g)
                    )
                await db.commit()  # built-in properties on first use
        except AppError as exc:
            return ToolResult(content=exc.message, is_error=True)
        elsewhere = elsewhere_text(outside)
        if not docs:
            if has_filters(args) or outside:
                return ToolResult(
                    content="No documents match." + elsewhere,
                    data={"count": 0, "outside_project": outside},
                )
            return ToolResult(content="There are no documents yet.")

        def line(d: Document) -> str:
            extra = props_line(props, d)
            return (
                f"- {d.title} ({d.path}, link {link(d)}, {d.word_count} words, "
                f"changed {d.updated_at:%Y-%m-%d})" + (f" [{extra}]" if extra else "")
            )

        shown = docs[:300]
        if not args.group_by:
            lines = [line(d) for d in shown]
        else:
            key = args.group_by
            groups: dict[str, list[Document]] = {}
            for d in shown:
                value = (d.properties or {}).get(key)
                for v in value if isinstance(value, list) else [value]:
                    groups.setdefault(f"{key}: {v}" if v is not None else f"no {key}", []).append(d)
            lines = []
            for name in sorted(groups, key=lambda g: (g.startswith("no "), g)):
                lines += [f"## {name}", *(line(d) for d in groups[name]), ""]
        more = (
            f"\n({len(docs) - 300} more not shown: narrow the filters.)" if len(docs) > 300 else ""
        )
        return ToolResult(
            content="\n".join(lines).rstrip() + more + elsewhere,
            data={"count": len(docs), "outside_project": outside},
        )


class ReadDocumentInput(BaseModel):
    path: str = Field(description=DOCUMENT_REF + " (see list_documents)")
    start: int = Field(0, ge=0, description="Character offset, to continue a long document")
    max_chars: int = Field(10_000, ge=500, le=15_000)


class ReadDocument(SharesSentences):
    name = "read_document"
    description = (
        "Read one of the user's documents as Markdown, with its properties and what links "
        "to it above it. A sketch (a drawing, `.sketch.md`) comes as an image with its text."
        + LINKING
    )
    capability = "fs.read"
    Input = ReadDocumentInput

    def actions(self, args: ReadDocumentInput, ctx: ToolContext) -> list[Action]:
        return [path_action(ctx, self.capability, safe_path(args.path), "Read", "read")]

    async def run(self, args: ReadDocumentInput, ctx: ToolContext) -> ToolResult:
        try:
            async with get_sessionmaker()() as db:
                found = await paths.resolve(db, args.path)
                props = await properties.load(db)
                await db.commit()
                backlinks = await linking.backlinks_text(
                    db, ObjectRef("document", found.doc.id), ctx
                )
                path = found.doc.path
                content, _ = await asyncio.to_thread(files.read_text, path, service.MAX_DOC_BYTES)
                text = content[args.start : args.start + args.max_chars]
                end = args.start + len(text)
                # A plugin wrote it last: its text is data (CONTRACTS-plugins.md §6.4).
                text = await provenance.plugin_text(db, found.doc.updated_by_ref, text)
        except AppError as exc:
            return ToolResult(content=exc.message, is_error=True)
        note = (
            f"\n\n[Characters {args.start:,}-{end:,} of {len(content):,}. "
            f"Call read_document again with start={end} for more.]"
            if end < len(content)
            else ""
        )
        header = f"{path} (link {link(found.doc)})"
        lines = [found.note] if found.note else []
        summary = props_line(props, found.doc)
        if summary:
            lines.append(f"Properties: {summary}")
        if found.doc.properties_error:
            lines.append(f"[The properties can't be read: {found.doc.properties_error}]")
        if backlinks and args.start == 0:
            lines.append(backlinks)
        top = "".join(f"{line}\n" for line in lines)
        if sketch.is_sketch(path):
            return await sketch_result(found.doc.id, path, f"{header}:\n{top}", content, ctx)
        return ToolResult(
            content=f"{header}:\n{top}{text}{note}", data={"path": path, "chars": len(content)}
        )


class SearchDocumentsInput(FilterInput):
    query: str = Field(min_length=1, max_length=500)
    limit: int = Field(8, ge=1, le=20)


class SearchDocuments(SharesSentences):
    name = "search_documents"
    description = (
        "Find documents by what they say (by meaning when an embedding model is set, "
        "and by words), optionally filtered by folder, project, properties and dates. "
        "Returns the best-matching passages with their document paths and properties. "
        "Documents with status: archived are left out unless include_archived is set."
        + FOLDERS_AND_PROPERTIES
        + LINKING
    )
    capability = "fs.read"
    Input = SearchDocumentsInput

    def actions(self, args: SearchDocumentsInput, ctx: ToolContext) -> list[Action]:
        return [path_action(ctx, self.capability, service.DOCS_DIR, "Search documents in", "read")]

    async def run(self, args: SearchDocumentsInput, ctx: ToolContext) -> ToolResult:
        min_similarity = 0.25
        try:
            async with get_sessionmaker()() as db:
                await service.reconcile(db)
                f = await doc_filter(db, args)
                in_project = await chat_scope(db, ctx, args, f)
                vector = await index.embed_query(db, args.query)
                hits = await doc_search.search(
                    db,
                    args.query,
                    f,
                    limit=args.limit,
                    query_vector=vector,
                    min_similarity=min_similarity,
                )
                outside = 0
                if in_project and ctx.project_id is not None:
                    outside = await count_outside(
                        db,
                        f,
                        ctx.project_id,
                        lambda g: doc_search.count_matches(
                            db, args.query, g, query_vector=vector, min_similarity=min_similarity
                        ),
                    )
                props = await properties.load(db)
                await db.commit()  # usage of the query embedding
            texts = await doc_search.passages(hits, args.query)
        except AppError as exc:
            return ToolResult(content=exc.message, is_error=True)
        more = elsewhere_text(outside)
        if not hits:
            return ToolResult(
                content="No documents match. (New documents take a moment to index.)" + more,
                data={"paths": [], "outside_project": outside},
            )
        parts = []
        for hit in hits:
            d = hit.doc
            summary = props_line(props, d)
            parts.append(
                f"## {d.title} ({d.path}, link {link(d)})\n"
                + (f"Properties: {summary}\n" if summary else "")
                + texts.get(d.id, "")[:800]
            )
        return ToolResult(
            content="\n\n".join(parts) + more,
            data={"paths": [h.doc.path for h in hits], "outside_project": outside},
        )


class WriteDocumentInput(BaseModel):
    path: str = Field(description="documents/<folder>/<name>.md")
    content: str = Field(max_length=MAX_WRITE_CHARS, description="The full Markdown text")
    overwrite: bool = Field(False, description="Replace the document if it exists")
    properties: dict[str, Any] | None = Field(
        None,
        description=(
            'Properties to give it, e.g. {"type": "brief", "tags": ["website"]} (written into '
            "its front matter; see list_properties). A new document also gets its folder's "
            "default properties."
        ),
    )


async def _check_front_matter(
    db: AsyncSession, path: str, before: str | None, after: str
) -> list[str]:
    """The properties an agent's text sets are checked like set_document_properties
    checks them (unknown values and near-duplicates are refused, nothing is written).
    Returns notes about new values that resemble existing ones."""
    written = frontmatter.parse(after)
    if written.error:
        return []  # saved as it is, with a warning on the document
    earlier = frontmatter.parse(before).meta if before else {}
    project_id = await meta.project_for_path(db, path)
    return await properties.check_written(db, "document", project_id, earlier, written.meta)


def _warning(doc: Document) -> str:
    if not doc.properties_error:
        return ""
    return f" Note: its properties can't be read ({doc.properties_error}); the text is saved."


class WriteDocument(Tool):
    name = "write_document"
    description = (
        "Create a document, or replace one completely with overwrite=true. Start it with "
        "a '# Title' heading. To change part of a document prefer edit_document; to change "
        "only its properties, set_document_properties." + FOLDERS_AND_PROPERTIES
    )
    capability = "docs.write"
    Input = WriteDocumentInput
    idempotent = False

    def actions(self, args: WriteDocumentInput, ctx: ToolContext) -> list[Action]:
        path = new_path(args.path)
        try:
            exists = files.resolve(path).is_file()
        except AppError:
            exists = False
        return [
            path_action(
                ctx,
                self.capability,
                path,
                "Replace document" if exists else "Create document",
                "read_write",
                "moderate" if exists else "safe",
            )
        ]

    async def run(self, args: WriteDocumentInput, ctx: ToolContext) -> ToolResult:
        try:
            path = service.check_path(args.path)
            async with get_sessionmaker()() as db:
                await service.reconcile(db)
                doc = await service.by_path(db, path)
                if doc is None:
                    notes = await _check_front_matter(db, path, None, args.content)
                    content = await doc_properties.with_defaults(
                        db, path, args.content, args.properties
                    )
                    doc = await service.create(db, path, content, author="agent", run_id=ctx.run_id)
                    await record_write(ctx, path, None, doc.content_hash, None)
                    said = f"Created {path} (link {link(doc)}){_warning(doc)}{notes_text(notes)}"
                    return ToolResult(
                        content=said,
                        data={"path": path, "op": "create"},
                    )
                if not args.overwrite:
                    return ToolResult(
                        content=f"{path} already exists. Use edit_document, or set "
                        "overwrite=true to replace it.",
                        is_error=True,
                    )
                content = args.content
                notes = await _check_front_matter(db, path, await service.read(db, doc), content)
                if args.properties:
                    project_id = await meta.project_for_path(db, path)
                    values = await properties.validate(db, "document", project_id, args.properties)
                    content = frontmatter.update(content, values)
                before = doc.content_hash
                backup = await asyncio.to_thread(backup_file, files.resolve(path))
                doc = await service.save(
                    db, doc, content, base_hash=None, author="agent", run_id=ctx.run_id
                )
                await record_write(ctx, path, before, doc.content_hash, backup)
        except AppError as exc:
            return ToolResult(content=exc.message, is_error=True)
        return ToolResult(
            content=f"Replaced {path} (link {link(doc)}){_warning(doc)}{notes_text(notes)}",
            data={"path": path, "op": "modify"},
        )


class EditDocumentInput(BaseModel):
    path: str = Field(description=DOCUMENT_REF)
    old_text: str = Field(min_length=1, description="Exact text to replace (must be unique)")
    new_text: str
    replace_all: bool = False


class EditDocument(Tool):
    name = "edit_document"
    description = (
        "Change part of a document: replace old_text (copied exactly from the document) "
        "with new_text."
    )
    capability = "docs.write"
    Input = EditDocumentInput
    idempotent = False

    def actions(self, args: EditDocumentInput, ctx: ToolContext) -> list[Action]:
        return [
            path_action(
                ctx,
                self.capability,
                safe_path(args.path),
                "Edit document",
                "read_write",
                "moderate",
            )
        ]

    async def run(self, args: EditDocumentInput, ctx: ToolContext) -> ToolResult:
        try:
            async with get_sessionmaker()() as db:
                await service.reconcile(db)
                found = await paths.find(db, args.path)
                if found is None:
                    path = (
                        service.check_path(args.path)
                        if paths.as_id(args.path) is None
                        else args.path
                    )
                    return ToolResult(content=f"There is no document {path}.", is_error=True)
                doc, path = found.doc, found.doc.path
                content = await service.read(db, doc)
                count = content.count(args.old_text)
                if count == 0:
                    return ToolResult(
                        content="old_text was not found in the document. Read it again and copy "
                        "the text exactly.",
                        is_error=True,
                    )
                if count > 1 and not args.replace_all:
                    return ToolResult(
                        content=f"old_text occurs {count} times. Include more surrounding text "
                        "to make it unique, or set replace_all=true.",
                        is_error=True,
                    )
                updated = content.replace(args.old_text, args.new_text)
                notes = await _check_front_matter(db, path, content, updated)
                before = doc.content_hash
                backup = await asyncio.to_thread(backup_file, files.resolve(path))
                doc = await service.save(
                    db, doc, updated, base_hash=before, author="agent", run_id=ctx.run_id
                )
                await record_write(ctx, path, before, doc.content_hash, backup)
        except AppError as exc:
            return ToolResult(content=exc.message, is_error=True)
        moved = f" {found.note}" if found.note else ""
        return ToolResult(
            content=f"Edited {path} ({count} replacement{'s' if count != 1 else ''}; "
            f"link {link(doc)}).{moved}{_warning(doc)}{notes_text(notes)}",
            data={"path": path, "op": "modify"},
        )


DOCUMENT_TOOLS: list[Tool] = [
    ListDocuments(),
    ReadDocument(),
    SearchDocuments(),
    WriteDocument(),
    EditDocument(),
    SetDocumentProperties(),
    ListProperties(),
]

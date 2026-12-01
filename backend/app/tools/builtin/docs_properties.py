"""The document property tools: set_document_properties and list_properties
(tools/builtin/docs.py has the others)."""

import asyncio
from collections import Counter
from typing import Any

from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.core.errors import AppError
from app.features.documents import meta, paths, service
from app.features.documents import properties as doc_properties
from app.features.documents.models import Document
from app.features.properties import frontmatter
from app.features.properties import items as item_properties
from app.features.properties import service as properties
from app.features.tasks.models import Project
from app.policy.models import Action
from app.tools.base import Tool, ToolContext, ToolResult
from app.tools.builtin.docs_common import (
    FOLDERS_AND_PROPERTIES,
    SharesSentences,
    notes_text,
    props_line,
    record_write,
    safe_path,
)
from app.tools.builtin.workspace import backup_file, path_action
from app.workspace import files


class SetDocumentPropertiesInput(BaseModel):
    documents: list[str] = Field(
        min_length=1, max_length=50, description="Paths, ids or links of the documents"
    )
    set: dict[str, Any] = Field(
        default_factory=dict,
        description=(
            'Properties to set, e.g. {"client": "ludmyla-doula", "tags": ["website", "legal"]}: '
            "select values are slugs, tags a list, dates YYYY-MM-DD. A tags list replaces the "
            "document's tags."
        ),
    )
    remove: list[str] = Field(default_factory=list, description="Property keys to remove")
    create_value: bool = Field(
        False,
        description=(
            "Add a value that isn't in a property's list yet (asks the user). New tags need "
            "nothing; reuse existing values whenever one fits."
        ),
    )
    suggest: bool = Field(
        False,
        description=(
            "Don't change the documents: put the properties up for the user to review and "
            "apply (to tag many existing documents at once)."
        ),
    )


class SetDocumentProperties(SharesSentences):
    name = "set_document_properties"
    description = (
        "Set or remove properties of one or more documents (written into their front "
        "matter, with a revision). Keys and values must exist: call list_properties first. "
        "Unknown keys, values not in a property's list and near-duplicates of existing "
        "values are refused with the closest existing ones." + FOLDERS_AND_PROPERTIES
    )
    capability = "docs.write"
    Input = SetDocumentPropertiesInput
    idempotent = False

    def actions(self, args: SetDocumentPropertiesInput, ctx: ToolContext) -> list[Action]:
        if args.suggest:  # nothing changes until the user applies them
            return [
                path_action(ctx, "fs.read", safe_path(ref), "Suggest properties for", "read")
                for ref in args.documents
            ]
        out = []
        for ref in args.documents:
            action = path_action(
                ctx, self.capability, safe_path(ref), "Set properties of", "read_write", "moderate"
            )
            if args.create_value:
                action.always_ask = "It adds new values to a property's list"
            out.append(action)
        return out

    async def run(self, args: SetDocumentPropertiesInput, ctx: ToolContext) -> ToolResult:
        changes: dict[str, Any] = {**args.set, **{k: None for k in args.remove}}
        if not changes:
            return ToolResult(content="Nothing to change: give set or remove.", is_error=True)
        done: list[str] = []
        try:
            async with get_sessionmaker()() as db:
                await service.reconcile(db)
                ids = list(
                    dict.fromkeys([(await paths.resolve(db, ref)).doc.id for ref in args.documents])
                )
                normalised: dict[str, Any] = {}
                notes: list[str] = []
                # Check every document first, so a bad value changes nothing at all.
                for doc_id in ids:
                    checked = await service.get(db, doc_id)
                    frontmatter.update(await service.read(db, checked), {})  # readable block
                    project_id = await meta.project_for_path(db, checked.path)
                    normalised, notes = await properties.validate_noting(
                        db, "document", project_id, changes, create_values=args.create_value
                    )
                await db.rollback()  # values the check made are made again when used
                if args.suggest:
                    count = await doc_properties.suggest(db, ids, normalised)
                    return ToolResult(
                        content=f"Suggested for {count} document{'s' if count != 1 else ''}: "
                        "the user reviews them under Documents > Suggested properties.",
                        data={"suggested": count},
                    )
                for doc_id in ids:
                    doc = await db.get(Document, doc_id)
                    if doc is None:
                        continue
                    before = doc.content_hash
                    backup = await asyncio.to_thread(backup_file, files.resolve(doc.path))
                    doc = await doc_properties.set_properties(
                        db,
                        doc,
                        changes,
                        base_hash=None,
                        author="agent",
                        run_id=ctx.run_id,
                        create_values=args.create_value,
                    )
                    if doc.content_hash != before:
                        await record_write(ctx, doc.path, before, doc.content_hash, backup)
                    props = await properties.load(db)
                    done.append(
                        f"- {doc.title} ({doc.path}): {props_line(props, doc) or 'no properties'}"
                    )
                await db.commit()
        except AppError as exc:
            return ToolResult(content=exc.message, is_error=True, data=_problems(exc))
        return ToolResult(
            content="Properties now:\n" + "\n".join(done) + notes_text(notes),
            data={"count": len(done)},
        )


def _problems(exc: AppError) -> dict[str, Any] | None:
    if exc.code != "property_invalid" or not isinstance(exc.details, dict):
        return None
    return {"errors": exc.details.get("errors", [])}


class ListPropertiesInput(BaseModel):
    key: str | None = Field(None, max_length=60, description="Only this property")


class ListProperties(Tool):
    name = "list_properties"
    description = (
        "The properties documents, tasks and events can have (type, status, tags, client, "
        "...): their keys, types, what they are for, allowed values (slugs) and how many "
        "items use each value. Call this before setting or filtering by properties, and "
        "reuse existing values." + FOLDERS_AND_PROPERTIES
    )
    capability = "fs.read"
    Input = ListPropertiesInput

    def actions(self, args: ListPropertiesInput, ctx: ToolContext) -> list[Action]:
        return [path_action(ctx, self.capability, service.DOCS_DIR, "List properties of", "read")]

    async def run(self, args: ListPropertiesInput, ctx: ToolContext) -> ToolResult:
        async with get_sessionmaker()() as db:
            await service.reconcile(db)
            props = await properties.load(db)
            counts = await properties.value_counts(db, Document.properties)
            for key, counter in (await item_properties.value_counts(db)).items():
                counts.setdefault(key, Counter()).update(counter)
            names = {str(p.id): p.name for p in await projects_all(db)}
            await db.commit()
        lines = []
        for key, prop in props.items():
            d = prop.definition
            if args.key and key != args.key:
                continue
            if (
                d.project_ids is not None
                and ctx.project_id is not None
                and str(ctx.project_id) not in d.project_ids
            ):
                continue  # another project's property
            notes = [d.type]
            if set(d.applies_to) != set(properties.APPLIES_TO):
                notes.append("for " + ", ".join(f"{t}s" for t in d.applies_to))
            if d.label.lower() != key:
                notes.append(f'"{d.label}"')
            if d.project_ids is not None:
                notes.append(
                    "only in " + ", ".join(names.get(p, "a deleted project") for p in d.project_ids)
                )
            if d.open_vocabulary:
                notes.append("open: new values need no approval")
            used: Counter[str] = counts.get(key) or Counter()
            head = f"- {key} ({'; '.join(notes)})"
            if prop.type in properties.SELECT_TYPES:
                values = [
                    o.slug
                    + (f' "{o.label}"' if o.label.lower() != o.slug.replace("-", " ") else "")
                    + (f" ({used[o.slug]})" if used.get(o.slug) else "")
                    for o in prop.options
                ]
                head += ": " + (", ".join(values) if values else "no values yet")
            elif used:
                head += f": used by {sum(used.values())} items"
            lines.append(head)
        if not lines:
            return ToolResult(
                content=f"There is no property '{args.key}'." if args.key else "No properties."
            )
        return ToolResult(content="\n".join(lines), data={"count": len(lines)})


async def projects_all(db: AsyncSession) -> list[Project]:
    return list(await db.scalars(select(Project)))

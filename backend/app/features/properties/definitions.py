"""Creating and changing property definitions and their options
(features/properties/service.py)."""

import re
import uuid
from typing import Literal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError, Conflict, NotFound
from app.features.documents.models import Document
from app.features.properties.models import PropertyDefinition, PropertyOption
from app.features.properties.props import (
    APPLIES_TO,
    KEY_PATTERN,
    PROPERTY_TYPES,
    RESERVED_KEYS,
    SELECT_TYPES,
    ensure_builtins,
    normalise,
)

# -- definitions -------------------------------------------------------------------------


async def get_definition(db: AsyncSession, definition_id: uuid.UUID) -> PropertyDefinition:
    definition = await db.get(PropertyDefinition, definition_id)
    if definition is None:
        raise NotFound("Property not found")
    return definition


async def get_option(
    db: AsyncSession, definition: PropertyDefinition, option_id: uuid.UUID
) -> PropertyOption:
    option = await db.get(PropertyOption, option_id)
    if option is None or option.definition_id != definition.id:
        raise NotFound("Value not found")
    return option


def _check_scope(applies_to: list[str], project_ids: list[uuid.UUID] | None) -> None:
    if not applies_to or any(t not in APPLIES_TO for t in applies_to):
        raise AppError("A property applies to documents, tasks or events", code="property_scope")
    if project_ids is not None and not project_ids:
        raise AppError("Choose at least one project, or make it global", code="property_scope")


async def create_definition(
    db: AsyncSession,
    *,
    key: str,
    label: str,
    type: str,
    applies_to: list[str],
    project_ids: list[uuid.UUID] | None,
    options: list[str],
) -> PropertyDefinition:
    """A new property, with its first values (labels; slugs are made from them). Commits."""
    await ensure_builtins(db)
    key = key.strip().lower()
    if not re.match(KEY_PATTERN, key) or key in RESERVED_KEYS:
        raise AppError(
            "A key is a short lower-case name (letters, digits, - or _)", code="property_key"
        )
    if type not in PROPERTY_TYPES:
        raise AppError(f"Unknown property type: {type}", code="property_type")
    _check_scope(applies_to, project_ids)
    if await db.scalar(select(PropertyDefinition.id).where(PropertyDefinition.key == key)):
        raise Conflict(f"A property '{key}' already exists", code="property_exists")
    count = len(list(await db.scalars(select(PropertyDefinition.id))))
    definition = PropertyDefinition(
        key=key,
        label=label.strip() or key,
        type=type,
        applies_to=list(dict.fromkeys(applies_to)),
        project_ids=[str(p) for p in project_ids] if project_ids is not None else None,
        open_vocabulary=False,
        builtin=False,
        sort_order=count,
    )
    db.add(definition)
    await db.flush()
    if type in SELECT_TYPES:
        for label_text in options:
            await _add_option(db, definition, label_text, None)
    await db.commit()
    return definition


async def update_definition(
    db: AsyncSession,
    definition: PropertyDefinition,
    *,
    label: str | None = None,
    applies_to: list[str] | None = None,
    project_ids: list[uuid.UUID] | None | Literal["keep"] = "keep",
    sort_order: int | None = None,
) -> PropertyDefinition:
    """Change what shows and where a property may be used (never its key or type:
    files store them). Built-ins stay global. Commits."""
    if label is not None:
        definition.label = label.strip() or definition.key
    if applies_to is not None:
        _check_scope(applies_to, None)
        definition.applies_to = list(dict.fromkeys(applies_to))
    if project_ids != "keep":
        if definition.builtin and project_ids is not None:
            raise AppError("Built-in properties are for every project", code="property_scope")
        _check_scope(definition.applies_to, project_ids)
        definition.project_ids = [str(p) for p in project_ids] if project_ids is not None else None
    if sort_order is not None:
        definition.sort_order = sort_order
    await db.commit()
    return definition


async def delete_definition(db: AsyncSession, definition: PropertyDefinition) -> None:
    """Remove a property. Files keep what they say; the key is just no longer indexed."""
    if definition.builtin:
        raise AppError("Built-in properties can't be removed", code="property_builtin")
    await db.delete(definition)
    await db.commit()


async def _add_option(
    db: AsyncSession, definition: PropertyDefinition, label: str, slug: str | None
) -> PropertyOption:
    slug = normalise(slug or label)
    if not slug:
        raise AppError("A value needs a name", code="property_value")
    taken = await db.scalar(
        select(PropertyOption.id).where(
            PropertyOption.definition_id == definition.id, PropertyOption.slug == slug
        )
    )
    if taken:
        raise Conflict(f"The value '{slug}' already exists", code="property_value_exists")
    count = len(
        list(
            await db.scalars(
                select(PropertyOption.id).where(PropertyOption.definition_id == definition.id)
            )
        )
    )
    option = PropertyOption(
        definition_id=definition.id, slug=slug, label=label.strip()[:120] or slug, sort_order=count
    )
    db.add(option)
    await db.flush()
    return option


async def add_option(
    db: AsyncSession, definition: PropertyDefinition, label: str, slug: str | None = None
) -> PropertyOption:
    """A new allowed value (made by the user in Settings: no near-duplicate check, the
    user decides). Commits."""
    if definition.type not in SELECT_TYPES:
        raise AppError("Only select properties have a list of values", code="property_type")
    option = await _add_option(db, definition, label, slug)
    await db.commit()
    return option


async def update_option(
    db: AsyncSession,
    option: PropertyOption,
    *,
    label: str | None = None,
    hub_document_id: uuid.UUID | None | Literal["keep"] = "keep",
    sort_order: int | None = None,
) -> PropertyOption:
    """Change a value's label (touches no files), hub page or place. Commits."""
    if label is not None:
        option.label = label.strip()[:120] or option.slug
    if hub_document_id != "keep":
        if hub_document_id is not None and await db.get(Document, hub_document_id) is None:
            raise NotFound("That document doesn't exist")
        option.hub_document_id = hub_document_id
    if sort_order is not None:
        option.sort_order = sort_order
    await db.commit()
    return option

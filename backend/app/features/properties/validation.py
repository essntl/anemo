"""Checking property values before they are written (features/properties/service.py):
unknown values, near-duplicates, scope, and values from front matter."""

import difflib
import math
import uuid
from dataclasses import dataclass, field
from datetime import date
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.features.properties.models import PropertyOption
from app.features.properties.props import (
    MAX_TEXT,
    SELECT_TYPES,
    Prop,
    extends,
    in_scope,
    load,
    normalise,
)
from app.features.tasks.models import Project


@dataclass
class Problem:
    key: str
    value: Any
    message: str
    suggestions: list[str] = field(default_factory=list)


class _Check:
    """One run of validation: collects problems, creates new values as allowed."""

    def __init__(
        self,
        db: AsyncSession,
        props: dict[str, Prop],
        *,
        create_values: bool,
        from_file: bool,
        check_near: bool,
    ) -> None:
        self.db = db
        self.props = props
        self.create_values = create_values
        self.from_file = from_file
        self.check_near = check_near
        self.problems: list[Problem] = []
        self.notes: list[str] = []  # new values that resemble existing ones

    def fail(
        self, key: str, value: Any, message: str, suggestions: list[str] | None = None
    ) -> None:
        self.problems.append(Problem(key, value, message, suggestions or []))

    async def option(self, prop: Prop, value: Any) -> str | None:
        if not isinstance(value, str) or not value.strip():
            self.fail(prop.key, value, "must be one of its values (a text)", prop.closest(""))
            return None
        found = prop.option(value)
        if found is not None:
            return found.slug
        near = prop.near(value)
        allowed = prop.definition.open_vocabulary or self.create_values
        if near and self.check_near:
            names = ", ".join(o.slug for o in near)
            self.fail(
                prop.key,
                value,
                f"'{value}' is nearly an existing value: {names}. Use that one",
                [o.slug for o in near],
            )
            return None
        if not allowed:
            self.fail(
                prop.key,
                value,
                f"'{value}' is not one of its values",
                prop.closest(value),
            )
            return None
        slug = normalise(value)
        if not slug:
            self.fail(prop.key, value, "is not a usable value")
            return None
        existing = next((o for o in prop.options if o.slug == slug), None)
        if existing is not None:
            return existing.slug
        option = PropertyOption(
            definition_id=prop.definition.id,
            slug=slug,
            label=value.strip()[:120],
            sort_order=len(prop.options),
        )
        self.db.add(option)
        prop.options.append(option)
        similar = [o.slug for o in prop.options if o is not option and extends(slug, o.slug)]
        if similar:
            self.notes.append(
                f"{prop.key}: '{slug}' is a new value; similar existing ones: {', '.join(similar)}"
            )
        return slug

    async def value(self, prop: Prop, value: Any) -> Any:
        kind = prop.type
        key = prop.key
        if kind == "select":
            return await self.option(prop, value)
        if kind == "multi_select":
            items = value if isinstance(value, list) else [value]
            out: list[str] = []
            for item in items:
                slug = await self.option(prop, item)
                if slug is not None and slug not in out:
                    out.append(slug)
            return out
        if kind == "text":
            if isinstance(value, bool) or not isinstance(value, str | int | float):
                self.fail(key, value, "must be a text")
                return None
            text = str(value).strip()
            if len(text) > MAX_TEXT:
                self.fail(key, value, f"is longer than {MAX_TEXT} characters")
                return None
            return text
        if kind == "number":
            if isinstance(value, bool):
                self.fail(key, value, "must be a number")
                return None
            if isinstance(value, int):
                return value
            try:
                number = value if isinstance(value, float) else float(str(value).strip())
            except ValueError:
                self.fail(key, value, "must be a number")
                return None
            if not math.isfinite(number):
                self.fail(key, value, "must be a finite number")
                return None
            return int(number) if number.is_integer() and not isinstance(value, float) else number
        if kind == "checkbox":
            if isinstance(value, bool):
                return value
            if isinstance(value, str) and value.strip().lower() in ("true", "false", "yes", "no"):
                return value.strip().lower() in ("true", "yes")
            self.fail(key, value, "must be true or false")
            return None
        if kind == "date":
            try:
                return date.fromisoformat(str(value).strip()).isoformat()
            except ValueError:
                self.fail(key, value, "must be a date (YYYY-MM-DD)")
                return None
        self.fail(key, value, f"has an unknown type {kind}")
        return None


async def _project_names(db: AsyncSession, ids: list[str]) -> str:
    uuids = []
    for i in ids:
        try:
            uuids.append(uuid.UUID(i))
        except ValueError:
            continue
    names = (
        list(await db.scalars(select(Project.name).where(Project.id.in_(uuids)))) if uuids else []
    )
    return ", ".join(names) or "other projects"


def raise_problems(problems: list[Problem]) -> None:
    lines = []
    for p in problems:
        hint = f" (closest: {', '.join(p.suggestions)})" if p.suggestions else ""
        lines.append(f"{p.key}: {p.message}{hint}.")
    raise AppError(
        " ".join(lines),
        code="property_invalid",
        details={
            "errors": [
                {"key": p.key, "value": p.value, "message": p.message, "suggestions": p.suggestions}
                for p in problems
            ]
        },
    )


async def _check(
    db: AsyncSession,
    object_type: str,
    project_id: uuid.UUID | None,
    values: dict[str, Any],
    *,
    create_values: bool,
    from_file: bool,
    check_near: bool,
) -> tuple[dict[str, Any], list[Problem], list[str]]:
    props = await load(db)
    check = _Check(
        db, props, create_values=create_values, from_file=from_file, check_near=check_near
    )
    out: dict[str, Any] = {}
    for key, value in values.items():
        prop = props.get(key)
        if prop is None:
            if from_file:
                continue  # other front matter (title, keys of other programs): not ours
            check.fail(
                key,
                value,
                "is not a defined property",
                difflib.get_close_matches(key, list(props), n=3, cutoff=0.5),
            )
            continue
        if object_type not in prop.definition.applies_to:
            check.fail(key, value, f"is not used for {object_type}s")
            continue
        if not in_scope(prop, object_type, project_id):
            names = await _project_names(db, prop.definition.project_ids or [])
            check.fail(key, value, f"is only for the projects {names}")
            continue
        if value is None or value == [] or value == "":
            out[key] = None  # remove it
            continue
        before = len(check.problems)
        normalised = await check.value(prop, value)
        if len(check.problems) == before:
            out[key] = normalised
    if check.problems:
        return {}, check.problems, []
    await db.flush()
    return out, [], check.notes


async def validate_noting(
    db: AsyncSession,
    object_type: str,
    project_id: uuid.UUID | None,
    values: dict[str, Any],
    *,
    create_values: bool = False,
) -> tuple[dict[str, Any], list[str]]:
    """As validate(), with notes about new values that resemble existing ones
    (`legal-review` next to `legal`): allowed, but worth telling."""
    out, problems, notes = await _check(
        db,
        object_type,
        project_id,
        values,
        create_values=create_values,
        from_file=False,
        check_near=True,
    )
    if problems:
        raise_problems(problems)
    return out, notes


async def validate(
    db: AsyncSession,
    object_type: str,
    project_id: uuid.UUID | None,
    values: dict[str, Any],
    *,
    create_values: bool = False,
) -> dict[str, Any]:
    """The values, checked and normalised (slugs for select values, "YYYY-MM-DD" dates,
    finite numbers, booleans). A None (or empty) value means "remove the key" and
    stays None.

    Raises AppError code "property_invalid", with `details.errors` listing each
    problem and the closest existing values. Unknown keys, values not in a closed
    list (unless `create_values`) and near-duplicates are refused. New values of an
    open vocabulary (`tags`), and with `create_values` of a closed list, are created
    (flushed, not committed: the caller's change commits them)."""
    out, _ = await validate_noting(db, object_type, project_id, values, create_values=create_values)
    return out


def names(value: str, slug: str, label: str) -> bool:
    """Whether `value` names the option (slug, label): its slug, its slug or label in
    any case, or a spelling whose normal form is the slug ("Ludmyla Doula", "ludmyla
    doula" and "ludmyla-doula" all name `ludmyla-doula`)."""
    folded = value.strip().casefold()
    return (
        value == slug
        or folded in (slug.casefold(), label.strip().casefold())
        or (normalise(value) == slug)
    )


async def resolve_open(db: AsyncSession, key: str, values: list[str]) -> list[str]:
    """The slugs of these values of an open-vocabulary property, as a task's `tags`
    parameter gives them: an existing value they name (Prop.option, or its normal form
    as the slug), else a new value with the normal form as its slug and the text as its
    label. No near-duplicate check: the tags parameter works as it always did. Values
    with no usable normal form are left out. Flushes, doesn't commit."""
    prop = (await load(db)).get(key)
    if prop is None or not prop.definition.open_vocabulary or prop.type not in SELECT_TYPES:
        return []
    out: list[str] = []
    for value in values:
        found = prop.option(value) if value else None
        if found is None:
            slug = normalise(value or "")
            if not slug:
                continue
            found = next((o for o in prop.options if o.slug == slug), None)
            if found is None:
                found = PropertyOption(
                    definition_id=prop.definition.id,
                    slug=slug,
                    label=value.strip()[:120],
                    sort_order=len(prop.options),
                )
                db.add(found)
                prop.options.append(found)
        if found.slug not in out:
            out.append(found.slug)
    await db.flush()
    return out


async def check_written(
    db: AsyncSession,
    object_type: str,
    project_id: uuid.UUID | None,
    before: dict[str, Any],
    after: dict[str, Any],
) -> list[str]:
    """Front matter an agent is about to save: the properties it changes must be valid
    and must not be near-duplicates of existing values (as set_document_properties
    checks them). Other keys, and values the text already had, are left alone (a file
    edited by hand keeps whatever it says). Raises AppError code property_invalid;
    returns notes about new values that resemble existing ones."""
    changed = {k: v for k, v in after.items() if before.get(k) != v}
    _, problems, notes = await _check(
        db,
        object_type,
        project_id,
        changed,
        create_values=False,
        from_file=True,
        check_near=True,
    )
    if problems:
        raise_problems(problems)
    return notes


async def from_front_matter(
    db: AsyncSession, object_type: str, project_id: uuid.UUID | None, meta: dict[str, Any]
) -> tuple[dict[str, Any], str | None]:
    """The properties a file's front matter gives, or ({}, why not) when they are not
    valid. Keys without a definition are left alone (other programs' front matter);
    new tags written by hand are added to the vocabulary."""
    out, problems, _ = await _check(
        db,
        object_type,
        project_id,
        meta,
        create_values=False,
        from_file=True,
        check_near=False,
    )
    if problems:
        return {}, " ".join(
            f"{p.key}: {p.message}"
            + (f" (closest: {', '.join(p.suggestions)})" if p.suggestions else "")
            + "."
            for p in problems
        )
    return {k: v for k, v in out.items() if v is not None}, None

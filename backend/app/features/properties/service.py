"""Properties: typed, defined metadata on documents (and, later, tasks and events).

Properties are defined, not invented. A definition (Settings > Properties) names a
key, its type, the object types and projects it is for, and for select types the
allowed values: each with a stable slug (what files and rows store) and a label (what
the UI shows). `validate()` is the one place where values are checked and normalised;
everything that sets properties goes through it. The near-duplicate check is here too.

Built-in, global definitions (`type`, `status`, `tags`) are created on first use.
`tags` has an open vocabulary: new tags need no approval, but a tag that is nearly
one that exists ("Website" next to "website", "legl" next to "legal") is refused and
the existing one suggested. Every other select property has a closed list.
"""

import difflib
import uuid
from collections import Counter
from typing import Any

from sqlalchemy import ColumnElement, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from app.features.properties.definitions import add_option as add_option
from app.features.properties.definitions import create_definition as create_definition
from app.features.properties.definitions import delete_definition as delete_definition
from app.features.properties.definitions import get_definition as get_definition
from app.features.properties.definitions import get_option as get_option
from app.features.properties.definitions import update_definition as update_definition
from app.features.properties.definitions import update_option as update_option
from app.features.properties.models import PropertyOption

# Others import these from here (`X as X` marks a re-export).
from app.features.properties.props import APPLIES_TO as APPLIES_TO
from app.features.properties.props import ARCHIVED as ARCHIVED
from app.features.properties.props import BUILTINS as BUILTINS
from app.features.properties.props import KEY_PATTERN as KEY_PATTERN
from app.features.properties.props import MAX_TEXT as MAX_TEXT
from app.features.properties.props import NEAR_MIN_CHARS as NEAR_MIN_CHARS
from app.features.properties.props import NEAR_RATIO as NEAR_RATIO
from app.features.properties.props import PROPERTY_TYPES as PROPERTY_TYPES
from app.features.properties.props import RESERVED_KEYS as RESERVED_KEYS
from app.features.properties.props import SELECT_TYPES, Prop, load
from app.features.properties.props import Builtin as Builtin
from app.features.properties.props import PropertyType as PropertyType
from app.features.properties.props import ensure_builtins as ensure_builtins
from app.features.properties.props import extends as extends
from app.features.properties.props import forget as forget
from app.features.properties.props import in_scope as in_scope
from app.features.properties.props import is_near as is_near
from app.features.properties.props import normalise as normalise
from app.features.properties.validation import Problem, raise_problems
from app.features.properties.validation import check_written as check_written
from app.features.properties.validation import from_front_matter as from_front_matter
from app.features.properties.validation import names as names
from app.features.properties.validation import resolve_open as resolve_open
from app.features.properties.validation import validate as validate
from app.features.properties.validation import validate_noting as validate_noting

# -- display -----------------------------------------------------------------------------


def shown(props: dict[str, Prop], values: dict[str, Any]) -> list[tuple[str, str]]:
    """(label, value as shown) for each value, in the definitions' order."""
    out = []
    for key, prop in props.items():
        if key not in values:
            continue
        value = values[key]
        if prop.type == "select":
            text = prop.label_of(str(value))
        elif prop.type == "multi_select":
            text = ", ".join(prop.label_of(str(v)) for v in value)
        elif prop.type == "checkbox":
            text = "yes" if value else "no"
        else:
            text = str(value)
        out.append((prop.definition.label, text))
    return out


def summary(props: dict[str, Prop], values: dict[str, Any]) -> str:
    """The values as the model reads them: `type: brief · tags: website, legal` (slugs,
    so it can filter and set with them)."""
    parts = []
    for key in [k for k in props if k in values] + [k for k in values if k not in props]:
        value = values[key]
        text = ", ".join(map(str, value)) if isinstance(value, list) else str(value)
        if isinstance(value, bool):
            text = "true" if value else "false"
        parts.append(f"{key}: {text}")
    return " · ".join(parts)


# -- counts ------------------------------------------------------------------------------


async def value_counts(
    db: AsyncSession, column: InstrumentedAttribute[Any] | ColumnElement[Any]
) -> dict[str, Counter[str]]:
    """How many rows of a table use each value, per key: {key: {value: count}}.
    Works on any JSONB `properties` column (documents now; tasks and events later)."""
    counts: dict[str, Counter[str]] = {}
    rows: list[dict[str, Any]] = list(await db.scalars(select(column).where(column != {})))
    for values in rows:
        for key, value in (values or {}).items():
            items = value if isinstance(value, list) else [value]
            counter = counts.setdefault(key, Counter())
            for item in items:
                counter[str(item).lower() if isinstance(item, bool) else str(item)] += 1
    return counts


# -- filters -----------------------------------------------------------------------------


async def check_filter(db: AsyncSession, filters: dict[str, Any]) -> dict[str, Any]:
    """A property filter (shape in filters.py) with labels turned into slugs. Unknown
    keys and values are an AppError (code "property_invalid") naming the closest ones:
    a filter on a value nothing can have would silently find nothing."""
    props = await load(db)
    problems: list[Problem] = []

    def one(prop: Prop, value: Any) -> Any:
        if prop.type not in SELECT_TYPES or not isinstance(value, str):
            return value
        option = prop.option(value)
        if option is None:
            problems.append(
                Problem(prop.key, value, f"'{value}' is not one of its values", prop.closest(value))
            )
            return value
        return option.slug

    out: dict[str, Any] = {}
    for key, spec in (filters or {}).items():
        prop = props.get(key)
        if prop is None:
            problems.append(
                Problem(
                    key,
                    spec,
                    "is not a defined property",
                    difflib.get_close_matches(key, list(props), n=3, cutoff=0.5),
                )
            )
            continue
        if isinstance(spec, dict) and len(spec) == 1 and next(iter(spec)) in ("in", "has"):
            op, arg = next(iter(spec.items()))
            out[key] = {
                op: [one(prop, v) for v in arg] if isinstance(arg, list) else one(prop, arg)
            }
        elif isinstance(spec, dict):
            out[key] = spec  # missing (or a shape filters.condition refuses)
        else:
            out[key] = one(prop, spec)
    if problems:
        raise_problems(problems)
    return out


async def key_counts(
    db: AsyncSession, column: InstrumentedAttribute[Any] | ColumnElement[Any]
) -> dict[str, int]:
    """How many rows of a table have a value for each key."""
    rows: list[dict[str, Any]] = list(await db.scalars(select(column).where(column != {})))
    return dict(Counter(key for values in rows for key in values or {}))


async def hub_values(db: AsyncSession, document_id: uuid.UUID) -> list[tuple[Prop, PropertyOption]]:
    """The values whose hub page this document is."""
    props = await load(db)
    return [(p, o) for p in props.values() for o in p.options if o.hub_document_id == document_id]

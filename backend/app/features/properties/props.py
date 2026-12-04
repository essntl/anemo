"""Properties as the app knows them (features/properties/service.py): the built-in ones,
comparing values, and loading every definition with its options once per session."""

import difflib
import re
import unicodedata
import uuid
from dataclasses import dataclass, field
from typing import Literal

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.ids import uuid7
from app.core.refs import ObjectType
from app.features.properties.models import PropertyDefinition, PropertyOption

PropertyType = Literal["select", "multi_select", "text", "date", "number", "checkbox"]
PROPERTY_TYPES: tuple[PropertyType, ...] = (
    "select",
    "multi_select",
    "text",
    "date",
    "number",
    "checkbox",
)
SELECT_TYPES = ("select", "multi_select")
# The object types properties apply to (chats have none).
APPLIES_TO: tuple[ObjectType, ...] = ("document", "task", "event")

MAX_TEXT = 2000
# Near-duplicates: two values whose normal forms are this similar (difflib ratio), unless
# they differ only in digits ("q1-2026" / "q2-2026").
NEAR_RATIO = 0.8
NEAR_MIN_CHARS = 4  # shorter values are only compared exactly ("ui" / "ux" are fine)
_DIGITS = re.compile(r"\d+")

KEY_PATTERN = r"^[a-z][a-z0-9_-]{0,59}$"
RESERVED_KEYS = frozenset({"title"})  # front matter keys with another meaning


@dataclass(frozen=True)
class Builtin:
    key: str
    label: str
    type: PropertyType
    options: tuple[tuple[str, str], ...] = ()
    open_vocabulary: bool = False


BUILTINS: tuple[Builtin, ...] = (
    Builtin(
        "type",
        "Type",
        "select",
        (
            ("note", "Note"),
            ("plan", "Plan"),
            ("brief", "Brief"),
            ("spec", "Spec"),
            ("prompt", "Prompt"),
            ("meeting-notes", "Meeting notes"),
            ("reference", "Reference"),
            ("ledger", "Ledger"),
            ("daily", "Daily"),
            # Written by Day plan & review (docs/specs/31-day-plan.md).
            ("day-plan", "Day plan"),
            ("week-review", "Week review"),
        ),
    ),
    Builtin(
        "status",
        "Status",
        "select",
        (("draft", "Draft"), ("active", "Active"), ("done", "Done"), ("archived", "Archived")),
    ),
    Builtin("tags", "Tags", "multi_select", open_vocabulary=True),
    Builtin("keep_active", "Keep active", "checkbox"),
)
ARCHIVED = ("status", "archived")  # excluded from searches unless asked for


# -- values ------------------------------------------------------------------------------


def normalise(value: str) -> str:
    """A value's normal form: lower case, words joined by hyphens, letters of any
    script kept ("Ludmyla Doula" -> "ludmyla-doula", "Юридичне" -> "юридичне").
    Near-duplicates are compared in this form, and a new value gets it as its slug."""
    text = unicodedata.normalize("NFC", value).strip().lower()
    text = re.sub(r"[\s_]+", "-", text)
    text = re.sub(r"[^\w-]+", "", text)
    return re.sub(r"-{2,}", "-", text).strip("-")[:80]


def is_near(a: str, b: str) -> bool:
    """Whether two normal forms name nearly the same thing (not when they are equal)."""
    if a == b:
        return False
    if min(len(a), len(b)) < NEAR_MIN_CHARS:
        return False
    if _DIGITS.sub("", a) == _DIGITS.sub("", b):
        return False  # only digits differ: invoice-2025 and invoice-2026 are two things
    return difflib.SequenceMatcher(None, a, b).ratio() >= NEAR_RATIO


def extends(a: str, b: str) -> bool:
    """Whether one value's words begin the other's (`legal` and `legal-review`): not a
    near-duplicate, but worth mentioning when one of them is new."""
    wa, wb = a.split("-"), b.split("-")
    shorter, longer = (wa, wb) if len(wa) <= len(wb) else (wb, wa)
    return a != b and longer[: len(shorter)] == shorter


@dataclass
class Prop:
    """A definition with its options, as used for validation and display."""

    definition: PropertyDefinition
    options: list[PropertyOption] = field(default_factory=list)

    @property
    def key(self) -> str:
        return self.definition.key

    @property
    def type(self) -> str:
        return self.definition.type

    def option(self, value: str) -> PropertyOption | None:
        """The option `value` names: its slug, or (in any case) its slug or label."""
        for o in self.options:
            if o.slug == value:
                return o
        folded = value.strip().casefold()
        for o in self.options:
            if folded in (o.slug.casefold(), o.label.strip().casefold()):
                return o
        return None

    def near(self, value: str) -> list[PropertyOption]:
        n = normalise(value)
        return [
            o
            for o in self.options
            if n
            and (
                n in (o.slug, normalise(o.label))
                or is_near(n, o.slug)
                or is_near(n, normalise(o.label))
            )
        ]

    def closest(self, value: str, n: int = 5) -> list[str]:
        """Existing slugs that look like `value`, best first."""
        near = [o.slug for o in self.near(value)]
        by_spelling = difflib.get_close_matches(
            normalise(value), [o.slug for o in self.options], n=n, cutoff=0.4
        )
        return list(dict.fromkeys([*near, *by_spelling]))[:n]

    def label_of(self, slug: str) -> str:
        option = next((o for o in self.options if o.slug == slug), None)
        return option.label if option else slug


async def ensure_builtins(db: AsyncSession) -> None:
    """Create the built-in definitions that are missing (first run). Doesn't commit:
    it is part of whatever the caller does, and safe to repeat."""
    existing = {
        d.key: d.id
        for d in await db.scalars(select(PropertyDefinition).where(PropertyDefinition.builtin))
    }
    for order, b in enumerate(BUILTINS):
        definition_id = existing.get(b.key)
        if definition_id is None:
            definition_id = await db.scalar(
                insert(PropertyDefinition)
                .values(
                    id=uuid7(),
                    key=b.key,
                    label=b.label,
                    type=b.type,
                    applies_to=list(APPLIES_TO),
                    project_ids=None,
                    open_vocabulary=b.open_vocabulary,
                    builtin=True,
                    sort_order=order,
                )
                .on_conflict_do_nothing(index_elements=["key"])
                .returning(PropertyDefinition.id)
            )
            if definition_id is None:
                continue  # someone made it meanwhile (or a user definition has the key)
            for i, (slug, label) in enumerate(b.options):
                db.add(
                    PropertyOption(
                        definition_id=definition_id, slug=slug, label=label, sort_order=i
                    )
                )
        elif b.options:
            have_slugs = set(
                await db.scalars(
                    select(PropertyOption.slug).where(PropertyOption.definition_id == definition_id)
                )
            )
            for i, (slug, label) in enumerate(b.options):
                if slug not in have_slugs:
                    await db.execute(
                        insert(PropertyOption)
                        .values(
                            id=uuid7(),
                            definition_id=definition_id,
                            slug=slug,
                            label=label,
                            sort_order=i,
                        )
                        .on_conflict_do_nothing(index_elements=["definition_id", "slug"])
                    )
    await db.flush()


async def load(db: AsyncSession) -> dict[str, Prop]:
    """Every definition with its options, by key. Loaded once per transaction (a save
    validates and indexes with the same ones); values made meanwhile are added to it."""
    transaction = db.get_transaction()
    cached = db.info.get(_LOADED)
    if transaction is not None and cached is not None and cached[0] is transaction:
        return cached[1]  # type: ignore[no-any-return]
    await ensure_builtins(db)
    definitions = list(
        await db.scalars(
            select(PropertyDefinition).order_by(
                PropertyDefinition.sort_order, PropertyDefinition.key
            )
        )
    )
    props = {d.key: Prop(d) for d in definitions}
    by_id = {d.id: props[d.key] for d in definitions}
    for o in await db.scalars(
        select(PropertyOption).order_by(PropertyOption.sort_order, PropertyOption.label)
    ):
        if o.definition_id in by_id:
            by_id[o.definition_id].options.append(o)
    db.info[_LOADED] = (db.get_transaction(), props)
    return props


_LOADED = "properties.loaded"  # db.info key of load()'s result


def forget(db: AsyncSession) -> None:
    """Drop what load() keeps for this transaction (after a savepoint was rolled back)."""
    db.info.pop(_LOADED, None)


def in_scope(prop: Prop, object_type: str, project_id: uuid.UUID | None) -> bool:
    d = prop.definition
    if object_type not in d.applies_to:
        return False
    return d.project_ids is None or (project_id is not None and str(project_id) in d.project_ids)

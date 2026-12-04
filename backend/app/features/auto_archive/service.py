"""Daily background auto-archive sweep with rule-based and per-item exceptions.

Pure DB and YAML front matter logic (zero LLM calls). Leaves all files, links,
full-text vectors, and semantic embeddings intact so archived items remain searchable
and available to agents.
"""

import logging
import uuid
from datetime import UTC, datetime, timedelta

from pydantic import BaseModel
from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.events import bus
from app.features.conversations.models import Conversation
from app.features.documents import archive as doc_archive
from app.features.documents import meta as doc_meta
from app.features.documents import service as documents
from app.features.documents.models import Document, DocumentPin
from app.features.settings import service as settings_service
from app.features.settings.models import AppSetting
from app.features.settings.sections import AutoArchiveSettings
from app.features.tasks.models import Project, Task

log = logging.getLogger(__name__)

STATE_SECTION = "auto_archive_state"
SWEEP_EVERY = timedelta(hours=24)


class SweepResult(BaseModel):
    documents: int = 0
    chats: int = 0
    tasks: int = 0
    ran_at: datetime

    @property
    def total(self) -> int:
        return self.documents + self.chats + self.tasks


def _norm_folder(raw: str) -> str:
    cleaned = raw.strip().replace("\\", "/").strip("/")
    if cleaned == doc_meta.DOCS_DIR:
        return ""
    if cleaned.startswith(f"{doc_meta.DOCS_DIR}/"):
        cleaned = cleaned[len(doc_meta.DOCS_DIR) + 1 :]
    return cleaned.strip("/")


def _norm_path(raw: str) -> str:
    cleaned = raw.strip().replace("\\", "/").lstrip("/")
    if cleaned and not cleaned.startswith(f"{doc_meta.DOCS_DIR}/"):
        cleaned = f"{doc_meta.DOCS_DIR}/{cleaned}"
    return cleaned


def _folder_matches(folder: str, rule: str) -> bool:
    if not rule:
        return True
    return folder == rule or folder.startswith(f"{rule}/")


def _doc_exempt(
    doc: Document,
    *,
    pinned_ids: set[uuid.UUID],
    exempt_folders: set[str],
    exempt_paths: set[str],
    exempt_types: set[str],
) -> bool:
    if doc.id in pinned_ids:
        return True
    props = doc.properties or {}
    if props.get("keep_active") is True:
        return True
    if doc.path in exempt_paths:
        return True
    doc_type = props.get("type")
    if isinstance(doc_type, str) and doc_type.lower() in exempt_types:
        return True
    folder = doc_meta.folder_of(doc.path)
    return any(_folder_matches(folder, rule) for rule in exempt_folders)


async def run_sweep(
    db: AsyncSession,
    *,
    now: datetime | None = None,
    force: bool = False,
) -> SweepResult:
    """Archive inactive documents, chats, and completed tasks past their configured windows."""
    now = now or datetime.now(UTC)
    cfg = await settings_service.get_section(db, AutoArchiveSettings, "auto_archive")
    if not cfg.enabled and not force:
        return SweepResult(ran_at=now)

    # Reconcile on-disk documents so frontmatter/mtime are current before evaluating windows.
    await documents.reconcile(db)

    exempt_project_ids = set(cfg.exempt_project_ids)
    exempt_project_slugs: set[str] = set()
    if exempt_project_ids:
        exempt_project_slugs = set(
            await db.scalars(select(Project.slug).where(Project.id.in_(exempt_project_ids)))
        )

    exempt_folders = {
        _norm_folder(f) for f in cfg.exempt_folders if f.strip()
    } | exempt_project_slugs
    exempt_paths = {_norm_path(p) for p in cfg.exempt_paths if p.strip()}
    exempt_types = {t.strip().lower() for t in cfg.exempt_types if t.strip()}
    pinned_doc_ids = set(await db.scalars(select(DocumentPin.document_id)))

    # 1. Documents (active and done)
    archived_docs = 0
    if cfg.active_document_days > 0 or cfg.done_document_days > 0:
        active_cutoff = now - timedelta(days=cfg.active_document_days)
        done_cutoff = now - timedelta(days=cfg.done_document_days)
        docs = list(
            await db.scalars(
                select(Document).where(~Document.properties.contains({"status": "archived"}))
            )
        )
        for doc in docs:
            if _doc_exempt(
                doc,
                pinned_ids=pinned_doc_ids,
                exempt_folders=exempt_folders,
                exempt_paths=exempt_paths,
                exempt_types=exempt_types,
            ):
                continue
            status = (doc.properties or {}).get("status")
            if status == "done":
                if cfg.done_document_days > 0 and (doc.done_at or doc.updated_at) <= done_cutoff:
                    if await doc_archive.auto_archive_document(db, doc, now):
                        archived_docs += 1
            elif cfg.active_document_days > 0 and doc.updated_at <= active_cutoff:
                if await doc_archive.auto_archive_document(db, doc, now):
                    archived_docs += 1

    # 2. Chats (conversations)
    archived_chats = 0
    if cfg.chat_days > 0:
        chat_cutoff = now - timedelta(days=cfg.chat_days)
        stmt = select(Conversation).where(
            Conversation.archived.is_(False),
            Conversation.pinned.is_(False),
            Conversation.keep_active.is_(False),
            Conversation.temporary.is_(False),
            Conversation.automation_id.is_(None),
            Conversation.last_message_at <= chat_cutoff,
        )
        if exempt_project_ids:
            stmt = stmt.where(
                or_(
                    Conversation.project_id.is_(None),
                    ~Conversation.project_id.in_(exempt_project_ids),
                )
            )
        for conv in await db.scalars(stmt):
            conv.archived = True
            conv.auto_archived_at = now
            archived_chats += 1

    # 3. Completed tasks
    archived_tasks = 0
    if cfg.done_task_days > 0:
        task_cutoff = now - timedelta(days=cfg.done_task_days)
        done_ts = func.coalesce(Task.completed_at, Task.updated_at)
        stmt_t = select(Task).where(
            Task.archived.is_(False),
            Task.keep_active.is_(False),
            Task.status == "done",
            done_ts <= task_cutoff,
        )
        if exempt_project_ids:
            stmt_t = stmt_t.where(
                or_(Task.project_id.is_(None), ~Task.project_id.in_(exempt_project_ids))
            )
        for task in await db.scalars(stmt_t):
            task.archived = True
            task.auto_archived_at = now
            archived_tasks += 1

    await db.commit()
    if archived_docs:
        await bus.publish_global("document.changed", {"by": "auto_archive"})
    if archived_chats:
        await bus.publish_global("conversations.changed", {"by": "auto_archive"})
    if archived_tasks:
        await bus.publish_global("tasks.changed", {"by": "auto_archive"})

    if archived_docs or archived_chats or archived_tasks:
        log.info(
            "auto-archive sweep finished",
            extra={
                "ctx": {
                    "documents": archived_docs,
                    "chats": archived_chats,
                    "tasks": archived_tasks,
                }
            },
        )
    return SweepResult(
        documents=archived_docs,
        chats=archived_chats,
        tasks=archived_tasks,
        ran_at=now,
    )


async def _claim_due(db: AsyncSession, now: datetime) -> bool:
    """Claim the daily sweep slot across multiple workers via FOR UPDATE SKIP LOCKED."""
    await db.execute(
        insert(AppSetting)
        .values(section=STATE_SECTION, value={})
        .on_conflict_do_nothing(index_elements=["section"])
    )
    row = await db.scalar(
        select(AppSetting)
        .where(AppSetting.section == STATE_SECTION)
        .with_for_update(skip_locked=True)
    )
    if row is None:
        return False
    last_raw = (row.value or {}).get("last_run_at")
    if isinstance(last_raw, str):
        try:
            last = datetime.fromisoformat(last_raw)
            if now - last < SWEEP_EVERY:
                return False
        except ValueError:
            pass
    row.value = {**(row.value or {}), "last_run_at": now.isoformat()}
    await db.commit()
    return True


async def sweep_if_due(now: datetime | None = None) -> SweepResult | None:
    """Periodic worker task: run auto-archive at most once every 24 hours."""
    now = now or datetime.now(UTC)
    async with get_sessionmaker()() as db:
        cfg = await settings_service.get_section(db, AutoArchiveSettings, "auto_archive")
        if not cfg.enabled:
            return None
        if not await _claim_due(db, now):
            return None
        return await run_sweep(db, now=now)

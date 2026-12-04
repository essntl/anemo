"""Conversations and messages. Sending a turn creates a run and a job; the worker answers."""

import asyncio
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, or_, select
from sqlalchemy import text as sql
from sqlalchemy.ext.asyncio import AsyncSession

from app import browser_client
from app.core.db import get_sessionmaker
from app.core.errors import AppError
from app.events import bus
from app.features.attachments import service as attachments
from app.features.conversations import recall
from app.features.conversations import search as chat_search

# Others import these from here (`X as X` marks a re-export).
from app.features.conversations.messages import RunInfo as RunInfo
from app.features.conversations.messages import get_conversation as get_conversation
from app.features.conversations.messages import list_messages as list_messages
from app.features.conversations.messages import message_out as message_out
from app.features.conversations.messages import message_timings as message_timings
from app.features.conversations.messages import page_block as page_block
from app.features.conversations.messages import page_content as page_content
from app.features.conversations.models import ChatMessage, Conversation
from app.features.conversations.schemas import (
    ConversationOut,
)
from app.features.conversations.turns import branch as branch
from app.features.conversations.turns import compact as compact
from app.features.conversations.turns import context as context
from app.features.conversations.turns import edit_last as edit_last
from app.features.conversations.turns import regenerate as regenerate
from app.features.conversations.turns import select_version as select_version
from app.features.conversations.turns import send_event_turn as send_event_turn
from app.features.conversations.turns import send_turn as send_turn
from app.features.documents import service as documents
from app.features.documents.models import Document
from app.features.projects import service as projects
from app.features.runs.models import ACTIVE_STATUSES, Run
from app.features.tasks.schemas import clean_tags
from app.runtime import outputs


async def active_runs(db: AsyncSession, ids: list[uuid.UUID]) -> dict[uuid.UUID, uuid.UUID]:
    if not ids:
        return {}
    rows = await db.execute(
        select(Run.conversation_id, Run.id).where(
            Run.conversation_id.in_(ids),
            Run.status.in_(ACTIVE_STATUSES),
            Run.parent_run_id.is_(None),  # not a sub-agent
        )
    )
    return {cid: rid for cid, rid in rows.all() if cid is not None}


# A temporary chat is deleted this long after its last message (an answer that is
# still being written counts as activity: it waits for that).
TEMPORARY_FOR = timedelta(minutes=5)


def conversation_out(
    c: Conversation, active: dict[uuid.UUID, uuid.UUID], snippet: str | None = None
) -> ConversationOut:
    return ConversationOut(
        id=c.id,
        title=c.title,
        pinned=c.pinned,
        archived=c.archived,
        auto_archived_at=c.auto_archived_at,
        keep_active=c.keep_active,
        project_id=c.project_id,
        tags=c.tags,
        branched_from_id=c.branched_from_id,
        model_id=c.model_id,
        last_message_at=c.last_message_at,
        created_at=c.created_at,
        active_run_id=active.get(c.id),
        default_mode=c.default_mode,
        profile_id=c.profile_id,
        automation_id=c.automation_id,
        temporary=c.temporary,
        expires_at=c.last_message_at + TEMPORARY_FOR if c.temporary else None,
        snippet=snippet,
    )


SORTS = {
    # Favorites first only in the default order (the sidebar); the others are plain.
    "recent": (Conversation.pinned.desc(), Conversation.last_message_at.desc()),
    "created": (Conversation.created_at.desc(),),
    "oldest": (Conversation.created_at,),
    "title": (func.lower(Conversation.title), Conversation.last_message_at.desc()),
}


async def list_conversations(
    db: AsyncSession,
    *,
    q: str | None,
    archived: bool,
    limit: int,
    offset: int = 0,
    project_id: uuid.UUID | None = None,
    no_project: bool = False,
    tag: str | None = None,
    favorite: bool | None = None,
    sort: str = "recent",
    active_after: datetime | None = None,
    active_before: datetime | None = None,
) -> list[ConversationOut]:
    snippets: dict[uuid.UUID, str] = {}
    stmt = select(Conversation).where(
        Conversation.archived == archived, Conversation.automation_id.is_(None)
    )
    if project_id is not None:
        stmt = stmt.where(Conversation.project_id == project_id)
    elif no_project:
        stmt = stmt.where(Conversation.project_id.is_(None))
    if tag:
        stmt = stmt.where(Conversation.tags.contains([tag.strip().lower()]))
    if favorite is not None:
        stmt = stmt.where(Conversation.pinned == favorite)
    # By when the chat last had a message (the client works out the day boundaries).
    if active_after is not None:
        stmt = stmt.where(Conversation.last_message_at >= active_after)
    if active_before is not None:
        stmt = stmt.where(Conversation.last_message_at < active_before)
    if q:
        matches = await chat_search.matching_messages(db, q, max_words=18, min_words=6)
        snippets = chat_search.first_snippets(matches)
        stmt = stmt.where(
            or_(Conversation.id.in_(list(snippets)), Conversation.title.ilike(f"%{q}%"))
        )
    stmt = stmt.order_by(*SORTS.get(sort, SORTS["recent"])).limit(limit).offset(offset)
    convs = list(await db.scalars(stmt))
    active = await active_runs(db, [c.id for c in convs])
    return [conversation_out(c, active, snippets.get(c.id)) for c in convs]


async def create_conversation(
    db: AsyncSession,
    title: str | None,
    model_id: uuid.UUID | None,
    project_id: uuid.UUID | None,
    temporary: bool = False,
) -> Conversation:
    conv = Conversation(
        title=title or "New chat", title_is_auto=not title, model_id=model_id, temporary=temporary
    )
    if project_id is not None:
        project = await projects.get(db, project_id)
        conv.project_id = project.id
        # The project's defaults, unless the chat was started with a model of its own.
        if model_id is None:
            conv.model_id = project.default_model_id
        conv.profile_id = project.default_profile_id
    db.add(conv)
    await db.flush()
    return conv


async def list_tags(db: AsyncSession) -> list[tuple[str, int]]:
    """Every tag used on a chat, most used first."""
    rows = await db.execute(
        sql(
            "SELECT tag, count(*) AS n "
            "FROM conversations, jsonb_array_elements_text(tags) AS tag "
            "WHERE automation_id IS NULL GROUP BY tag ORDER BY n DESC, tag"
        )
    )
    return [(name, n) for name, n in rows.all()]


async def bulk(
    db: AsyncSession,
    ids: list[uuid.UUID],
    action: str,
    project_id: uuid.UUID | None,
    tag: str | None,
) -> int:
    """Apply one change to several chats. Returns how many were found. The caller commits."""
    convs = list(
        await db.scalars(
            select(Conversation).where(
                Conversation.id.in_(ids), Conversation.automation_id.is_(None)
            )
        )
    )
    if action == "delete":
        await delete_conversations(db, [c.id for c in convs])
        return len(convs)
    if action == "set_project" and project_id is not None:
        await projects.get(db, project_id)  # 404 for an unknown project
    cleaned = "".join(clean_tags([tag or ""]))  # "" when there is no usable tag
    if action in ("add_tag", "remove_tag") and not cleaned:
        raise AppError("Name the tag to add or remove.", code="tag_missing")
    for conv in convs:
        if action == "archive":
            conv.archived = True
        elif action == "unarchive":
            conv.archived = False
            conv.auto_archived_at = None
        elif action == "favorite":
            conv.pinned = True
        elif action == "unfavorite":
            conv.pinned = False
        elif action == "set_project":
            conv.project_id = project_id
        elif action == "add_tag" and cleaned not in conv.tags:
            conv.tags = clean_tags([*conv.tags, cleaned])
        elif action == "remove_tag":
            conv.tags = [t for t in conv.tags if t != cleaned]
    return len(convs)


async def delete_conversations(db: AsyncSession, ids: list[uuid.UUID]) -> None:
    """Delete conversations with their files and saved tool outputs. The caller commits."""
    run_ids: list[uuid.UUID] = []
    for conversation_id in ids:
        conv = await db.get(Conversation, conversation_id)
        if conv is None:
            continue
        await attachments.delete_files_for_conversation(db, conv.id)
        run_ids += list(await db.scalars(select(Run.id).where(Run.conversation_id == conv.id)))
        await db.delete(conv)
        await browser_client.close(conv.id)  # its browser session, if it has one
    await recall.forget(db, ids)  # its messages in the index (chat recall)
    await db.flush()
    outputs.delete_for_runs(run_ids)


async def delete_expired_temporary(now: datetime | None = None) -> int:
    """Periodic: delete temporary chats whose last message is older than TEMPORARY_FOR,
    except while an answer is still being written in them."""
    now = now or datetime.now(UTC)
    async with get_sessionmaker()() as db:
        due = list(
            await db.scalars(
                select(Conversation.id).where(
                    Conversation.temporary.is_(True),
                    Conversation.last_message_at < now - TEMPORARY_FOR,
                )
            )
        )
        busy = await active_runs(db, due)
        ids = [i for i in due if i not in busy]
        if not ids:
            return 0
        await delete_conversations(db, ids)
        await db.commit()
    await bus.publish_global("conversations.changed", {"deleted": [str(i) for i in ids]})
    return len(ids)


async def export_markdown(db: AsyncSession, conv: Conversation) -> str:
    """The chat as a Markdown document: what was said, without the tool activity."""
    rows = await db.scalars(
        select(ChatMessage).where(ChatMessage.conversation_id == conv.id).order_by(ChatMessage.seq)
    )
    parts = [f"# {conv.title}", f"_Chat from {conv.created_at:%Y-%m-%d}, exported from Anemo._"]
    for m in rows:
        if m.role == "assistant" and m.status not in ("complete", "cancelled"):
            continue
        who = "You" if m.role == "user" else "Assistant"
        if m.role == "assistant" and m.model_label:
            who += f" ({m.model_label})"
        lines = [f"## {who}"]
        if m.skill:
            lines.append(f"_Skill: /{m.skill.get('slug', '')} ({m.skill.get('name', '')})_")
        for block in m.content:
            if not isinstance(block, dict):
                continue
            if block.get("type") == "attachment":
                lines.append(f"_Attached: {block.get('filename', 'file')}_")
            elif block.get("type") == "conversation":
                lines.append(f"_Referenced chat: {block.get('title', '')}_")
        if m.text_plain.strip():
            lines.append(m.text_plain.strip())
        if len(lines) > 1:
            parts.append("\n\n".join(lines))
    return "\n\n".join(parts) + "\n"


async def save_as_document(db: AsyncSession, conv: Conversation) -> Document:
    """Write the chat into the workspace as a document: in its project's documents
    folder when it has a project, otherwise at the top of Documents."""
    project = await projects.for_conversation(db, conv.id)
    folder = project.slug if project else ""
    path = await asyncio.to_thread(documents.unique_path, folder, conv.title)
    return await documents.create(db, path, await export_markdown(db, conv), author="user")

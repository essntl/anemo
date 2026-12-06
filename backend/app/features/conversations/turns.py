"""Turns in a chat (features/conversations/service.py): sending one, compacting,
regenerating, choosing a version, editing the last message, branching, and turns sent
by an event."""

import uuid
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError, Conflict, NotFound
from app.features.attachments import service as attachments
from app.features.attachments.models import Attachment
from app.features.conversations import compaction
from app.features.conversations.messages import (
    all_versions,
    get_conversation,
    message_out,
    message_timings,
    page_block,
    run_info,
    version_run_id,
)
from app.features.conversations.models import ChatMessage, Conversation
from app.features.conversations.schemas import (
    ContextOut,
    MessageOut,
    PageIn,
)
from app.features.profiles.models import AgentProfile
from app.features.research.models import ResearchSession
from app.features.runs.models import ACTIVE_STATUSES, Run
from app.features.skills import service as skills
from app.jobs import queue
from app.providers.base import ReasoningEffort


async def _next_seq(db: AsyncSession, conversation_id: uuid.UUID) -> int:
    current = await db.scalar(
        select(func.coalesce(func.max(ChatMessage.seq), 0)).where(
            ChatMessage.conversation_id == conversation_id
        )
    )
    return int(current or 0) + 1


async def _lock_idle_conversation(db: AsyncSession, conversation_id: uuid.UUID) -> Conversation:
    """Row lock serializes concurrent turns; only one run per conversation at a time."""
    conv = await db.scalar(
        select(Conversation).where(Conversation.id == conversation_id).with_for_update()
    )
    if conv is None:
        raise NotFound("Conversation not found")
    busy = await db.scalar(
        select(Run.id)
        .where(Run.conversation_id == conversation_id, Run.status.in_(ACTIVE_STATUSES))
        .limit(1)
    )
    if busy:
        raise Conflict(
            "The assistant is still answering. Wait or stop it first.", code="run_in_progress"
        )
    return conv


async def _start_run(
    db: AsyncSession,
    conv: Conversation,
    assistant: ChatMessage,
    request: str,
    model_id: uuid.UUID | None,
    user_message_id: uuid.UUID | None,
    mode: str = "chat",
    reasoning_effort: ReasoningEffort | None = None,
    options: dict[str, Any] | None = None,
) -> Run:
    """Queue the run that answers `assistant`. A reasoning effort given here is kept in
    the run's options; without one the worker uses the default in Settings > Models.
    `options` are merged into the run's options (a voice request's source and device)."""
    run = Run(
        kind=mode,
        status="queued",
        conversation_id=conv.id,
        profile_id=conv.profile_id if mode == "agent" else None,
        user_message_id=user_message_id,
        assistant_message_id=assistant.id,
        requested_model_id=model_id,
        request=request[:2000],
        options={
            **({"reasoning_effort": reasoning_effort} if reasoning_effort else {}),
            **(options or {}),
        },
    )
    db.add(run)
    await db.flush()
    assistant.run_id = run.id
    await queue.enqueue(
        db, "run.execute", {"run_id": str(run.id)}, lane="interactive", max_attempts=3
    )
    return run


async def _reference_blocks(
    db: AsyncSession, own_id: uuid.UUID, ids: list[uuid.UUID]
) -> list[dict[str, object]]:
    """Content blocks for the chats a message refers to (see runtime/references.py)."""
    blocks: list[dict[str, object]] = []
    for ref_id in dict.fromkeys(ids):
        other = await db.get(Conversation, ref_id)
        if other is None or other.automation_id is not None:
            raise NotFound("The referenced chat was not found")
        if other.id == own_id:
            raise AppError("A chat cannot reference itself.", code="self_reference")
        blocks.append(
            {"type": "conversation", "conversation_id": str(other.id), "title": other.title}
        )
    return blocks


async def send_turn(
    db: AsyncSession,
    conversation_id: uuid.UUID,
    text: str,
    model_id: uuid.UUID | None,
    attachment_ids: list[uuid.UUID] | None = None,
    mode: str = "chat",
    profile_id: uuid.UUID | None = None,
    reference_ids: list[uuid.UUID] | None = None,
    skill_id: uuid.UUID | None = None,
    page: PageIn | None = None,
    reasoning_effort: ReasoningEffort | None = None,
    options: dict[str, Any] | None = None,
) -> tuple[Run, ChatMessage, ChatMessage, list[Attachment]]:
    conv = await _lock_idle_conversation(db, conversation_id)
    if conv.archived:
        conv.archived = False
        conv.auto_archived_at = None
    references = await _reference_blocks(db, conv.id, reference_ids or [])
    skill = await skills.get_invocable(db, skill_id) if skill_id else None
    if model_id is not None:
        conv.model_id = model_id  # remember the last explicit choice for this conversation
    if mode == "agent":
        if profile_id is not None and await db.get(AgentProfile, profile_id) is None:
            raise NotFound("Agent profile not found")
        conv.profile_id = profile_id
    seq = await _next_seq(db, conv.id)
    auto = await _auto_compaction(db, conv, seq, mode)
    if auto is not None:
        # The turn's run summarizes the chat first, then answers from the summary.
        options = {**(options or {}), "compact_first": str(auto.id)}
        seq += 1
    user = ChatMessage(
        conversation_id=conv.id,
        seq=seq,
        role="user",
        # Just files, no text: no empty text block (providers refuse those).
        content=[{"type": "text", "text": text}] if text.strip() else [],
        text_plain=text,
        skill=skill.invocation() if skill else None,
    )
    assistant = ChatMessage(
        conversation_id=conv.id,
        seq=seq + 1,
        role="assistant",
        content=[],
        text_plain="",
        status="streaming",
    )
    db.add_all([user, assistant])
    await db.flush()
    files: list[Attachment] = []
    if attachment_ids:
        files = await attachments.claim_for_message(db, attachment_ids, conv.id, user.id)
        # Files come before the text, as if dropped in and then described.
        user.content = [attachments.ref_block(a) for a in files] + list(user.content)
    if references:
        user.content = references + list(user.content)
    if page is not None:
        # Before the text, like a file: the page, then what to do with it. Its content is
        # never part of text_plain, so memory extraction and search don't see it.
        user.content = [page_block(page), *user.content]
    # The chat of a research session: every message carries the session's sources.
    research_id = await db.scalar(
        select(ResearchSession.id).where(ResearchSession.conversation_id == conv.id)
    )
    if research_id is not None:
        user.content = [{"type": "research", "session_id": str(research_id)}, *user.content]
    conv.default_mode = mode
    request = text if text.strip() or page is None else f"About the page: {page.title or page.url}"
    run = await _start_run(
        db, conv, assistant, request, conv.model_id, user.id, mode, reasoning_effort, options
    )
    conv.last_message_at = func.now()
    await db.commit()
    await db.refresh(user)
    await db.refresh(assistant)
    return run, user, assistant, files


async def _auto_compaction(
    db: AsyncSession, conv: Conversation, seq: int, mode: str
) -> ChatMessage | None:
    """A compaction row at `seq` when the chat has reached the auto-compact threshold
    (docs/specs/24-chat-compaction.md §3), else None. Part of send_turn (no commit)."""
    chat_settings = await compaction.settings(db)
    if not chat_settings.auto_compact:
        return None
    model = await compaction.effective_model(db, conv, mode)
    if compaction.model_compacts_itself(model):
        return None
    threshold = compaction.effective_compact_at(model, chat_settings)
    if await compaction.context_tokens(db, conv.id) < threshold:
        return None
    row = compaction.new_row(conv.id, seq, None, auto=True)
    db.add(row)
    await db.flush()
    return row


async def compact(
    db: AsyncSession, conversation_id: uuid.UUID, focus: str | None
) -> tuple[Run, ChatMessage]:
    """`/compact`: queue a run that summarizes the chat so far into a compaction row."""
    conv = await _lock_idle_conversation(db, conversation_id)
    mode = conv.default_mode or "chat"
    if await compaction.compacts_itself(db, conv, mode):
        raise Conflict("This provider compacts this chat by itself.", code="compacts_itself")
    has_messages = await db.scalar(
        select(ChatMessage.id)
        .where(ChatMessage.conversation_id == conv.id, ChatMessage.role != compaction.ROLE)
        .limit(1)
    )
    if has_messages is None:
        raise Conflict("There is nothing to compact yet.", code="nothing_to_compact")
    row = compaction.new_row(
        conv.id, await _next_seq(db, conv.id), (focus or "").strip() or None, auto=False
    )
    db.add(row)
    await db.flush()
    run = await _start_run(
        db, conv, row, "(compact)", conv.model_id, None, mode, options={"compact": True}
    )
    await db.commit()
    await db.refresh(row)
    return run, row


async def context(db: AsyncSession, conversation_id: uuid.UUID) -> ContextOut:
    conv = await get_conversation(db, conversation_id)
    chat_settings = await compaction.settings(db)
    model = await compaction.effective_model(db, conv, conv.default_mode or "chat")
    return ContextOut(
        tokens=await compaction.context_tokens(db, conv.id),
        compact_at=compaction.effective_compact_at(model, chat_settings),
        auto_compact=chat_settings.auto_compact,
        compacts_itself=compaction.model_compacts_itself(model),
    )


async def regenerate(
    db: AsyncSession,
    conversation_id: uuid.UUID,
    model_id: uuid.UUID | None,
    reasoning_effort: ReasoningEffort | None = None,
) -> tuple[Run, ChatMessage]:
    """Re-answer the last user message, replacing the last assistant message."""
    conv = await _lock_idle_conversation(db, conversation_id)
    if model_id is not None:
        conv.model_id = model_id
    last = await db.scalar(
        select(ChatMessage)
        .where(ChatMessage.conversation_id == conv.id)
        .order_by(ChatMessage.seq.desc())
        .limit(1)
    )
    if last is None or last.role != "assistant":
        raise Conflict("Nothing to regenerate", code="nothing_to_regenerate")
    if last.status in ("complete", "cancelled") or last.text_plain:
        # Kept as a version of its own: the new answer comes after all of them.
        # (A failed attempt with nothing in it is simply tried again.)
        everything = all_versions(last)
        last.versions, last.version = everything, len(everything)
    last.content, last.text_plain, last.status, last.error = [], "", "streaming", None
    run = await _start_run(
        db, conv, last, "(regenerate)", conv.model_id, None, conv.default_mode, reasoning_effort
    )
    await db.commit()
    await db.refresh(last)
    return run, last


async def select_version(
    db: AsyncSession, conversation_id: uuid.UUID, message_id: uuid.UUID, version: int
) -> MessageOut:
    """Show an earlier (or later) answer to the last message; the chat goes on from it."""
    conv = await _lock_idle_conversation(db, conversation_id)
    last = await db.scalar(
        select(ChatMessage)
        .where(ChatMessage.conversation_id == conv.id)
        .order_by(ChatMessage.seq.desc())
        .limit(1)
    )
    if last is None or last.id != message_id:
        raise Conflict(
            "Only the last answer can be switched to another version", code="not_last_answer"
        )
    everything = all_versions(last)
    if version >= len(everything):
        raise NotFound("This answer has no such version")
    chosen = everything.pop(version)
    last.content = list(chosen.get("content") or [])
    last.text_plain = chosen.get("text_plain", "")
    last.status = chosen.get("status", "complete")
    last.error = chosen.get("error")
    last.run_id = version_run_id(chosen)
    last.model_id = uuid.UUID(chosen["model_id"]) if chosen.get("model_id") else None
    last.model_label = chosen.get("model_label")
    last.versions, last.version = everything, version
    await db.commit()
    await db.refresh(last)
    return message_out(
        last, runs=await run_info(db, [last]), timings=await message_timings(db, [last])
    )


async def _last_exchange(
    db: AsyncSession, conversation_id: uuid.UUID
) -> tuple[ChatMessage, ChatMessage] | None:
    """The last user message and the answer to it, when the chat ends with those."""
    last_two = list(
        await db.scalars(
            select(ChatMessage)
            .where(ChatMessage.conversation_id == conversation_id)
            .order_by(ChatMessage.seq.desc())
            .limit(2)
        )
    )
    if len(last_two) == 2 and last_two[0].role == "assistant" and last_two[1].role == "user":
        return last_two[1], last_two[0]
    return None


async def edit_last(
    db: AsyncSession,
    conversation_id: uuid.UUID,
    text: str,
    model_id: uuid.UUID | None,
    reasoning_effort: ReasoningEffort | None = None,
) -> tuple[Run, ChatMessage, ChatMessage, list[Attachment]]:
    """Change the text of the last user message and answer it again. Its attachments
    and referenced chats stay."""
    conv = await _lock_idle_conversation(db, conversation_id)
    if model_id is not None:
        conv.model_id = model_id
    exchange = await _last_exchange(db, conv.id)
    if exchange is None:
        raise Conflict("There is no message to edit", code="nothing_to_edit")
    user, assistant = exchange
    kept = [b for b in user.content if isinstance(b, dict) and b.get("type") != "text"]
    user.content = [*kept, {"type": "text", "text": text}]
    user.text_plain = text
    user.turn_context = None  # rendered again (current time, memories) for the new text
    user.turn_memories = None
    assistant.content, assistant.text_plain = [], ""
    assistant.status, assistant.error = "streaming", None
    # The earlier answers were to the text as it was before, and so were their files.
    assistant.versions, assistant.version = [], 0
    await attachments.delete_for_message(db, assistant.id)
    run = await _start_run(
        db, conv, assistant, text, conv.model_id, user.id, conv.default_mode, reasoning_effort
    )
    conv.last_message_at = func.now()
    files = list(await db.scalars(select(Attachment).where(Attachment.message_id == user.id)))
    await db.commit()
    await db.refresh(user)
    await db.refresh(assistant)
    return run, user, assistant, files


async def branch(db: AsyncSession, conversation_id: uuid.UUID, upto_seq: int) -> Conversation:
    """A new chat that starts as a copy of this one up to (and including) a message.
    The original is not changed. Attachments are copied, because each chat owns its files."""
    source = await get_conversation(db, conversation_id)
    rows = list(
        await db.scalars(
            select(ChatMessage)
            .where(ChatMessage.conversation_id == source.id, ChatMessage.seq <= upto_seq)
            .order_by(ChatMessage.seq)
        )
    )
    # Unfinished or failed answers are not part of what the new chat continues from.
    rows = [m for m in rows if m.role == "user" or m.status in ("complete", "cancelled")]
    if not rows:
        raise Conflict("There is nothing to branch from", code="nothing_to_branch")
    copy = Conversation(
        title=f"{source.title[:190]} (branch)",
        title_is_auto=False,
        default_mode=source.default_mode,
        model_id=source.model_id,
        profile_id=source.profile_id,
        project_id=source.project_id,
        tags=list(source.tags),
        branched_from_id=source.id,
        # Its system prompt has the same memories as the chat it comes from.
        memory_snapshot=source.memory_snapshot,
    )
    db.add(copy)
    await db.flush()
    for seq, m in enumerate(rows, start=1):
        message = ChatMessage(
            conversation_id=copy.id,
            seq=seq,
            role=m.role,
            content=[],
            text_plain=m.text_plain,
            status="complete" if m.role == "user" else m.status,
            model_id=m.model_id,
            model_label=m.model_label,
            turn_context=m.turn_context,  # same bytes: the copy starts with the same prefix
            turn_memories=m.turn_memories,
            skill=m.skill,
            created_at=m.created_at,
        )
        db.add(message)
        await db.flush()
        content: list[dict[str, object]] = []
        for block in m.content:
            if isinstance(block, dict) and block.get("type") == "attachment":
                original = await db.get(Attachment, uuid.UUID(str(block["attachment_id"])))
                if original is None:
                    continue
                block = attachments.ref_block(
                    await attachments.duplicate(db, original, copy.id, message.id)
                )
            content.append(block)
        message.content = content
        if m.role == "assistant":
            # Files the agent attached to the answer as it is shown now.
            for original in await db.scalars(
                select(Attachment)
                .where(
                    Attachment.message_id == m.id,
                    Attachment.run_id.is_not(None),
                    Attachment.run_id == m.run_id,
                )
                .order_by(Attachment.created_at)
            ):
                await attachments.duplicate(db, original, copy.id, message.id)
    await db.commit()
    await db.refresh(copy)
    return copy


async def send_event_turn(
    db: AsyncSession,
    conversation_id: uuid.UUID,
    block: dict[str, Any],
    request: str,
    options: dict[str, Any],
) -> Run:
    """A turn that an event adds to the chat (a "wake me" trigger, features/triggers): a
    user-role message whose only content is the event `block` (never the user's words;
    the app shows it as an event card), answered by an agent run with `options`.
    Raises Conflict while the chat is answering. The caller commits."""
    conv = await _lock_idle_conversation(db, conversation_id)
    seq = await _next_seq(db, conv.id)
    user = ChatMessage(
        conversation_id=conv.id, seq=seq, role="user", content=[block], text_plain=""
    )
    assistant = ChatMessage(
        conversation_id=conv.id,
        seq=seq + 1,
        role="assistant",
        content=[],
        text_plain="",
        status="streaming",
    )
    db.add_all([user, assistant])
    await db.flush()
    run = await _start_run(
        db, conv, assistant, request, conv.model_id, user.id, "agent", options=options
    )
    conv.last_message_at = func.now()
    return run

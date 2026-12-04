import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    Computed,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, TSVECTOR, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, IdMixin, TimestampMixin


class Conversation(Base, IdMixin, TimestampMixin):
    __tablename__ = "conversations"
    __table_args__ = (
        Index("ix_conversations_list", "archived", "pinned", "last_message_at"),
        Index("ix_conversations_project", "project_id"),
    )

    title: Mapped[str] = mapped_column(String(200), default="New chat")
    title_is_auto: Mapped[bool] = mapped_column(Boolean, default=True)
    default_mode: Mapped[str] = mapped_column(String(10), default="chat")
    model_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("models.id", ondelete="SET NULL")
    )
    # The agent profile last used in this conversation (agent mode).
    profile_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("agent_profiles.id", ondelete="SET NULL")
    )
    # Set for the conversation of an automation run. These are not listed with the
    # chats; they are reached from the automation's history.
    automation_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("automations.id", ondelete="CASCADE"), index=True
    )
    # Messages up to this seq were already read by memory extraction.
    memory_extracted_seq: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    # "Favorites" in the UI.
    pinned: Mapped[bool] = mapped_column(Boolean, default=False)
    # A temporary chat is deleted a few minutes after its last message (see
    # service.TEMPORARY_FOR) unless it is kept; nothing is learned from it meanwhile.
    temporary: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    archived: Mapped[bool] = mapped_column(Boolean, default=False)
    auto_archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Opt-out of auto-archive (pinned chats are also always exempt).
    keep_active: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # Organisation: at most one project (its "folder"), and any number of tags.
    project_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="SET NULL")
    )
    tags: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    # A summary for when this chat is referenced from another one and is too long to
    # include in full; valid while summary_seq is the seq of its last message.
    summary: Mapped[str | None] = mapped_column(Text)
    summary_seq: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    # Set when the chat was started with "Branch from here" in another chat.
    branched_from_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("conversations.id", ondelete="SET NULL")
    )
    last_message_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    # Chat recall (features/conversations/recall.py): the last_message_at and the
    # embedding model of the last time this chat's messages were indexed by meaning.
    recall_indexed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    recall_index_model: Mapped[str | None] = mapped_column(String(64))
    # The always-included memories (pinned, instructions) as they were when the chat's
    # first turn started: {"memories": [{id, content}], "section": text}. They go into
    # the system prompt of every run of the chat, so it stays the same bytes (a prompt
    # cache prefix). None: not taken yet (runtime/memory_context.py).
    memory_snapshot: Mapped[dict[str, Any] | None] = mapped_column(JSONB)


class ChatMessage(Base, IdMixin):
    """One message. `content` holds provider-neutral blocks (see providers.base)."""

    __tablename__ = "messages"
    __table_args__ = (
        UniqueConstraint("conversation_id", "seq"),
        Index("ix_messages_tsv", "tsv", postgresql_using="gin"),
    )

    conversation_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("conversations.id", ondelete="CASCADE")
    )
    seq: Mapped[int] = mapped_column(Integer)
    # user | assistant | compaction (a summary that stands in for the earlier chat)
    role: Mapped[str] = mapped_column(String(20))
    content: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, default=list)
    text_plain: Mapped[str] = mapped_column(Text, default="")
    # complete | streaming | error | cancelled (assistant messages only change state)
    status: Mapped[str] = mapped_column(String(20), default="complete")
    error: Mapped[str | None] = mapped_column(Text)
    run_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    model_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("models.id", ondelete="SET NULL")
    )
    model_label: Mapped[str | None] = mapped_column(String(300))
    # User messages: the per-turn context the model got with this message (date and
    # time, memories). Not shown in the UI; replayed byte for byte in later requests
    # so the conversation prefix stays cacheable (runtime/turn_context.py).
    turn_context: Mapped[str | None] = mapped_column(Text)
    # The memories that turn context gave ([{id, content}]): later turns of the chat
    # leave them out (each memory reaches the model once per conversation).
    turn_memories: Mapped[list[dict[str, str]] | None] = mapped_column(JSONB)
    # User messages started with a skill (/study ...): the skill as it was then
    # (Skill.invocation()). Its instructions go into the turn context.
    skill: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    # Compaction rows: {kept_from_seq, tokens_before, tokens_after, focus, auto}
    # (features/conversations/compaction.py, docs/specs/24-chat-compaction.md).
    compaction: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    # Assistant messages: earlier answers to the same message (Regenerate keeps them).
    # The stored fields of each one (content, text_plain, status, error, run_id,
    # model_id, model_label, created_at); the one shown is the columns themselves,
    # at position `version` among all of them.
    versions: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, default=list, server_default="[]")
    version: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    tsv: Mapped[str] = mapped_column(
        TSVECTOR, Computed("to_tsvector('english', coalesce(text_plain, ''))", persisted=True)
    )

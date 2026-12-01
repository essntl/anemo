"""A chat's messages as the app shows them (features/conversations/service.py): versions,
questions, attachments, run timings, and the pages a message refers to."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import NotFound
from app.features.attachments.models import Attachment
from app.features.conversations import compaction
from app.features.conversations.models import ChatMessage, Conversation
from app.features.conversations.schemas import (
    AttachmentSummary,
    CompactionSummary,
    EventSummary,
    MessageOut,
    MessageVersion,
    PageContentOut,
    PageIn,
    PageSummary,
    QuestionMark,
    ReferenceSummary,
    SkillSummary,
)
from app.features.runs import service as runs_service
from app.features.runs.models import Run
from app.features.runs.schemas import RunTiming

# What a message shows of its run: the run's kind ("chat" or "agent") and the
# questions the agent asked on the way (see runtime/agent.py, _note_question).
RunInfo = tuple[str, list[dict[str, Any]]]


def _reasoning(content: list[dict[str, Any]]) -> str | None:
    text = "".join(
        b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "reasoning"
    )
    return text or None


def _questions(info: RunInfo | None) -> list[QuestionMark]:
    if info is None:
        return []
    return [
        QuestionMark(
            at=int(q.get("at", 0)), question=str(q.get("question", "")), answer=q.get("answer")
        )
        for q in info[1]
        if isinstance(q, dict)
    ]


def _snapshot(m: ChatMessage) -> dict[str, Any]:
    """The answer a message shows now, as one of its versions."""
    return {
        "content": list(m.content),
        "text_plain": m.text_plain,
        "status": m.status,
        "error": m.error,
        "run_id": str(m.run_id) if m.run_id else None,
        "model_id": str(m.model_id) if m.model_id else None,
        "model_label": m.model_label,
    }


def all_versions(m: ChatMessage) -> list[dict[str, Any]]:
    """Every answer to this message, oldest first, the shown one among them."""
    others = list(m.versions or [])
    at = min(m.version, len(others))
    return [*others[:at], _snapshot(m), *others[at:]]


def version_run_id(v: dict[str, Any]) -> uuid.UUID | None:
    return uuid.UUID(v["run_id"]) if v.get("run_id") else None


def _attachment_summary(a: Attachment) -> AttachmentSummary:
    return AttachmentSummary(
        id=a.id, filename=a.filename, kind=a.kind, mime=a.mime, size=a.size, path=a.workspace_path
    )


def message_out(
    m: ChatMessage,
    files: list[Attachment] | None = None,
    mode: str | None = None,
    runs: dict[uuid.UUID, RunInfo] | None = None,
    timings: dict[uuid.UUID, RunTiming] | None = None,
) -> MessageOut:
    runs = runs or {}
    timings = timings if m.role == "assistant" and timings else {}
    info = runs.get(m.run_id) if m.run_id else None
    files = files or []
    if m.role == "assistant":
        # Files the agent attached belong to the answer (version) of the run that did;
        # copies in a branched chat belong to no run and to the answer as it is.
        current = [a for a in files if a.run_id is None or a.run_id == m.run_id]
    else:
        current = files
    versions: list[MessageVersion] = []
    if m.versions:
        for v in all_versions(m):
            run_id = version_run_id(v)
            v_info = runs.get(run_id) if run_id else None
            versions.append(
                MessageVersion(
                    text=v.get("text_plain", ""),
                    reasoning=_reasoning(v.get("content") or []),
                    status=v.get("status", "complete"),
                    error=v.get("error"),
                    run_id=run_id,
                    model_label=v.get("model_label"),
                    mode=v_info[0] if v_info else None,
                    questions=_questions(v_info),
                    attachments=[
                        _attachment_summary(a)
                        for a in files
                        if (a.run_id is not None and a.run_id == run_id)
                        or (a.run_id is None and run_id == m.run_id)
                    ],
                    timing=timings.get(run_id) if run_id else None,
                )
            )
    return MessageOut(
        id=m.id,
        seq=m.seq,
        role=m.role,
        text=m.text_plain,
        reasoning=_reasoning(m.content),
        status=m.status,
        error=m.error,
        run_id=m.run_id,
        model_label=m.model_label,
        created_at=m.created_at,
        attachments=[_attachment_summary(a) for a in current],
        references=[
            ReferenceSummary(conversation_id=b["conversation_id"], title=b.get("title", ""))
            for b in m.content
            if isinstance(b, dict) and b.get("type") == "conversation"
        ],
        page=_page_summary(m.content),
        event=_event_summary(m.content),
        skill=SkillSummary.model_validate(m.skill) if m.skill else None,
        mode=mode if mode is not None else (info[0] if info else None),
        questions=_questions(info),
        versions=versions,
        version=min(m.version, len(m.versions or [])) if m.versions else 0,
        timing=timings.get(m.run_id) if m.run_id else None,
        compaction=CompactionSummary.model_validate(m.compaction)
        if m.role == compaction.ROLE and m.compaction
        else None,
    )


async def run_info(db: AsyncSession, rows: list[ChatMessage]) -> dict[uuid.UUID, RunInfo]:
    """What the messages (and their earlier versions) show of their runs."""
    ids = {m.run_id for m in rows if m.run_id}
    ids |= {r for m in rows for v in m.versions or [] if (r := version_run_id(v))}
    if not ids:
        return {}
    result = await db.execute(
        select(Run.id, Run.kind, Run.totals["questions"]).where(Run.id.in_(ids))
    )
    return {
        run_id: (kind, questions if isinstance(questions, list) else [])
        for run_id, kind, questions in result.all()
    }


async def message_timings(db: AsyncSession, rows: list[ChatMessage]) -> dict[uuid.UUID, RunTiming]:
    """How long the answers among `rows` (and their earlier versions) took, by run."""
    ids = {m.run_id for m in rows if m.role == "assistant" and m.run_id}
    ids |= {r for m in rows for v in m.versions or [] if (r := version_run_id(v))}
    return await runs_service.timings(db, ids)


async def get_conversation(db: AsyncSession, conversation_id: uuid.UUID) -> Conversation:
    conv = await db.get(Conversation, conversation_id)
    if conv is None:
        raise NotFound("Conversation not found")
    return conv


async def list_messages(db: AsyncSession, conversation_id: uuid.UUID) -> list[MessageOut]:
    rows = list(
        await db.scalars(
            select(ChatMessage)
            .where(ChatMessage.conversation_id == conversation_id)
            .order_by(ChatMessage.seq)
        )
    )
    files: dict[uuid.UUID, list[Attachment]] = {}
    for att in await db.scalars(
        select(Attachment)
        .where(Attachment.conversation_id == conversation_id)
        .order_by(Attachment.created_at)
    ):
        if att.message_id:
            files.setdefault(att.message_id, []).append(att)
    runs = await run_info(db, rows)
    timings = await message_timings(db, rows)
    return [message_out(m, files.get(m.id), runs=runs, timings=timings) for m in rows]


def page_block(page: PageIn) -> dict[str, Any]:
    """The stored PageRef block for an attached page (see runtime/pages.py)."""
    return {
        "type": "page",
        "url": page.url,
        "title": page.title.strip(),
        "source": page.source,
        "content": page.content,
        "word_count": len(page.content.split()),
        "truncated": page.truncated,
    }


def _page(content: list[Any]) -> dict[str, Any] | None:
    return next((b for b in content if isinstance(b, dict) and b.get("type") == "page"), None)


def _event_summary(content: list[Any]) -> EventSummary | None:
    block = next((b for b in content if isinstance(b, dict) and b.get("type") == "event"), None)
    if block is None:
        return None
    return EventSummary(
        event_type=str(block.get("event_type", "")),
        summary=str(block.get("summary", "")),
        at=datetime.fromisoformat(str(block["at"])),
        coalesced=int(block.get("coalesced") or 1),
        trigger_id=uuid.UUID(block["trigger_id"]) if block.get("trigger_id") else None,
    )


def _page_summary(content: list[Any]) -> PageSummary | None:
    block = _page(content)
    if block is None:
        return None
    return PageSummary(
        url=str(block.get("url", "")),
        title=str(block.get("title", "")),
        source=str(block.get("source", "page")),
        word_count=int(block.get("word_count") or 0),
        truncated=bool(block.get("truncated")),
    )


async def page_content(
    db: AsyncSession, conversation_id: uuid.UUID, message_id: uuid.UUID
) -> PageContentOut:
    """The page attached to a message, with its content."""
    message = await db.get(ChatMessage, message_id)
    if message is None or message.conversation_id != conversation_id:
        raise NotFound("Message not found")
    block = _page(message.content or [])
    summary = _page_summary(message.content or [])
    if block is None or summary is None:
        raise NotFound("This message has no attached page")
    return PageContentOut(**summary.model_dump(), content=str(block.get("content", "")))

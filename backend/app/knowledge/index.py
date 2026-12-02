"""The knowledge index: store text chunks and find them again.

Search is hybrid: keyword search (Postgres full-text) always works; when an
embedding model is set in Settings > Providers & Models, meaning-based search
(vector similarity) is added and the two rankings are merged.

No embedding model, or it fails? Chunks are stored without a vector and search
falls back to keywords, so features built on this never break because of it.
"""

import hashlib
import logging
import re
import uuid
from dataclasses import dataclass
from typing import Literal

from sqlalchemy import case, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.features.usage import service as usage
from app.knowledge.models import KnowledgeChunk
from app.providers.base import ProviderError, Usage
from app.providers.registry import make_adapter
from app.providers.router import NoModelAvailable, ResolvedModel, RouteRequest, resolve

log = logging.getLogger(__name__)

RRF_K = 60  # reciprocal rank fusion constant
MAX_QUERY_WORDS = 24
EMBED_BATCH = 64


async def embedding_model(db: AsyncSession) -> ResolvedModel | None:
    try:
        return (await resolve(db, RouteRequest(task="embeddings")))[0]
    except NoModelAvailable:
        return None


async def embed(db: AsyncSession, model: ResolvedModel, texts: list[str]) -> list[list[float]]:
    """Embeds texts and records the usage. Raises ProviderError."""
    vectors: list[list[float]] = []
    for start in range(0, len(texts), EMBED_BATCH):
        batch = [t[:8000] for t in texts[start : start + EMBED_BATCH]]
        result = await make_adapter(model.config).embed(model.model_key, batch)
        vectors.extend(result.vectors)
        usage.record(
            db, model, Usage(input_tokens=result.input_tokens, output_tokens=0), "embedding"
        )
    return vectors


def _hash(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


async def index_source(
    db: AsyncSession,
    source_type: str,
    source_id: uuid.UUID,
    chunks: list[str],
    *,
    positions: list[int] | None = None,
) -> bool:
    """Replace the indexed chunks of one source (a memory, a document, ...).

    `positions`: the chunk_index of each chunk (default 0, 1, 2, ...), e.g. the seq of
    the chat message it comes from. A chunk whose text is unchanged keeps its vector
    (when it was made by the current model): only new or changed text is embedded.

    If embedding fails, the chunks are stored without vectors (found by their words).
    Returns False then, True when every chunk has its vector (or there is no embedding
    model), so a caller can try again later."""
    model = await embedding_model(db)
    model_key = str(model.model_id) if model else None
    kept: dict[str, list[float]] = {}
    if model_key is not None and chunks:
        rows = await db.execute(
            select(KnowledgeChunk.content_hash, KnowledgeChunk.embedding).where(
                KnowledgeChunk.source_type == source_type,
                KnowledgeChunk.source_id == source_id,
                KnowledgeChunk.model_key == model_key,
            )
        )
        kept = {h: list(v) for h, v in rows.all() if v is not None}
    hashes = [_hash(text) for text in chunks]
    vectors: dict[str, list[float]] = dict(kept)
    new = [i for i, h in enumerate(hashes) if h not in kept]
    embedded = True
    if model is not None and new:
        try:
            made = await embed(db, model, [chunks[i] for i in new])
            vectors.update({hashes[i]: v for i, v in zip(new, made, strict=True)})
        except ProviderError as exc:
            embedded = False
            log.warning(
                "embedding failed; indexing keywords only", extra={"ctx": {"error": str(exc)}}
            )
    await db.execute(
        delete(KnowledgeChunk).where(
            KnowledgeChunk.source_type == source_type, KnowledgeChunk.source_id == source_id
        )
    )
    for i, text in enumerate(chunks):
        vector = vectors.get(hashes[i])
        db.add(
            KnowledgeChunk(
                source_type=source_type,
                source_id=source_id,
                chunk_index=positions[i] if positions is not None else i,
                content=text,
                content_hash=hashes[i],
                embedding=vector,
                model_key=model_key if vector is not None else None,
            )
        )
    await db.flush()
    return embedded


async def delete_source(db: AsyncSession, source_type: str, source_ids: list[uuid.UUID]) -> None:
    if source_ids:
        await db.execute(
            delete(KnowledgeChunk).where(
                KnowledgeChunk.source_type == source_type, KnowledgeChunk.source_id.in_(source_ids)
            )
        )


@dataclass
class Hit:
    source_id: uuid.UUID
    content: str
    score: float  # fused rank score, higher is better
    similarity: float | None  # cosine similarity, when found by meaning
    chunk_index: int = 0  # which chunk of the source matched best


def keyword_query(text: str, *, all_words: bool = False) -> str | None:
    """A query of the text's words. By default any word may match (a long question
    should still find a short note); `all_words` requires every word."""
    words = list(dict.fromkeys(re.findall(r"[^\W_]{3,}", text.lower())))[:MAX_QUERY_WORDS]
    return (" & " if all_words else " | ").join(words) if words else None


# A query as a vector, with the id of the embedding model that made it.
QueryVector = tuple[str, list[float]]


async def embed_query(db: AsyncSession, query: str) -> QueryVector | None:
    """The query's vector, or None when there is no embedding model (or it failed).
    Compute it once to search several source types with the same query."""
    model = await embedding_model(db)
    if model is None or not query.strip():
        return None
    try:
        [vector] = await embed(db, model, [query])
    except ProviderError as exc:
        log.warning("query embedding failed", extra={"ctx": {"error": str(exc)}})
        return None
    return str(model.model_id), vector


async def search(
    db: AsyncSession,
    query: str,
    source_type: str,
    *,
    limit: int = 10,
    min_similarity: float = 0.3,
    query_vector: QueryVector | None | Literal["auto"] = "auto",
    all_words: bool = False,
) -> list[Hit]:
    """Chunks of `source_type` matching `query`, best first (one hit per source).

    `query_vector`: "auto" embeds the query here; pass the result of embed_query() to
    reuse it, or None to search by keywords only.
    `all_words`: the keyword part only finds chunks that contain every word.
    """
    ranks: dict[uuid.UUID, float] = {}
    info: dict[uuid.UUID, Hit] = {}

    if query_vector == "auto":
        query_vector = await embed_query(db, query)
    if query_vector is not None:
        key, vector = query_vector
        # CASE keeps Postgres from comparing vectors of another model (other size).
        distance = case(
            (KnowledgeChunk.model_key == key, KnowledgeChunk.embedding.cosine_distance(vector)),
            else_=None,
        )
        # Each source's closest chunk (DISTINCT ON), then the best sources: taking the top
        # chunks first and deduplicating after could return fewer sources than asked
        # when one source had several close chunks (audit B13).
        best = (
            select(
                KnowledgeChunk.source_id,
                KnowledgeChunk.content,
                KnowledgeChunk.chunk_index,
                distance.label("d"),
            )
            .where(
                KnowledgeChunk.source_type == source_type,
                KnowledgeChunk.model_key == key,
                distance <= 1 - min_similarity,
            )
            .distinct(KnowledgeChunk.source_id)
            .order_by(KnowledgeChunk.source_id, distance)
            .subquery()
        )
        rows = await db.execute(select(best).order_by(best.c.d).limit(limit * 2))
        for rank, (source_id, content, chunk_index, d) in enumerate(rows.all()):
            ranks[source_id] = 1 / (RRF_K + rank)
            info[source_id] = Hit(source_id, content, 0.0, 1 - float(d), chunk_index)

    tsq_text = keyword_query(query, all_words=all_words)
    if tsq_text:
        tsq = func.to_tsquery("english", tsq_text)
        rank_expr = func.ts_rank_cd(KnowledgeChunk.tsv, tsq)
        ranked = (
            select(
                KnowledgeChunk.source_id,
                KnowledgeChunk.content,
                KnowledgeChunk.chunk_index,
                rank_expr.label("r"),
            )
            .where(KnowledgeChunk.source_type == source_type, KnowledgeChunk.tsv.op("@@")(tsq))
            .distinct(KnowledgeChunk.source_id)
            .order_by(KnowledgeChunk.source_id, rank_expr.desc())
            .subquery()
        )
        rows = await db.execute(
            select(ranked.c.source_id, ranked.c.content, ranked.c.chunk_index)
            .order_by(ranked.c.r.desc())
            .limit(limit * 2)
        )
        for rank, (source_id, content, chunk_index) in enumerate(rows.all()):
            ranks[source_id] = ranks.get(source_id, 0.0) + 1 / (RRF_K + rank)
            info.setdefault(source_id, Hit(source_id, content, 0.0, None, chunk_index))

    hits = []
    for source_id, score in sorted(ranks.items(), key=lambda kv: kv[1], reverse=True)[:limit]:
        hit = info[source_id]
        hit.score = score
        hits.append(hit)
    return hits


async def counts(db: AsyncSession, source_type: str) -> tuple[int, int]:
    """(chunks, chunks with a vector of the current embedding model)."""
    model = await embedding_model(db)
    total = await db.scalar(
        select(func.count())
        .select_from(KnowledgeChunk)
        .where(KnowledgeChunk.source_type == source_type)
    )
    if model is None:
        return int(total or 0), 0
    embedded = await db.scalar(
        select(func.count())
        .select_from(KnowledgeChunk)
        .where(
            KnowledgeChunk.source_type == source_type,
            KnowledgeChunk.model_key == str(model.model_id),
        )
    )
    return int(total or 0), int(embedded or 0)

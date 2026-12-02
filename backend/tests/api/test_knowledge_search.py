"""Knowledge search (app/knowledge/index.py): one hit per source, as many as asked."""

import hashlib
import uuid

from app.core.db import get_sessionmaker
from app.knowledge import index
from app.knowledge.models import KnowledgeChunk
from tests.conftest import requires_db

pytestmark = requires_db


async def test_a_source_with_many_matching_chunks_doesnt_crowd_out_the_others(db_clean):
    """Audit B13: the best chunks were taken first and deduplicated after, so one long
    source could leave fewer hits than asked for."""
    crowded, other, third = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    rows = [(crowded, i, "gardening gardening gardening tomatoes") for i in range(6)]
    rows += [(other, 0, "notes on gardening"), (third, 0, "gardening")]
    async with get_sessionmaker()() as db:
        for source_id, i, text in rows:
            db.add(
                KnowledgeChunk(
                    source_type="test",
                    source_id=source_id,
                    chunk_index=i,
                    content=text,
                    content_hash=hashlib.sha256(text.encode()).hexdigest(),
                )
            )
        await db.commit()
        hits = await index.search(db, "gardening", "test", limit=3, query_vector=None)
    assert {h.source_id for h in hits} == {crowded, other, third}

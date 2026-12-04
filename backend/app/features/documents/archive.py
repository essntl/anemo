"""Quiet document auto-archive and edit-triggered auto-unarchive helpers."""

import asyncio
import hashlib
from datetime import datetime

from sqlalchemy import update as sql_update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import set_committed_value

from app.core.errors import NotFound
from app.features.documents import meta
from app.features.documents.models import Document
from app.features.properties import frontmatter
from app.workspace import files


def maybe_unarchive_content(doc: Document, content: str) -> str:
    """Restore status to active when an archived document is edited."""
    if (doc.properties or {}).get("status") != "archived":
        return content
    parsed = frontmatter.parse(content)
    if parsed.error is None and parsed.meta.get("status") == "archived":
        doc.auto_archived_at = None
        return frontmatter.update(content, {"status": "active"})
    return content


async def auto_archive_document(db: AsyncSession, doc: Document, archived_at: datetime) -> bool:
    """Quietly archive an inactive document during the background sweep.

    Writes `status: archived` to front matter, keeps original `updated_at` intact, and
    sets `auto_archived_at` so the user and sweep can distinguish auto-archived docs.
    Returns True if the document was archived. Does not commit.
    """
    try:
        raw = await asyncio.to_thread(files.read_bytes, doc.path, files.MAX_TEXT_BYTES)
        content = raw.decode("utf-8", errors="replace")
    except (NotFound, OSError):
        return False
    parsed = frontmatter.parse(content)
    if parsed.error is not None:
        return False
    if parsed.meta.get("keep_active") is True or parsed.meta.get("status") == "archived":
        return False
    updated = frontmatter.update(content, {"status": "archived"})
    data = updated.encode()
    if len(data) > files.MAX_TEXT_BYTES:
        return False
    await asyncio.to_thread(files.write_bytes, doc.path, data, base_hash=doc.content_hash)
    st = await asyncio.to_thread(lambda: files.resolve(doc.path).stat())
    original_updated_at = doc.updated_at
    new_hash = hashlib.sha256(data).hexdigest()
    doc.content_hash = new_hash
    doc.size, doc.mtime = st.st_size, st.st_mtime
    doc.auto_archived_at = archived_at
    await db.execute(
        sql_update(Document)
        .where(Document.id == doc.id)
        .values(
            content_hash=new_hash,
            size=st.st_size,
            mtime=st.st_mtime,
            auto_archived_at=archived_at,
            updated_at=original_updated_at,
        )
        .execution_options(synchronize_session=False)
    )
    set_committed_value(doc, "content_hash", new_hash)
    set_committed_value(doc, "size", st.st_size)
    set_committed_value(doc, "mtime", st.st_mtime)
    set_committed_value(doc, "auto_archived_at", archived_at)
    set_committed_value(doc, "updated_at", original_updated_at)
    await meta.index(db, doc, updated)
    return True

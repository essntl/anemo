"""Prompt-cache hit rates of Code jobs (docs/specs/45-code-commands.md §2).

hit rate = cache_read ÷ (uncached input + cache_read + cache_creation), from each job's
last result (`code_jobs.tokens`). A window holds the jobs whose last activity falls in it.
The average context per request is (input + cache_read + cache_creation) ÷ requests, over
the jobs that say how many API calls they took (those since spec 45).

"Wasted cache" (written but never read) is left out: a job's writes may be read by its
follow-ups, by sub-agents, or not at all once the cache's TTL passes, and Claude Code's
counts don't say which, so any number would be a guess.
"""

from collections.abc import Mapping
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.features.code_sessions.models import CodeJob
from app.features.code_sessions.schemas import CodeCacheOut, CodeCacheWindowOut

WINDOWS: tuple[tuple[str, timedelta], ...] = (
    ("24h", timedelta(hours=24)),
    ("7d", timedelta(days=7)),
)


def hit_rate(input_tokens: int, cache_read: int, cache_creation: int) -> float | None:
    """cache_read ÷ all input; None without any."""
    total = input_tokens + cache_read + cache_creation
    return cache_read / total if total > 0 else None


def _count(tokens: Mapping[str, object], key: str) -> int:
    value = tokens.get(key)
    return value if isinstance(value, int) and value > 0 else 0


async def stats(db: AsyncSession, *, now: datetime | None = None) -> CodeCacheOut:
    """The hit rate of the last 24 hours and 7 days, with the token sums behind it."""
    now = now or datetime.now(UTC)
    longest = max(span for _, span in WINDOWS)
    when = func.coalesce(CodeJob.ended_at, CodeJob.last_event_at, CodeJob.started_at)
    rows = (
        await db.execute(
            select(CodeJob.tokens, when).where(when >= now - longest, CodeJob.tokens.is_not(None))
        )
    ).all()
    out: list[CodeCacheWindowOut] = []
    for name, span in WINDOWS:
        jobs = input_tokens = cache_read = cache_creation = requests = 0
        counted_context = 0  # the input of the jobs that say their requests
        for tokens, at in rows:
            if not isinstance(tokens, dict) or at < now - span:
                continue
            jobs += 1
            job_input = _count(tokens, "input")
            job_read = _count(tokens, "cache_read")
            job_creation = _count(tokens, "cache_creation")
            input_tokens += job_input
            cache_read += job_read
            cache_creation += job_creation
            job_requests = _count(tokens, "requests")
            if job_requests:
                requests += job_requests
                counted_context += job_input + job_read + job_creation
        out.append(
            CodeCacheWindowOut(
                name=name,  # type: ignore[arg-type]
                jobs=jobs,
                input=input_tokens,
                cache_read=cache_read,
                cache_creation=cache_creation,
                requests=requests,
                hit_rate=hit_rate(input_tokens, cache_read, cache_creation),
                avg_context=round(counted_context / requests) if requests else None,
            )
        )
    return CodeCacheOut(windows=out)

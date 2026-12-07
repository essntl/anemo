"""Human-readable notification text and duration formatting for Code jobs."""

from app.features.code_sessions import titles
from app.features.code_sessions.models import CodeJob, engine_label


def duration_text(ms: int) -> str:
    seconds = ms // 1000
    if seconds < 60:
        return f"{seconds} s"
    minutes, seconds = divmod(seconds, 60)
    if minutes < 60:
        return f"{minutes} min {seconds} s" if seconds else f"{minutes} min"
    hours, minutes = divmod(minutes, 60)
    return f"{hours} h {minutes} min" if minutes else f"{hours} h"


def notification_text(job: CodeJob) -> tuple[str, str, str]:
    name = titles.display_title(job)
    eng = engine_label(job.engine)
    if job.limit_hit and job.state != "cancelled":
        title, level = f"{eng} job stopped at the usage limit: {name}", "warning"
        parts = [job.project]
        if job.resume_state == "scheduled" and job.resume_at is not None:
            parts.append(f"continues by itself at {job.resume_at:%H:%M} UTC")
        elif job.limit_resets_at is not None:
            parts.append(f"the limit resets at {job.limit_resets_at:%H:%M} UTC")
        return title, " · ".join(parts), level
    if job.state == "done":
        title, level = f"{eng} job finished: {name}", "success"
    else:
        title, level = f"{eng} job failed: {name}", "error"
    parts = [job.project]
    if job.num_turns is not None:
        parts.append(f"{job.num_turns} turn" + ("" if job.num_turns == 1 else "s"))
    if job.duration_ms is not None:
        parts.append(duration_text(job.duration_ms))
    if job.cost_usd is not None:
        prefix = "Cost" if job.engine == "opencode" else "API-equivalent cost"
        parts.append(f"{prefix} ${job.cost_usd:.2f}")
    return title, " · ".join(parts), level

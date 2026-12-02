"""The text the Claude Code tools (code.py) show a model: one-line snippets, and a
project's git state as code_git_graph reports it."""

from typing import Any

from app.features.code_sessions import git

MAX_ACTIVITY = 200
MAX_LISTED_REFS = 40


def one_line(text: Any, limit: int = MAX_ACTIVITY) -> str:
    line = " ".join(str(text).split())
    return line if len(line) <= limit else line[: limit - 1] + "…"


def _short(commit: str | None) -> str:
    return commit[:7] if commit else "none"


def _tracking(branch: git.GitBranch) -> str:
    if branch.upstream is None:
        return "no upstream"
    if branch.ahead == branch.behind == 0:
        return f"up to date with {branch.upstream}"
    return f"{branch.ahead} ahead, {branch.behind} behind {branch.upstream}"


def _working_tree(status: git.GitStatus | None) -> str:
    if status is None:
        return "none (read from a cache on the computer, not cloned there)"
    if not status.dirty:
        return "clean"
    counts = [
        (status.staged, "staged"),
        (status.unstaged, "changed, not staged"),
        (status.untracked, "untracked"),
        (status.conflicted, "conflicted"),
    ]
    return "uncommitted changes: " + ", ".join(f"{n} {what}" for n, what in counts if n)


def git_summary(found: git.GitGraph) -> str:
    """The graph as a model reads it: HEAD, the working tree, branches with ahead/behind,
    and the commits as a list, newest first, with each merge's parents."""
    head = found.head
    if head.commit is None:
        at = f"on {head.branch or '?'}, no commits yet"
    elif head.detached:
        at = f"detached at {_short(head.commit)}"
    else:
        at = f"on {head.branch} at {_short(head.commit)}"
    lines = [f"HEAD: {at}", f"Working tree: {_working_tree(found.status)}"]
    if found.repo:
        lines.append(f"GitHub: {found.repo}")
    if found.fetched_at:
        lines.append(f"Last fetched: {found.fetched_at}")
    if found.fetch_error:
        lines.append(f"Fetch: {found.fetch_error}")
    if found.remotes:
        lines.append("Remotes: " + ", ".join(f"{r.name} {r.url}" for r in found.remotes[:5]))
    local = [b for b in found.branches if not b.remote]
    lines.append(f"Local branches ({len(local)}):" if local else "No local branches.")
    for branch in local[:MAX_LISTED_REFS]:
        mark = "*" if branch.current else "-"
        pr = branch.pull_request
        open_pr = f", pull request #{pr.number} “{one_line(pr.title, 100)}”" if pr else ""
        lines.append(
            f"{mark} {branch.name} at {_short(branch.commit)}, {_tracking(branch)}{open_pr}"
        )
    remote = [b.name for b in found.branches if b.remote]
    if remote:
        shown = ", ".join(remote[:MAX_LISTED_REFS])
        lines.append(f"Remote branches: {shown}" + (" …" if len(remote) > MAX_LISTED_REFS else ""))
    if found.tags:
        lines.append("Tags: " + ", ".join(t.name for t in found.tags[:MAX_LISTED_REFS]))
    more = " (more before these)" if found.truncated else ""
    lines.append(f"Commits, newest first{more}:" if found.commits else "No commits.")
    for c in found.commits:
        refs = f" ({', '.join(c.refs)})" if c.refs else ""
        merge = (
            f" [merge of {', '.join(_short(p) for p in c.parents)}]" if len(c.parents) > 1 else ""
        )
        line = f"{_short(c.hash)} {c.date[:10]} {c.author_name}: {c.subject}{refs}{merge}"
        lines.append(one_line(line, 300))
    return "\n".join(lines)

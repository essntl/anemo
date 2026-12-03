"""What the server pulls out of Antigravity CLI (`agy`) stream-json events and `agy usage`
JSON output. Pure: no IO.

`agy --output-format stream-json` emits:
  {"event": "init", "conversation_id": "...", "init": {"cwd": "...", "model": "..."}}
  {"event": "step_update", "step_update": {"conversation_id": "...", "step_index": N,
      "state": "ACTIVE"|"DONE", "step_type": "user_input"|"agent_response"|"tool"|...,
      "tool_name": "...", "text_delta": "...", "tool_info": {"name", "parameters", "output"}}}
  {"event": "result", "result": {"conversation_id": "...", "status": "SUCCESS"|"ERROR"|...,
      "response": "...", "error": "...", "duration_seconds": ..., "num_turns": ...,
      "usage": {"input_tokens", "output_tokens", "thinking_tokens", "cache_read_tokens"}}}
"""

import json
import math
import re
from datetime import UTC, datetime
from typing import Any

from app.features.code_sessions import limits, parse

_BUCKET_NAME = re.compile(r"^[A-Za-z0-9_.-]{1,40}$")


def is_agy_event(event: dict[str, Any]) -> bool:
    """Antigravity stream-json lines use `event` without Claude Code's `type`."""
    return isinstance(event.get("event"), str) and "type" not in event


def kind(event: dict[str, Any]) -> parse.Kind:
    name = event.get("event")
    if name == "init":
        return "system"
    if name == "result":
        return "result"
    if name == "step_update":
        step = event.get("step_update")
        if isinstance(step, dict) and step.get("step_type") == "user_input":
            return "user"
        return "assistant"
    return "other"


def _int(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value if 0 <= value <= parse.MAX_INT else None


def _text(value: Any, limit: int) -> str | None:
    if not isinstance(value, str):
        return None
    trimmed = value.strip()
    return trimmed[:limit] if trimmed else None


def _duration_ms(seconds: Any) -> int | None:
    if isinstance(seconds, bool) or not isinstance(seconds, int | float):
        return None
    if not math.isfinite(seconds) or seconds < 0:
        return None
    return min(int(seconds * 1000), parse.MAX_INT)


def _tokens(usage: Any, num_turns: int | None) -> parse.Tokens | None:
    if not isinstance(usage, dict):
        return None
    inp = _int(usage.get("input_tokens")) or 0
    out = _int(usage.get("output_tokens")) or 0
    cache_read = _int(usage.get("cache_read_tokens")) or 0
    if not (inp or out or cache_read):
        return None
    return parse.Tokens(
        input=inp,
        output=out,
        cache_read=cache_read,
        cache_creation=0,
        requests=num_turns or 0,
    )


def _last_branch(texts: list[str], patterns: tuple[re.Pattern[str], ...]) -> str | None:
    found: str | None = None
    for text in texts:
        for pat in patterns:
            for match in pat.finditer(text):
                raw = match.group(1).split(":")[-1].strip()
                if raw and len(raw) <= parse.MAX_BRANCH and raw != "HEAD":
                    found = raw
    return found


def pull_outs(event: dict[str, Any]) -> parse.PullOuts:
    """Extract session id, model, branch, PR URL, tokens and result from an agy event."""
    out = parse.PullOuts()
    name = event.get("event")
    texts: list[str] = []

    if name == "init":
        out.session_id = _text(event.get("conversation_id"), parse.MAX_ID)
        init = event.get("init")
        if isinstance(init, dict):
            out.model = _text(init.get("model"), parse.MAX_MODEL)
    elif name == "step_update":
        step = event.get("step_update")
        if isinstance(step, dict):
            out.session_id = _text(step.get("conversation_id"), parse.MAX_ID)
            delta = step.get("text_delta")
            if isinstance(delta, str) and delta:
                texts.append(delta)
            info = step.get("tool_info")
            if isinstance(info, dict):
                params = info.get("parameters")
                if isinstance(params, dict):
                    cmd = params.get("CommandLine") or params.get("command")
                    if isinstance(cmd, str):
                        branch = _last_branch([cmd], parse.BRANCH_COMMANDS)
                        if branch:
                            out.branch = branch
                tool_out = info.get("output")
                if isinstance(tool_out, str) and tool_out:
                    texts.append(tool_out)
                    branch = _last_branch([tool_out], (parse.NEW_BRANCH,))
                    if branch:
                        out.branch = branch
    elif name == "result":
        res = event.get("result")
        if isinstance(res, dict):
            status = str(res.get("status") or "").upper()
            is_error = status != "SUCCESS"
            subtype = (
                "success" if not is_error else (status.lower()[: parse.MAX_SUBTYPE] or "error")
            )
            num_turns = _int(res.get("num_turns"))
            text = _text(
                res.get("error") if is_error else res.get("response"), parse.MAX_RESULT_TEXT
            )
            if not text and is_error:
                text = _text(res.get("response"), parse.MAX_RESULT_TEXT)
            sid = _text(res.get("conversation_id") or event.get("conversation_id"), parse.MAX_ID)
            out.result = parse.Result(
                subtype=subtype,
                is_error=is_error,
                num_turns=num_turns,
                duration_ms=_duration_ms(res.get("duration_seconds")),
                cost_usd=None,
                text=text,
                session_id=sid,
                tokens=_tokens(res.get("usage"), num_turns),
                limit_hit=is_error and limits.is_agy_limit(text),
            )
            out.session_id = sid
            if text:
                texts.append(text)

    urls = [u for t in texts for u in parse.PR_URL.findall(t) if len(u) <= parse.MAX_PR_URL]
    if urls:
        out.pr_url = urls[-1]
    return out


def _iso_time(value: Any) -> datetime | None:
    if not isinstance(value, str) or len(value) > 40:
        return None
    try:
        dt = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def parse_agy_usage(text: str) -> parse.RateLimit | None:
    """Parse `agy usage --output-format json` into a RateLimit with usage windows."""
    try:
        data = json.loads(text)
    except ValueError:
        return None
    if not isinstance(data, dict):
        return None
    groups = data.get("groups")
    if not isinstance(groups, list):
        cmd = data.get("command")
        if isinstance(cmd, dict) and isinstance(cmd.get("data"), dict):
            groups = cmd["data"].get("groups")
    if not isinstance(groups, list):
        return None
    windows: list[parse.UsageWindow] = []
    for group in groups:
        if not isinstance(group, dict) or not isinstance(group.get("buckets"), list):
            continue
        for bucket in group["buckets"]:
            if not isinstance(bucket, dict):
                continue
            bid = str(bucket.get("id") or bucket.get("name") or "").strip()
            if not bid or not _BUCKET_NAME.match(bid):
                continue
            rem = bucket.get("remaining_fraction")
            util: float | None = None
            if not isinstance(rem, bool) and isinstance(rem, int | float) and math.isfinite(rem):
                util = round(min(max(1.0 - float(rem), 0.0), 1.0), 4)
            status = (
                "rejected"
                if util is not None and util >= 1.0
                else "allowed_warning"
                if util is not None and util >= 0.9
                else "allowed"
            )
            windows.append(
                parse.UsageWindow(
                    name=bid,
                    utilization=util,
                    resets_at=_iso_time(bucket.get("reset_time")),
                    status=status,
                )
            )
            if len(windows) >= 8:
                break
    if not windows:
        return None
    deciding = max(windows, key=lambda w: w.utilization or 0.0)
    return parse.RateLimit(
        status=deciding.status,
        limit_type=deciding.name,
        resets_at=deciding.resets_at,
        windows=windows,
    )

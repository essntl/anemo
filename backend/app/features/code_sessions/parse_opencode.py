"""What the server pulls out of OpenCode CLI (`opencode run --format json`) events
and `opencode models` output. Pure: no IO.

`opencode run --format json` emits newline-delimited JSON objects:
  {"type": "step_start", "timestamp": ..., "sessionID": "ses_...", "part": {...}}
  {"type": "reasoning",  "timestamp": ..., "sessionID": "ses_...", "part": {"text": "..."}}
  {"type": "text",       "timestamp": ..., "sessionID": "ses_...", "part": {"text": "..."}}
  {"type": "tool_use",   "timestamp": ..., "sessionID": "ses_...", "part": {
      "callID": "...", "tool": "bash"|"read"|"edit"|..., "state": {
          "status": "completed"|"error", "input": {...}, "output": "...", "title": "..."}}}
  {"type": "step_finish","timestamp": ..., "sessionID": "ses_...", "part": {
      "reason": "stop"|"tool-calls", "cost": 0.001, "tokens": {
          "input": ..., "output": ..., "reasoning": ..., "cache": {"read": ..., "write": ...}}}}
  {"type": "error",      "timestamp": ..., "sessionID": "ses_...", "error": {
      "name": "APIError", "data": {"message": "...", "statusCode": 429}}}
"""

import re
from decimal import Decimal
from typing import TYPE_CHECKING, Any

from app.features.code_sessions import limits, parse

if TYPE_CHECKING:
    from app.features.code_sessions.models import CodeJob
    from app.features.code_sessions.schemas import CodeOpenCodeModelOut

OPENCODE_TYPES: frozenset[str] = frozenset(
    {
        "step_start",
        "step_finish",
        "tool_use",
        "text",
        "reasoning",
        "error",
        "retry",
        "background_wait",
    }
)

_ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
_MODEL_LINE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,60}/[A-Za-z0-9._:/-]{1,130}$")
_SHELL_TOOLS = frozenset({"bash", "shell", "terminal", "command"})
LOCAL_PROVIDERS: frozenset[str] = frozenset(
    {"ollama", "lmstudio", "vllm", "local", "llamacpp", "llama-cpp"}
)
_PROVIDER_NAMES: dict[str, str] = {
    "ollama": "Ollama",
    "lmstudio": "LM Studio",
    "vllm": "vLLM",
    "openai": "OpenAI",
    "anthropic": "Anthropic",
    "google": "Google",
    "openrouter": "OpenRouter",
    "opencode": "OpenCode",
    "opencode-go": "OpenCode Go",
    "xai": "xAI",
    "deepseek": "DeepSeek",
    "groq": "Groq",
    "mistral": "Mistral",
    "azure": "Azure",
    "amazon-bedrock": "Amazon Bedrock",
    "google-vertex": "Google Vertex",
    "github-copilot": "GitHub Copilot",
}


def is_opencode_event(event: dict[str, Any]) -> bool:
    """OpenCode `run --format json` events use distinct `type` names."""
    return event.get("type") in OPENCODE_TYPES


def kind(event: dict[str, Any]) -> parse.Kind:
    ev_type = event.get("type")
    if ev_type == "step_start":
        return "system"
    if ev_type == "error":
        return "result"
    if ev_type == "step_finish":
        part = event.get("part")
        if isinstance(part, dict) and part.get("reason") == "stop":
            return "result"
        return "assistant"
    if ev_type in ("tool_use", "text", "reasoning"):
        return "assistant"
    return "other"


def _int(value: Any) -> int:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return 0
    num = int(value)
    return num if 0 <= num <= parse.MAX_INT else 0


def _text(value: Any, limit: int) -> str | None:
    if not isinstance(value, str):
        return None
    trimmed = value.strip()
    return trimmed[:limit] if trimmed else None


def _session_id(event: dict[str, Any], part: dict[str, Any] | None) -> str | None:
    for raw in (
        event.get("sessionID"),
        part.get("sessionID") if part else None,
        event.get("session_id"),
    ):
        sid = _text(raw, parse.MAX_ID)
        if sid:
            return sid
    return None


def _last_branch(texts: list[str], patterns: tuple[re.Pattern[str], ...]) -> str | None:
    found: str | None = None
    for text in texts:
        for pat in patterns:
            for match in pat.finditer(text):
                raw = match.group(1).split(":")[-1].strip()
                if raw and len(raw) <= parse.MAX_BRANCH and raw != "HEAD":
                    found = raw
    return found


def _step_tokens(raw: Any) -> parse.Tokens | None:
    if not isinstance(raw, dict):
        return None
    inp = _int(raw.get("input"))
    out = _int(raw.get("output")) + _int(raw.get("reasoning"))
    raw_cache = raw.get("cache")
    cache: dict[str, Any] = raw_cache if isinstance(raw_cache, dict) else {}
    cache_read = _int(cache.get("read"))
    cache_write = _int(cache.get("write"))
    if not (inp or out or cache_read or cache_write):
        return None
    return parse.Tokens(
        input=inp,
        output=out,
        cache_read=cache_read,
        cache_creation=cache_write,
        requests=1,
    )


def pull_outs(event: dict[str, Any]) -> parse.PullOuts:
    """Extract session ID, branch, PR URL, incremental usage/cost, text and errors."""
    out = parse.PullOuts()
    ev_type = event.get("type")
    raw_part = event.get("part")
    part: dict[str, Any] | None = raw_part if isinstance(raw_part, dict) else None
    out.session_id = _session_id(event, part)
    texts: list[str] = []

    if ev_type == "text" and part is not None:
        text = _text(part.get("text"), parse.MAX_RESULT_TEXT)
        if text:
            out.step_text = text
            texts.append(text)
    elif ev_type == "tool_use" and part is not None:
        tool = str(part.get("tool") or "").lower()
        raw_state = part.get("state")
        state: dict[str, Any] = raw_state if isinstance(raw_state, dict) else {}
        raw_inp = state.get("input")
        inp: dict[str, Any] = raw_inp if isinstance(raw_inp, dict) else {}
        if tool in _SHELL_TOOLS:
            cmd = inp.get("command")
            if isinstance(cmd, str):
                branch = _last_branch([cmd], parse.BRANCH_COMMANDS)
                if branch:
                    out.branch = branch
        tool_out = state.get("output")
        if isinstance(tool_out, str) and tool_out:
            texts.append(tool_out)
            branch = _last_branch([tool_out], (parse.NEW_BRANCH,))
            if branch:
                out.branch = branch
    elif ev_type == "step_finish" and part is not None:
        out.step_turn = True
        out.step_tokens = _step_tokens(part.get("tokens"))
        cost = parse.parse_cost(part.get("cost"))
        if cost is not None:
            out.step_cost = cost
        if part.get("reason") == "stop":
            out.step_final = True
    elif ev_type == "error":
        raw_err = event.get("error")
        err: dict[str, Any] = raw_err if isinstance(raw_err, dict) else {}
        raw_data = err.get("data")
        data: dict[str, Any] = raw_data if isinstance(raw_data, dict) else {}
        name = _text(err.get("name"), parse.MAX_SUBTYPE) or "error"
        msg = _text(data.get("message") or err.get("message"), parse.MAX_RESULT_TEXT) or name
        status_code = data.get("statusCode")
        limit_hit = status_code == 429 or limits.is_agy_limit(msg)
        out.result = parse.Result(
            subtype=name.lower()[: parse.MAX_SUBTYPE] or "error",
            is_error=True,
            num_turns=None,
            duration_ms=None,
            cost_usd=None,
            text=msg,
            session_id=out.session_id,
            limit_hit=limit_hit,
        )
        texts.append(msg)

    urls = [u for t in texts for u in parse.PR_URL.findall(t) if len(u) <= parse.MAX_PR_URL]
    if urls:
        out.pr_url = urls[-1]
    return out


def apply_step_pullouts(job: "CodeJob", pulled: parse.PullOuts) -> None:
    """Accumulate OpenCode's per-step metrics (turns, tokens, cost, latest text) onto `job`."""
    if pulled.step_turn:
        job.num_turns = (job.num_turns or 0) + 1
    if pulled.step_text:
        job.result_text = pulled.step_text
    if pulled.step_tokens is not None:
        cur = dict(job.tokens or {})
        job.tokens = {
            "input": int(cur.get("input", 0)) + pulled.step_tokens.input,
            "output": int(cur.get("output", 0)) + pulled.step_tokens.output,
            "cache_read": int(cur.get("cache_read", 0)) + pulled.step_tokens.cache_read,
            "cache_creation": int(cur.get("cache_creation", 0)) + pulled.step_tokens.cache_creation,
            "requests": int(cur.get("requests", 0)) + pulled.step_tokens.requests,
        }
    if pulled.step_cost is not None:
        total = (job.cost_usd or Decimal(0)) + pulled.step_cost
        job.cost_usd = min(total, parse.MAX_COST)
    if pulled.step_final:
        job.result_subtype = "success"
        job.is_error = False


def parse_opencode_models(text: str) -> list[str]:
    """Extract unique `provider/model` identifiers from `opencode models` stdout."""
    seen: set[str] = set()
    models: list[str] = []
    for raw in _ANSI.sub("", text).splitlines():
        token = raw.strip().split()[0] if raw.strip() else ""
        if token and _MODEL_LINE.match(token) and token not in seen:
            seen.add(token)
            models.append(token)
    return models


def format_device_model(model_id: str) -> "CodeOpenCodeModelOut":
    """Turn a computer-reported `provider/model` ID into a structured picker option."""
    from app.features.code_sessions.schemas import CodeOpenCodeModelOut

    provider_id, _, rest = model_id.partition("/")
    provider_key = provider_id.lower()
    provider_label = _PROVIDER_NAMES.get(provider_key) or provider_id
    return CodeOpenCodeModelOut(
        id=model_id,
        label=rest or model_id,
        provider=provider_label,
        source="opencode",
        local=provider_key in LOCAL_PROVIDERS,
    )

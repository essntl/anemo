"""Client for the optional agy-runner container (agy-runner/), which holds the
Antigravity ACP sessions of the "Google AI subscription (Antigravity)" provider.

The worker is the only caller. The runner writes a fresh access token to a volume
the worker mounts read-only; it is re-read on every call, so a runner restart is
picked up automatically. Nothing here ever touches the Google login: that stays
in the runner's own volume (Antigravity Terms §6(a)).
"""

import json
import logging
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import httpx

from app.core.config import get_settings

log = logging.getLogger(__name__)

STATUS_KEY = "agy_runner:status"  # Redis: the runner's health, as last seen by a worker
MODELS_KEY = "agy_runner:models"  # Redis: models from `agy models`, cached by a worker
STATUS_TTL_S = 120
MODELS_TTL_S = 600
LOGIN_COMMAND = "docker compose exec -it agy-runner agy acp --login"
START_COMMAND = "docker compose --profile antigravity up -d"


class RunnerUnavailable(Exception):
    """The runner isn't running or can't be reached."""


# Tests replace this: () -> (base_url, token, transport).
Connection = tuple[str, str, httpx.AsyncBaseTransport | None]
override: Callable[[], Connection] | None = None


def available() -> bool:
    """Whether the runner has started (it writes its token when it does)."""
    return override is not None or Path(get_settings().agy_runner_token_file).is_file()


def _connection() -> Connection:
    if override is not None:
        return override()
    settings = get_settings()
    try:
        token = Path(settings.agy_runner_token_file).read_text().strip()
    except OSError as exc:
        raise RunnerUnavailable(
            f"The agy-runner container is not running. Start it with `{START_COMMAND}`."
        ) from exc
    return settings.agy_runner_url, token, None


async def _stream(path: str, body: dict[str, Any]) -> AsyncIterator[dict[str, Any]]:
    url, token, transport = _connection()
    timeout = httpx.Timeout(connect=10, read=900, write=60, pool=10)
    try:
        async with (
            httpx.AsyncClient(base_url=url, transport=transport, timeout=timeout) as client,
            client.stream(
                "POST", path, json=body, headers={"Authorization": f"Bearer {token}"}
            ) as response,
        ):
            if response.status_code != 200:
                detail = (await response.aread()).decode(errors="replace")[:300]
                raise RunnerUnavailable(f"agy-runner answered {response.status_code}: {detail}")
            async for line in response.aiter_lines():
                if line.strip():
                    yield json.loads(line)
    except httpx.HTTPError as exc:
        raise RunnerUnavailable(f"agy-runner could not be reached: {exc}") from exc


def turn(session_key: str, body: dict[str, Any]) -> AsyncIterator[dict[str, Any]]:
    return _stream(f"/sessions/{session_key}/turn", body)


async def interrupt(session_key: str) -> None:
    url, token, transport = _connection()
    async with httpx.AsyncClient(base_url=url, transport=transport, timeout=40) as client:
        await client.post(
            f"/sessions/{session_key}/interrupt", headers={"Authorization": f"Bearer {token}"}
        )


async def health() -> dict[str, Any]:
    url, _, transport = _connection()
    async with httpx.AsyncClient(base_url=url, transport=transport, timeout=40) as client:
        r = await client.get("/health")
        r.raise_for_status()
        data = r.json()
    return {
        "logged_in": bool(data.get("logged_in")),
        "cli_version": data.get("cli_version"),
        "quota": data.get("quota") if isinstance(data.get("quota"), dict) else None,
    }


async def fetch_models() -> list[dict[str, str]]:
    url, token, transport = _connection()
    async with httpx.AsyncClient(base_url=url, transport=transport, timeout=40) as client:
        r = await client.get("/models", headers={"Authorization": f"Bearer {token}"})
        r.raise_for_status()
        data = r.json()
    items = data.get("models")
    if not isinstance(items, list):
        return []
    return [
        {"model_key": str(m["model_key"]), "display_name": str(m.get("display_name") or "")}
        for m in items
        if isinstance(m, dict) and m.get("model_key")
    ]


async def publish_status() -> None:
    """Called by the worker every few seconds: the app cannot reach agy-runner, so it
    shows what the worker saw last (Settings > Providers & Models)."""
    from app.core.redis import get_redis
    from app.events import bus

    redis = get_redis()
    before = await redis.get(STATUS_KEY)
    if not available():
        if before is not None:
            await redis.delete(STATUS_KEY, MODELS_KEY)
            await bus.publish_global("antigravity.status", {})
        return
    try:
        info = await health()
        status = {"running": True, **info}
    except (RunnerUnavailable, httpx.HTTPError, ValueError):
        status = {"running": False}
    text = json.dumps(status)
    await redis.set(STATUS_KEY, text, ex=STATUS_TTL_S)
    if status.get("running") and status.get("logged_in"):
        try:
            models = await fetch_models()
            if models:
                await redis.set(MODELS_KEY, json.dumps(models), ex=MODELS_TTL_S)
        except (RunnerUnavailable, httpx.HTTPError, ValueError):
            log.debug("agy-runner models not cached", exc_info=True)
    if before is None or (before.decode() if isinstance(before, bytes) else before) != text:
        await bus.publish_global("antigravity.status", {})


async def read_status() -> dict[str, Any]:
    """For the app: signed_in | not_signed_in | not_running, plus CLI version & quota."""
    from app.core.redis import get_redis

    raw = None
    try:
        raw = await get_redis().get(STATUS_KEY)
    except Exception:  # noqa: BLE001 - no Redis: unknown, shown as not running
        log.debug("no agy-runner status", exc_info=True)
    data = json.loads(raw) if raw else {}
    if not data.get("running"):
        state = "not_running"
    elif data.get("logged_in"):
        state = "signed_in"
    else:
        state = "not_signed_in"
    return {
        "state": state,
        "cli_version": data.get("cli_version"),
        "quota": data.get("quota"),
        "login_command": LOGIN_COMMAND,
        "start_command": START_COMMAND,
    }


async def read_cached_models() -> list[dict[str, str]]:
    """Models last discovered by a worker from `agy models`, or [] when unavailable."""
    from app.core.redis import get_redis

    try:
        raw = await get_redis().get(MODELS_KEY)
    except Exception:  # noqa: BLE001
        return []
    if not raw:
        return []
    try:
        data = json.loads(raw)
    except ValueError:
        return []
    return [m for m in data if isinstance(m, dict) and m.get("model_key")]

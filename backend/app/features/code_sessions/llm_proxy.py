"""Job-scoped backend LLM proxy for OpenCode jobs using Anemo Providers.

Plaintext API keys stay strictly inside the Anemo backend (docs/security.md).
When a user starts an OpenCode job with an `anemo/<provider>/<model>` model:
  1. The backend mints a random bearer token, stores its SHA-256 hash in Valkey
     bound to `(provider_id, model_key, protocol)` with a 6-hour TTL, and hands
     only the ephemeral token to the computer (where Desktop/bridge keeps it in
     process env via `{env:ANEMO_OPENCODE_PROXY_KEY}`, never on disk).
  2. OpenCode sends OpenAI-compatible or Anthropic Messages requests to
     `/api/code/llm-proxy/...` with that bearer token.
  3. This proxy validates the token, locks `payload["model"]` to the granted
     model key, loads the encrypted credentials from Postgres, closes the DB
     session, and streams the upstream response back.
  4. When the job ends or is cancelled, `revoke_for_job` deletes the grant
     immediately.
"""

import hashlib
import ipaddress
import json
import logging
import re
import secrets
import time
import uuid
from collections.abc import AsyncIterator, Mapping
from dataclasses import dataclass
from typing import Any, Literal
from urllib.parse import urlparse

import httpx
from fastapi.responses import JSONResponse, Response, StreamingResponse
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.errors import AppError, Forbidden, ServiceUnavailable
from app.core.redis import get_redis
from app.features.code_sessions.schemas import CodeOpenCodeModelOut
from app.features.providers.models import Provider
from app.providers import registry

log = logging.getLogger(__name__)

ANEMO_PREFIX = "anemo/"
GRANT_TTL_S = 6 * 3600
MAX_BODY_BYTES = 20 * 1024 * 1024
DEFAULT_CONTEXT_LIMIT = 128_000
DEFAULT_OUTPUT_LIMIT = 16_384

_GRANT_NS = "code:llm_proxy:"
_JOB_NS = "code:llm_proxy_job:"
_SLUG_RE = re.compile(r"[^a-z0-9._-]+")
_PROXY_TYPES = frozenset({"openai", "anthropic", "openrouter", "google", "openai_compatible"})
_LOCAL_HOSTS = frozenset({"localhost", "host.docker.internal", "127.0.0.1", "::1"})
_PASS_HEADERS = ("retry-after", "x-request-id", "request-id")

ProxyProtocol = Literal["openai", "anthropic"]


class ProxyModelNotFound(AppError):
    status_code = 422
    code = "model_not_found"


class PayloadTooLarge(AppError):
    status_code = 413
    code = "payload_too_large"


@dataclass(frozen=True)
class ResolvedProxyModel:
    provider_id: uuid.UUID
    provider_name: str
    provider_type: str
    model_key: str
    model_id: str  # "<slug>/<model_key>" (used inside OpenCode's `anemo` provider)
    full_id: str  # "anemo/<slug>/<model_key>"
    display_name: str
    protocol: ProxyProtocol
    context_limit: int
    output_limit: int
    vision: bool
    local: bool


@dataclass(frozen=True)
class MintedGrant:
    token: str
    token_hash: str
    resolved: ResolvedProxyModel

    @property
    def command_payload(self) -> dict[str, Any]:
        """Payload passed to the computer inside `code_start` -> `opencode_proxy`."""
        path = (
            "/api/code/llm-proxy/anthropic/v1"
            if self.resolved.protocol == "anthropic"
            else "/api/code/llm-proxy/openai/v1"
        )
        return {
            "protocol": self.resolved.protocol,
            "path": path,
            "token": self.token,
            "model_id": self.resolved.model_id,
            "display_name": self.resolved.display_name,
            "context_limit": self.resolved.context_limit,
            "output_limit": self.resolved.output_limit,
            "vision": self.resolved.vision,
        }


@dataclass(frozen=True)
class ProxyGrant:
    provider_id: uuid.UUID
    model_key: str
    model_id: str
    protocol: ProxyProtocol
    device_id: uuid.UUID
    job_key: str


def is_anemo_model(model: str | None) -> bool:
    return bool(model and model.startswith(ANEMO_PREFIX))


def _allowed_types() -> frozenset[str]:
    return _PROXY_TYPES | {"fake"} if registry.fake_enabled() else _PROXY_TYPES


def _slugify(name: str, fallback: str) -> str:
    slug = _SLUG_RE.sub("-", name.strip().lower()).strip("-._")[:32]
    return slug or fallback


def _is_local_url(url: str | None) -> bool:
    if not url:
        return False
    host = (urlparse(url).hostname or "").lower()
    if not host:
        return False
    if host in _LOCAL_HOSTS or host.endswith(".local"):
        return True
    try:
        addr = ipaddress.ip_address(host)
    except ValueError:
        return False
    return addr.is_private or addr.is_loopback or addr.is_link_local


def _is_local_provider(provider: Provider) -> bool:
    if provider.type != "openai_compatible":
        return False
    effective_url = provider.base_url or registry.PROVIDER_TYPES[provider.type].get("base_url")
    return _is_local_url(effective_url)


def _protocol_for(provider_type: str) -> ProxyProtocol:
    return "anthropic" if provider_type == "anthropic" else "openai"


async def _eligible_models(db: AsyncSession) -> list[ResolvedProxyModel]:
    allowed = _allowed_types()
    providers = list(
        await db.scalars(
            select(Provider)
            .where(Provider.enabled.is_(True), Provider.type.in_(allowed))
            .options(selectinload(Provider.models))
            .order_by(Provider.created_at, Provider.id)
        )
    )
    used_slugs: set[str] = set()
    resolved: list[ResolvedProxyModel] = []
    for provider in providers:
        if registry.is_subscription(provider.type):
            continue
        base_slug = _slugify(provider.name, provider.type)
        slug = base_slug
        suffix = 2
        while slug in used_slugs:
            slug = f"{base_slug[:28]}-{suffix}"
            suffix += 1
        used_slugs.add(slug)
        local = _is_local_provider(provider)
        protocol = _protocol_for(provider.type)
        models = sorted(
            (m for m in provider.models if m.enabled),
            key=lambda m: (m.display_name.lower(), m.model_key),
        )
        for model in models:
            model_id = f"{slug}/{model.model_key}"
            full_id = f"{ANEMO_PREFIX}{model_id}"
            if len(full_id) > 200:
                continue
            caps = model.capabilities if isinstance(model.capabilities, dict) else {}
            resolved.append(
                ResolvedProxyModel(
                    provider_id=provider.id,
                    provider_name=provider.name,
                    provider_type=provider.type,
                    model_key=model.model_key,
                    model_id=model_id,
                    full_id=full_id,
                    display_name=model.display_name or model.model_key,
                    protocol=protocol,
                    context_limit=model.context_window or DEFAULT_CONTEXT_LIMIT,
                    output_limit=model.max_output or DEFAULT_OUTPUT_LIMIT,
                    vision=bool(caps.get("vision", True)),
                    local=local,
                )
            )
    return resolved


async def list_anemo_models(db: AsyncSession) -> list[CodeOpenCodeModelOut]:
    """Enabled non-subscription models from Settings → Providers, ready for OpenCode."""
    return [
        CodeOpenCodeModelOut(
            id=item.full_id,
            label=item.display_name,
            provider=item.provider_name,
            source="anemo",
            local=item.local,
        )
        for item in await _eligible_models(db)
    ]


async def resolve_anemo_model(db: AsyncSession, full_id: str) -> ResolvedProxyModel:
    """Resolve `anemo/<provider>/<model>[#variant]` to an enabled provider and model."""
    base_ref, _, _ = full_id.partition("#")
    for item in await _eligible_models(db):
        if item.full_id == base_ref:
            return item
    raise ProxyModelNotFound(
        f"Anemo provider model “{base_ref}” isn't configured or enabled in Settings → Providers."
    )


# -- ephemeral Valkey grants -----------------------------------------------------------------


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


async def mint_grant(
    resolved: ResolvedProxyModel,
    *,
    device_id: uuid.UUID,
    job_key: str = "",
) -> MintedGrant:
    """Create a short-lived proxy bearer token in Valkey locked to one provider + model."""
    token = secrets.token_urlsafe(32)
    token_hash = _hash_token(token)
    payload = json.dumps(
        {
            "provider_id": str(resolved.provider_id),
            "model_key": resolved.model_key,
            "model_id": resolved.model_id,
            "protocol": resolved.protocol,
            "device_id": str(device_id),
            "job_key": job_key,
        }
    )
    try:
        redis = get_redis()
        await redis.set(f"{_GRANT_NS}{token_hash}", payload, ex=GRANT_TTL_S)
        if job_key:
            await redis.set(f"{_JOB_NS}{device_id}:{job_key}", token_hash, ex=GRANT_TTL_S)
    except (RedisError, OSError) as exc:
        log.warning("failed to store opencode proxy grant", extra={"ctx": {"err": str(exc)}})
        raise ServiceUnavailable(
            "Anemo's live store (Valkey) is unavailable; cannot issue a proxy token."
        ) from exc
    return MintedGrant(token=token, token_hash=token_hash, resolved=resolved)


async def bind_job(grant: MintedGrant, device_id: uuid.UUID, job_key: str) -> None:
    """Associate a minted grant with the computer's returned `job_key` for revocation."""
    try:
        redis = get_redis()
        key = f"{_GRANT_NS}{grant.token_hash}"
        raw = await redis.get(key)
        if raw:
            data = json.loads(raw)
            data["job_key"] = job_key
            await redis.set(key, json.dumps(data), ex=GRANT_TTL_S)
        await redis.set(f"{_JOB_NS}{device_id}:{job_key}", grant.token_hash, ex=GRANT_TTL_S)
    except (RedisError, OSError, ValueError) as exc:
        log.warning(
            "failed to bind opencode proxy grant",
            extra={"ctx": {"device_id": str(device_id), "job_key": job_key, "err": str(exc)}},
        )


async def revoke_hash(token_hash: str) -> None:
    try:
        await get_redis().delete(f"{_GRANT_NS}{token_hash}")
    except (RedisError, OSError):
        pass


async def revoke_for_job(device_id: uuid.UUID, job_key: str) -> None:
    """Revoke any proxy grant belonging to `(device_id, job_key)` immediately."""
    try:
        redis = get_redis()
        job_ref = f"{_JOB_NS}{device_id}:{job_key}"
        token_hash = await redis.get(job_ref)
        if isinstance(token_hash, str) and token_hash:
            await redis.delete(f"{_GRANT_NS}{token_hash}", job_ref)
    except (RedisError, OSError):
        pass


async def validate_token(token: str) -> ProxyGrant | None:
    if not token or len(token) > 256:
        return None
    try:
        raw = await get_redis().get(f"{_GRANT_NS}{_hash_token(token)}")
    except (RedisError, OSError):
        return None
    if not raw:
        return None
    try:
        data = json.loads(raw)
        protocol = data["protocol"]
        if protocol not in ("openai", "anthropic"):
            return None
        return ProxyGrant(
            provider_id=uuid.UUID(data["provider_id"]),
            model_key=str(data["model_key"]),
            model_id=str(data.get("model_id") or data["model_key"]),
            protocol=protocol,
            device_id=uuid.UUID(data["device_id"]),
            job_key=str(data.get("job_key") or ""),
        )
    except (KeyError, TypeError, ValueError):
        return None


# -- upstream forwarding ---------------------------------------------------------------------


def _parse_json_body(raw_body: bytes) -> dict[str, Any]:
    if len(raw_body) > MAX_BODY_BYTES:
        raise PayloadTooLarge("Request payload exceeds proxy limit.")
    try:
        parsed = json.loads(raw_body)
    except ValueError as exc:
        raise AppError("Request body must be valid JSON.") from exc
    if not isinstance(parsed, dict):
        raise AppError("Request body must be a JSON object.")
    return parsed


def _fake_reply_text(payload: dict[str, Any]) -> str:
    messages = payload.get("messages")
    if isinstance(messages, list):
        for msg in reversed(messages):
            if isinstance(msg, dict) and msg.get("role") == "user":
                content = msg.get("content")
                if isinstance(content, str) and content.strip():
                    return f"[fake-proxy:{payload.get('model')}] {content.strip()[:200]}"
    return f"[fake-proxy:{payload.get('model')}] ok"


def _fake_openai_response(payload: dict[str, Any]) -> Response:
    text = _fake_reply_text(payload)
    model = str(payload.get("model") or "fake-model")
    created = int(time.time())
    completion_id = f"chatcmpl-{uuid.uuid4().hex[:16]}"
    usage = {"prompt_tokens": 12, "completion_tokens": 8, "total_tokens": 20}
    if payload.get("stream"):
        chunks = [
            {
                "id": completion_id,
                "object": "chat.completion.chunk",
                "created": created,
                "model": model,
                "choices": [
                    {
                        "index": 0,
                        "delta": {"role": "assistant", "content": text},
                        "finish_reason": None,
                    }
                ],
            },
            {
                "id": completion_id,
                "object": "chat.completion.chunk",
                "created": created,
                "model": model,
                "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                "usage": usage,
            },
        ]

        async def _gen() -> AsyncIterator[bytes]:
            for chunk in chunks:
                yield f"data: {json.dumps(chunk)}\n\n".encode()
            yield b"data: [DONE]\n\n"

        return StreamingResponse(_gen(), media_type="text/event-stream")
    return JSONResponse(
        {
            "id": completion_id,
            "object": "chat.completion",
            "created": created,
            "model": model,
            "choices": [
                {
                    "index": 0,
                    "message": {"role": "assistant", "content": text},
                    "finish_reason": "stop",
                }
            ],
            "usage": usage,
        }
    )


async def _load_provider_config(
    db: AsyncSession, grant: ProxyGrant, expected_protocol: ProxyProtocol
) -> tuple[str, str | None, str | None, dict[str, str]]:
    if grant.protocol != expected_protocol:
        raise Forbidden("Proxy token is not valid for this endpoint.")
    provider = await db.get(Provider, grant.provider_id)
    if provider is None or not provider.enabled or registry.is_subscription(provider.type):
        raise Forbidden("The provider for this job is no longer enabled.")
    if provider.type == "fake" and not registry.fake_enabled():
        raise Forbidden("Fake provider is disabled.")
    cfg = await registry.build_config(db, provider)
    await db.close()
    return cfg.type, cfg.base_url, cfg.api_key, dict(cfg.headers or {})


async def _stream_upstream(url: str, headers: dict[str, str], payload: dict[str, Any]) -> Response:
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise AppError("Provider base URL is invalid.")
    client = httpx.AsyncClient(
        timeout=httpx.Timeout(connect=15.0, read=600.0, write=30.0, pool=15.0)
    )
    try:
        req = client.build_request("POST", url, headers=headers, json=payload)
        upstream = await client.send(req, stream=True)
    except httpx.HTTPError:
        await client.aclose()
        return JSONResponse(
            {"error": {"type": "upstream_error", "message": "Upstream provider unreachable."}},
            status_code=502,
        )

    out_headers = {k: v for k, v in upstream.headers.items() if k.lower() in _PASS_HEADERS}
    media_type = upstream.headers.get("content-type") or (
        "text/event-stream" if payload.get("stream") else "application/json"
    )

    async def _body() -> AsyncIterator[bytes]:
        try:
            async for chunk in upstream.aiter_bytes():
                yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()

    return StreamingResponse(
        _body(), status_code=upstream.status_code, headers=out_headers, media_type=media_type
    )


async def forward_openai_chat(db: AsyncSession, grant: ProxyGrant, raw_body: bytes) -> Response:
    payload = _parse_json_body(raw_body)
    provider_type, base_url, api_key, extra_headers = await _load_provider_config(
        db, grant, "openai"
    )
    payload["model"] = grant.model_key
    if provider_type == "fake":
        return _fake_openai_response(payload)
    if not base_url:
        raise AppError("Provider has no base URL configured.")
    headers: dict[str, str] = {
        "Content-Type": "application/json",
        "Accept": "text/event-stream" if payload.get("stream") else "application/json",
        **extra_headers,
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    return await _stream_upstream(f"{base_url.rstrip('/')}/chat/completions", headers, payload)


async def forward_anthropic_messages(
    db: AsyncSession,
    grant: ProxyGrant,
    raw_body: bytes,
    incoming_headers: Mapping[str, str],
) -> Response:
    payload = _parse_json_body(raw_body)
    _provider_type, base_url, api_key, extra_headers = await _load_provider_config(
        db, grant, "anthropic"
    )
    payload["model"] = grant.model_key
    if not base_url:
        raise AppError("Provider has no base URL configured.")
    headers: dict[str, str] = {
        "Content-Type": "application/json",
        "Accept": "text/event-stream" if payload.get("stream") else "application/json",
        "anthropic-version": incoming_headers.get("anthropic-version") or "2023-06-01",
        **extra_headers,
    }
    beta = incoming_headers.get("anthropic-beta")
    if beta:
        headers["anthropic-beta"] = beta
    if api_key:
        headers["x-api-key"] = api_key
    base = base_url.rstrip("/")
    url = f"{base}/messages" if base.endswith("/v1") else f"{base}/v1/messages"
    return await _stream_upstream(url, headers, payload)

"""Public LLM proxy endpoints for OpenCode jobs running on connected computers.

Mounted directly on `api_router` (no user cookie session); every request must
present an ephemeral, job-scoped bearer token minted in Valkey by `llm_proxy`.
"""

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response

from app.api.deps import Db
from app.core.errors import Forbidden, Unauthorized
from app.features.code_sessions import llm_proxy

router = APIRouter(prefix="/code/llm-proxy", tags=["code-llm-proxy"], include_in_schema=False)


async def _grant(request: Request) -> llm_proxy.ProxyGrant:
    auth = request.headers.get("authorization") or ""
    token = auth[7:].strip() if auth[:7].lower() == "bearer " else ""
    if not token:
        token = (request.headers.get("x-api-key") or "").strip()
    if not token:
        raise Unauthorized("Missing OpenCode proxy token.")
    grant = await llm_proxy.validate_token(token)
    if grant is None:
        raise Unauthorized("Invalid or expired OpenCode proxy token.")
    return grant


@router.get("/openai/v1/models")
@router.get("/openai/models")
async def openai_models(request: Request) -> Response:
    grant = await _grant(request)
    if grant.protocol != "openai":
        raise Forbidden("Proxy token is not valid for this endpoint.")
    return JSONResponse(
        {
            "object": "list",
            "data": [{"id": grant.model_id, "object": "model", "owned_by": "anemo"}],
        }
    )


@router.post("/openai/v1/chat/completions")
@router.post("/openai/chat/completions")
async def openai_chat_completions(request: Request, db: Db) -> Response:
    grant = await _grant(request)
    return await llm_proxy.forward_openai_chat(db, grant, await request.body())


@router.post("/anthropic/v1/messages")
@router.post("/anthropic/messages")
async def anthropic_messages(request: Request, db: Db) -> Response:
    grant = await _grant(request)
    return await llm_proxy.forward_anthropic_messages(
        db, grant, await request.body(), request.headers
    )

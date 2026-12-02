"""Calendar subscriptions and the published feed (docs/specs/35-calendar-subscriptions.md)."""

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field

from app.api.deps import Db
from app.features.calendar import subscriptions as service

router = APIRouter(prefix="/calendar", tags=["calendar"])
public_router = APIRouter(prefix="/public/calendar", tags=["calendar"])

Color = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]


class SubscriptionIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    url: str = Field(min_length=8, max_length=2000)
    color: Color | None = None
    project_id: uuid.UUID | None = None
    busy: bool = True
    refresh_minutes: int = Field(30, ge=15, le=24 * 60)


class SubscriptionPatch(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=100)
    color: Color | None = None
    project_id: uuid.UUID | None = None
    busy: bool | None = None
    enabled: bool | None = None
    refresh_minutes: int | None = Field(None, ge=15, le=24 * 60)


class SubscriptionOut(BaseModel):
    id: uuid.UUID
    name: str
    host: str
    color: str | None
    project_id: uuid.UUID | None
    busy: bool
    enabled: bool
    refresh_minutes: int
    fetched_at: datetime | None
    next_fetch_at: datetime | None
    failures: int
    last_error: str | None
    event_count: int


class FeedOut(BaseModel):
    active: bool
    # Only right after it was made: the address isn't kept (only a hash of its token).
    url: str | None = None


def _out(sub: object) -> SubscriptionOut:
    return SubscriptionOut.model_validate(sub, from_attributes=True)


@router.get("/subscriptions", response_model=list[SubscriptionOut])
async def list_subscriptions(db: Db) -> list[SubscriptionOut]:
    return [_out(s) for s in await service.list_all(db)]


@router.post("/subscriptions", response_model=SubscriptionOut, status_code=201)
async def add_subscription(body: SubscriptionIn, db: Db) -> SubscriptionOut:
    sub = await service.create(db, **body.model_dump())
    return _out(sub)


@router.patch("/subscriptions/{sub_id}", response_model=SubscriptionOut)
async def change_subscription(
    sub_id: uuid.UUID, body: SubscriptionPatch, db: Db
) -> SubscriptionOut:
    sub = await service.get(db, sub_id)
    await service.update(db, sub, **body.model_dump(exclude_unset=True))
    return _out(sub)


@router.post("/subscriptions/{sub_id}/refresh", response_model=SubscriptionOut)
async def refresh_subscription(sub_id: uuid.UUID, db: Db) -> SubscriptionOut:
    sub = await service.get(db, sub_id)
    await service.refresh_soon(db, sub)
    return _out(sub)


@router.delete("/subscriptions/{sub_id}", status_code=204)
async def delete_subscription(sub_id: uuid.UUID, db: Db) -> None:
    await service.remove(db, await service.get(db, sub_id))


@router.get("/feed", response_model=FeedOut)
async def feed(db: Db) -> FeedOut:
    return FeedOut(active=await service.feed_exists(db))


@router.post("/feed", response_model=FeedOut)
async def new_feed(request: Request, db: Db) -> FeedOut:
    token = await service.new_feed(db)
    # As the browser sees this server (its Origin), so the address works behind a proxy
    # that ends TLS; without one, as this request came in.
    origin = request.headers.get("origin")
    path = request.app.url_path_for("calendar_feed_ics", token=token)
    url = f"{origin}{path}" if origin else str(request.url_for("calendar_feed_ics", token=token))
    return FeedOut(active=True, url=url)


@router.delete("/feed", status_code=204)
async def stop_feed(db: Db) -> None:
    await service.stop_feed(db)


@public_router.get("/{token}.ics", name="calendar_feed_ics", response_class=Response)
async def calendar_feed_ics(token: str, db: Db) -> Response:
    body = await service.feed_ics(db, token)
    return Response(
        body,
        media_type="text/calendar; charset=utf-8",
        headers={"Cache-Control": "private, max-age=300"},
    )

"""Starting, following up and cancelling Claude Code jobs, and what a computer offers
(docs/specs/code-sessions.md §12.2; device-contracts.md §7.4). Used by the router and by
the agent tools (tools/builtin/code.py) alike.

Every command goes to the computer through the relay (`device.command` actions
`code_projects`, `code_start`, `code_cancel`; the git reads are in git.py). A computer
must be a trusted one, online with a fresh offer, and offer what the action needs: `code`
(sharing) for the projects, `code_start` ("Let Anemo start Claude Code jobs") for
starting and cancelling.
"""

import logging
import re
import uuid
from dataclasses import asdict, dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError, Conflict, Forbidden, NotFound
from app.features.code_sessions import images, ingest, llm_proxy, resume, service
from app.features.code_sessions.models import STATES, TERMINAL, CodeEngine, CodeJob, State
from app.features.code_sessions.schemas import (
    CodeDeviceOut,
    CodeJobOut,
    CodeProjectOut,
    CodeProjectsOut,
    CodeRemoteOut,
    github_repo,
)
from app.features.devices import relay
from app.features.devices.models import Device
from app.features.settings import service as settings_service
from app.features.settings.sections import CodeSettings

log = logging.getLogger(__name__)

# How long the relay waits for each answer. A start answers within seconds: the computer
# clones a project, when it must, after answering (§12.5).
PROJECTS_TIMEOUT_S = 45.0
START_TIMEOUT_S = 60.0
CANCEL_TIMEOUT_S = 30.0

MAX_LISTED = 500
MAX_TEXT = 1000
JOB_KEY = re.compile(r"^\d{8}-\d{6}-[A-Za-z0-9]{4}$")


class DeviceOffline(Conflict):
    code = "device_offline"


class CodeStartOff(Conflict):
    code = "code_start_off"


class DeviceNotTrusted(Forbidden):
    code = "device_not_trusted"


class JobRunning(Conflict):
    code = "job_running"


class NoSession(Conflict):
    code = "no_session"


class DeviceFailed(AppError):
    status_code = 422
    code = "device_failed"


class DeviceRefused(Forbidden):
    code = "device_refused"


class DeviceBusy(Conflict):
    code = "device_busy"


class ImagesUnsupported(Conflict):
    code = "images_unsupported"


class OptionsUnsupported(Conflict):
    code = "options_unsupported"


class EngineUnsupported(Conflict):
    code = "engine_unsupported"


class DeviceUnauthenticated(Conflict):
    """git or gh on the computer isn't signed in to the remote it had to reach."""

    code = "device_unauthenticated"


# -- the computer ----------------------------------------------------------------------------


async def devices(db: AsyncSession) -> list[CodeDeviceOut]:
    """The trusted computers, with whether each is online and shares / starts jobs."""
    ids = list(
        await db.scalars(
            select(Device.id)
            .where(Device.kind == "computer", Device.trust == "trusted")
            .order_by(Device.name)
        )
    )
    found = await service.devices_out(db, ids)
    return [found[i] for i in ids if i in found]


async def checked_computer(
    db: AsyncSession, device_id: uuid.UUID, *, need: service.Need
) -> tuple[Device, relay.Offer]:
    """The device, checked for an action that needs `need` (service.can)."""
    device = await db.get(Device, device_id)
    if device is None or device.kind != "computer":
        raise NotFound("Computer not found")
    if device.trust != "trusted":
        raise DeviceNotTrusted(
            f"“{device.name}” is a watched computer: Claude Code jobs need a trusted one."
        )
    offer = await relay.online(device.id)
    if offer is None:
        raise DeviceOffline(f"“{device.name}” isn't connected to Anemo right now.")
    if not service.can(offer, need):
        if not offer.code:
            why = "“Share Claude Code jobs with Anemo” is off"
        elif not offer.code_start:
            why = "“Let Anemo start Claude Code jobs” is off"
        else:
            why = "control is off or paused (Allow control)"
        raise CodeStartOff(f"On “{device.name}”, {why} in Anemo Desktop.")
    return device, offer


async def send_command(
    device: Device, action: str, fields: dict[str, Any], timeout_s: float
) -> dict:
    try:
        return await relay.send(device.id, action, fields, timeout_s=timeout_s)
    except relay.Busy as exc:
        raise DeviceBusy(
            f"“{device.name}” is busy with another command. Try again in a moment."
        ) from exc
    except relay.Unavailable as exc:
        raise DeviceOffline(str(exc) or f"“{device.name}” didn't answer.") from exc
    except (relay.Refused, relay.Stopped) as exc:
        raise DeviceRefused(str(exc) or f"“{device.name}” refused.") from exc
    except relay.Missing as exc:
        raise NotFound(str(exc) or f"“{device.name}” doesn't have that.") from exc
    except relay.Unauthenticated as exc:
        raise DeviceUnauthenticated(
            str(exc) or f"“{device.name}” isn't signed in to GitHub (gh auth login)."
        ) from exc
    except relay.ActionFailed as exc:
        raise DeviceFailed(str(exc) or f"“{device.name}” couldn't do that.") from exc


def _text(value: Any, limit: int = MAX_TEXT) -> str:
    return str(value)[:limit] if value is not None else ""


async def projects(
    db: AsyncSession, device_id: uuid.UUID, *, local_only: bool = False
) -> CodeProjectsOut:
    """The computer's projects and the owner's GitHub repositories not cloned there.
    `local_only`: the projects folder only (Anemo Desktop 1.5.0 then skips `gh repo
    list`; an older one lists the repositories anyway, and they are left out here)."""
    device, _ = await checked_computer(db, device_id, need="share")
    fields = {"local_only": True} if local_only else {}
    state = await send_command(device, "code_projects", fields, PROJECTS_TIMEOUT_S)
    local = [p for p in state.get("projects") or [] if isinstance(p, dict) and p.get("name")]
    remote = [
        r
        for r in ([] if local_only else state.get("remote") or [])
        if isinstance(r, dict) and r.get("name")
    ]
    note = state.get("note")
    return CodeProjectsOut(
        projects=[
            CodeProjectOut(
                name=_text(p["name"], 200),
                dir=_text(p.get("dir")),
                remote=_text(p["remote"]) if p.get("remote") else None,
                repo=github_repo(_text(p.get("remote"))),
            )
            for p in local[:MAX_LISTED]
        ],
        remote=[
            CodeRemoteOut(
                name=_text(r["name"], 200),
                url=_text(r.get("url")),
                repo=github_repo(_text(r.get("url"))),
            )
            for r in remote[:MAX_LISTED]
        ],
        note=_text(note) if note else None,
    )


# -- starting --------------------------------------------------------------------------------

OPTION_KEYS = ("model", "effort", "subagent_model")


@dataclass(frozen=True)
class Options:
    """What a job runs with (docs/specs/45-code-commands.md §3). None: not given (the
    thread's last job's, for a follow-up, else the computer's default from Settings →
    Code); "": Claude Code's own default."""

    model: str | None = None
    effort: str | None = None
    subagent_model: str | None = None

    def given(self) -> bool:
        return any(v is not None for v in (self.model, self.effort, self.subagent_model))

    def over(self, base: "Options") -> "Options":
        """These, with what isn't given taken from `base`."""
        return Options(
            model=self.model if self.model is not None else base.model,
            effort=self.effort if self.effort is not None else base.effort,
            subagent_model=(
                self.subagent_model if self.subagent_model is not None else base.subagent_model
            ),
        )

    def as_json(self) -> dict[str, str]:
        return {k: v for k, v in asdict(self).items() if v is not None}

    @classmethod
    def of(cls, raw: object) -> "Options":
        """Options kept as JSON (as_json); anything else is left out."""
        if not isinstance(raw, dict):
            return cls()
        return cls(**{k: v for k, v in raw.items() if k in OPTION_KEYS and isinstance(v, str)})


async def computer_defaults(
    db: AsyncSession, device_id: uuid.UUID, engine: CodeEngine = "claude"
) -> Options:
    """The computer's defaults for jobs (Settings → Code); one not set is ""."""
    code = await settings_service.get_section(db, CodeSettings, "code")
    if engine == "antigravity":
        table = code.agy_defaults
    elif engine == "opencode":
        table = code.opencode_defaults
    else:
        table = code.defaults
    found = table.get(str(device_id))
    if found is None:
        return Options(model="", effort="", subagent_model="")
    return Options(
        model=found.model,
        effort=found.effort,
        subagent_model="" if engine != "claude" else found.subagent_model,
    )


def _checked_options(
    device: Device,
    offer: relay.Offer,
    wanted: Options,
    asked: Options,
    engine: CodeEngine = "claude",
) -> Options:
    """`wanted` as the computer can take it: effort and the sub-agent model need Anemo
    Desktop 1.11.0 (`code.options`); Antigravity and OpenCode have no sub-agent model."""
    if engine in ("antigravity", "opencode"):
        if asked.subagent_model:
            label = "OpenCode" if engine == "opencode" else "Antigravity"
            raise OptionsUnsupported(f"{label} jobs do not support a separate sub-agent model.")
        wanted = Options(model=wanted.model, effort=wanted.effort, subagent_model="")
    if "code.options" in offer.capabilities:
        return wanted
    if asked.effort or asked.subagent_model:
        raise OptionsUnsupported(
            f"Anemo Desktop on “{device.name}” can't set effort or the sub-agent model yet: "
            "update it to 1.11.0 or later, or start the job without them."
        )
    return Options(model=wanted.model)


def check_engine(device: Device, offer: relay.Offer, engine: CodeEngine) -> None:
    """Verify the computer supports `engine` (Desktop version capability + CLI on PATH)."""
    if engine == "claude":
        if "code.engines" in offer.capabilities and "claude" not in offer.code_engines:
            raise EngineUnsupported(f"Claude Code (claude) isn't installed on “{device.name}”.")
        return
    if engine == "opencode":
        if "code.opencode" not in offer.capabilities:
            raise EngineUnsupported(
                f"Anemo Desktop on “{device.name}” can't run OpenCode jobs yet: "
                "update it to 1.13.0 or later."
            )
        if "opencode" not in offer.code_engines:
            raise EngineUnsupported(f"OpenCode CLI (opencode) isn't installed on “{device.name}”.")
        return
    if "code.engines" not in offer.capabilities:
        raise EngineUnsupported(
            f"Anemo Desktop on “{device.name}” can't run Antigravity jobs yet: "
            "update it to 1.12.0 or later."
        )
    if "antigravity" not in offer.code_engines:
        raise EngineUnsupported(f"Antigravity CLI (agy) isn't installed on “{device.name}”.")


async def default_engine(db: AsyncSession) -> CodeEngine:
    code = await settings_service.get_section(db, CodeSettings, "code")
    if code.engine in ("claude", "antigravity", "opencode"):
        return code.engine
    return "claude"


async def start_job(
    db: AsyncSession,
    *,
    device_id: uuid.UUID,
    project: str,
    prompt: str,
    engine: CodeEngine | None = None,
    new: bool = False,
    resume_session: str | None = None,
    model: str | None = None,
    max_turns: int | None = None,
    conversation_id: uuid.UUID | None = None,
    run_id: uuid.UUID | None = None,
    follow_job_id: str | None = None,
    image_ids: list[uuid.UUID] | None = None,
    effort: str | None = None,
    subagent_model: str | None = None,
    inherited: Options | None = None,
) -> CodeJobOut:
    """Start a job on the computer and make its row at once (running, with the chat and
    run that started it)."""
    device, offer = await checked_computer(db, device_id, need="start")
    ready = await images.ready(db, image_ids or [])
    if ready and not offer.code_images:
        raise ImagesUnsupported(
            f"Anemo Desktop on “{device.name}” can't take images yet: update it to 1.3.0 "
            "or later, or send the message without them."
        )
    resumed_engine: CodeEngine | None = None
    if follow_job_id is None and resume_session:
        resumed = (
            await db.execute(
                select(
                    CodeJob.job_key,
                    CodeJob.model,
                    CodeJob.effort,
                    CodeJob.subagent_model,
                    CodeJob.engine,
                )
                .where(CodeJob.device_id == device.id, CodeJob.session_id == resume_session)
                .order_by(CodeJob.started_at.desc(), CodeJob.id.desc())
                .limit(1)
            )
        ).first()
        if resumed is not None:
            follow_job_id = resumed.job_key
            resumed_engine = resumed.engine
            if inherited is None:
                inherited = Options(
                    model=resumed.model if resumed.engine == "opencode" else None,
                    effort=resumed.effort,
                    subagent_model=resumed.subagent_model,
                )
    chosen: CodeEngine = engine or resumed_engine or await default_engine(db)
    check_engine(device, offer, chosen)
    asked = Options(model=model, effort=effort, subagent_model=subagent_model)
    base = (inherited or Options()).over(await computer_defaults(db, device.id, chosen))
    options = _checked_options(device, offer, asked.over(base), asked, chosen)
    fields: dict[str, Any] = {
        "project": project,
        "prompt": prompt,
        "new": new,
        "resume_session": resume_session,
        "model": options.model or None,
        "max_turns": None if chosen in ("antigravity", "opencode") else max_turns,
    }
    if chosen != "claude":
        fields["engine"] = chosen
    if options.effort:
        fields["effort"] = options.effort
    if options.subagent_model and chosen == "claude":
        fields["subagent_model"] = options.subagent_model
    if follow_job_id is not None:
        fields["follow_job_id"] = follow_job_id
    if ready:
        fields["images"] = [image.command() for image in ready]
    if offer.code_input and chosen == "claude":
        # Live messages while running (§15) are Claude Code only.
        fields["input"] = True
    proxy_grant: llm_proxy.MintedGrant | None = None
    if chosen == "opencode" and llm_proxy.is_anemo_model(options.model):
        assert options.model is not None
        resolved = await llm_proxy.resolve_anemo_model(db, options.model)
        proxy_grant = await llm_proxy.mint_grant(resolved, device_id=device.id)
        fields["opencode_proxy"] = proxy_grant.command_payload
    await db.close()  # nothing is held while the computer answers
    try:
        state = await send_command(device, "code_start", fields, START_TIMEOUT_S)
    except Exception:
        if proxy_grant is not None:
            await llm_proxy.revoke_hash(proxy_grant.token_hash)
        raise
    job_key = state.get("job_id")
    if not isinstance(job_key, str) or not JOB_KEY.match(job_key):
        if proxy_grant is not None:
            await llm_proxy.revoke_hash(proxy_grant.token_hash)
        raise DeviceFailed(f"“{device.name}” started the job, but its answer could not be read.")
    if proxy_grant is not None:
        await llm_proxy.bind_job(proxy_grant, device.id, job_key)
    job = await ingest.started(
        device.id,
        ingest.Started(
            job_key=job_key,
            engine=chosen,
            dir=_text(state.get("dir")) or "",
            project=_text(state.get("project"), 200) or project,
            prompt=prompt,
            resume_session=resume_session,
            model=options.model or None,
            effort=options.effort or None,
            subagent_model=options.subagent_model or None,
            conversation_id=conversation_id,
            run_id=run_id,
            images=[image.ref() for image in ready],
        ),
    )
    log.info(
        "code job started",
        extra={"ctx": {"device_id": str(device.id), "job_id": str(job.id), "engine": chosen}},
    )
    shaped = await service.one_out(db, job.id)
    if shaped is None:
        raise NotFound("Code job not found")
    return shaped


async def last_of_thread(db: AsyncSession, job: CodeJob) -> CodeJob:
    jobs = await service.thread(db, job)
    return jobs[-1] if jobs else job


async def follow_up(
    db: AsyncSession,
    job_id: uuid.UUID,
    *,
    prompt: str,
    model: str | None = None,
    max_turns: int | None = None,
    conversation_id: uuid.UUID | None = None,
    run_id: uuid.UUID | None = None,
    image_ids: list[uuid.UUID] | None = None,
    effort: str | None = None,
    subagent_model: str | None = None,
) -> CodeJobOut:
    """Resume the session of the thread's last job, in its project on its computer."""
    last = await last_of_thread(db, await service.get(db, job_id))
    if last.state not in TERMINAL:
        raise JobRunning("The thread's last job is still running.")
    if resume.cancel(last, "You continued the thread yourself."):
        await db.commit()  # an auto continue (§16) that waited is no longer wanted
    if not last.session_id:
        raise NoSession("The thread's last job has no session to resume.")
    return await start_job(
        db,
        device_id=last.device_id,
        project=last.project,
        prompt=prompt,
        engine=last.engine,
        resume_session=last.session_id,
        model=model,
        max_turns=max_turns,
        conversation_id=conversation_id,
        run_id=run_id,
        follow_job_id=last.job_key,
        image_ids=image_ids,
        effort=effort,
        subagent_model=subagent_model,
        inherited=Options(
            model=last.model if last.engine == "opencode" else None,
            effort=last.effort,
            subagent_model=last.subagent_model,
        ),
    )


# -- cancelling ------------------------------------------------------------------------------


async def cancel_job(db: AsyncSession, job_id: uuid.UUID) -> CodeJobOut:
    """Cancel a running job. One that has ended is returned as it is."""
    job = await service.get(db, job_id)
    if resume.cancel(job, "The job was cancelled."):
        await db.commit()  # a cancel also stops a continue that waits (§16)
        await ingest.publish_job(job.id)
    if job.state not in TERMINAL:
        if job.engine == "opencode":
            await llm_proxy.revoke_for_job(job.device_id, job.job_key)
        device, _ = await checked_computer(db, job.device_id, need="cancel")
        await db.close()
        state = await send_command(device, "code_cancel", {"job_id": job.job_key}, CANCEL_TIMEOUT_S)
        answered = state.get("state")
        if answered in STATES:
            answered_state: State = answered
            await ingest.answered_state(job.id, answered_state)
    shaped = await service.one_out(db, job.id)
    if shaped is None:
        raise NotFound("Claude Code job not found")
    return shaped

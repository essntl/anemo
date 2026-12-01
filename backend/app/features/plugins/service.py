"""Plugins: installing, reviewing, approving, switching and removing them
(docs/specs/CONTRACTS-plugins.md §5, docs/specs/12-plugins.md).

    install_files()      a new plugin (needs review) or a new pending version of one
    save_pending_files() an assistant's change: replaces the pending version
    approve()            the user approves the version they reviewed (by its hash)
    reject()             the user discards a pending version
    set_enabled()        the plugin's switch (its scripts, automations, MCP servers too)
    uninstall()          keep or remove what it created
    detail(), diff(), data_summary(), contributions(), frame_bundle() for the page

Nothing a version contains runs or shows until it is approved. An update is stored as
pending while the approved version keeps running. Every file is checked against its
recorded hash when it is served or registered; a mismatch stops the plugin (`error`).

The functions that complete a user's action commit it (approve, reject, set_enabled,
uninstall); the building blocks the assistant's tools use (install_files,
save_pending_files, link_chat) don't, as their docstrings say.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from app.features.plugins import package, permissions
from app.features.plugins.contributions import MEDIA_TYPES as MEDIA_TYPES
from app.features.plugins.contributions import contributions as contributions
from app.features.plugins.contributions import file_content as file_content
from app.features.plugins.contributions import frame_bundle as frame_bundle
from app.features.plugins.contributions import island_activities as island_activities
from app.features.plugins.install import applies_without_review as applies_without_review
from app.features.plugins.install import approve as approve
from app.features.plugins.install import check_install as check_install
from app.features.plugins.install import fences_in_use as fences_in_use
from app.features.plugins.install import install_bundled as install_bundled
from app.features.plugins.install import install_files as install_files
from app.features.plugins.install import install_git as install_git
from app.features.plugins.install import install_zip as install_zip
from app.features.plugins.install import link_chat as link_chat
from app.features.plugins.install import reject as reject
from app.features.plugins.install import save_pending_files as save_pending_files
from app.features.plugins.install import set_enabled as set_enabled
from app.features.plugins.lookups import approved_of, version_files, version_row, versions_of

# Others import these from here (`X as X` marks a re-export).
from app.features.plugins.lookups import detail as detail
from app.features.plugins.lookups import get_plugin as get_plugin
from app.features.plugins.lookups import list_out as list_out
from app.features.plugins.lookups import list_plugins as list_plugins
from app.features.plugins.lookups import pending_of as pending_of
from app.features.plugins.lookups import plugin_out as plugin_out
from app.features.plugins.lookups import status_of as status_of
from app.features.plugins.models import (
    Plugin,
    PluginVersion,
)
from app.features.plugins.schemas import (
    DiffFileOut,
    ManifestDiffOut,
    PermissionDiffOut,
    PluginDiffOut,
)
from app.features.plugins.secrets_oauth import clear_secret as clear_secret
from app.features.plugins.secrets_oauth import oauth_disconnect as oauth_disconnect
from app.features.plugins.secrets_oauth import oauth_finish as oauth_finish
from app.features.plugins.secrets_oauth import oauth_start as oauth_start
from app.features.plugins.secrets_oauth import rotate_webhook_secret as rotate_webhook_secret
from app.features.plugins.secrets_oauth import secrets_out as secrets_out
from app.features.plugins.secrets_oauth import set_secret as set_secret
from app.features.plugins.secrets_oauth import webhooks as webhooks
from app.features.plugins.uninstall import data_summary as data_summary
from app.features.plugins.uninstall import uninstall as uninstall

# -- diff ------------------------------------------------------------------------------------


def _text_of(data: bytes | None, path: str) -> str | None:
    if data is None or not path.lower().endswith(package.TEXT_TYPES):
        return None
    return data.decode("utf-8", errors="replace")


async def diff(
    db: AsyncSession, plugin: Plugin, version: str, against: str | None = None
) -> PluginDiffOut:
    """A version against another (default: the approved one; nothing approved: every
    file is "added"): the manifest, the permissions added/removed/kept, every file."""
    to = await version_row(db, plugin, version)
    if against is not None:
        base: PluginVersion | None = await version_row(db, plugin, against)
    else:
        base = approved_of(await versions_of(db, plugin))
        if base is not None and base.id == to.id:
            base = None
    new_files = await version_files(db, plugin, to.version)
    old_files = await version_files(db, plugin, base.version) if base is not None else {}
    before_perms = set(base.manifest.get("permissions", [])) if base else set()
    after_perms = set(to.manifest.get("permissions", []))
    files: list[DiffFileOut] = []
    for path in sorted(set(new_files) | set(old_files)):
        old, new = old_files.get(path), new_files.get(path)
        if old is None:
            status = "added"
        elif new is None:
            status = "removed"
        else:
            status = "same" if old == new else "changed"
        text = path.lower().endswith(package.TEXT_TYPES)
        files.append(
            DiffFileOut(
                path=path,
                status=status,  # type: ignore[arg-type]
                before=_text_of(old, path) if text else None,
                after=_text_of(new, path) if text else None,
                sha256=None if text else package.sha256(new if new is not None else old or b""),
            )
        )
    info = permissions.permission_info
    return PluginDiffOut(
        from_=base.version if base else None,
        to=to.version,
        manifest=ManifestDiffOut(before=base.manifest if base else None, after=to.manifest),
        permissions=PermissionDiffOut(
            added=[info(p) for p in sorted(after_perms - before_perms)],
            removed=[info(p) for p in sorted(before_perms - after_perms)],
            kept=[info(p) for p in sorted(after_perms & before_perms)],
        ),
        files=files,
    )

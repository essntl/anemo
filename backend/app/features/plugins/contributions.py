"""What the app shows from installed plugins (features/plugins/service.py): their
contributions, Island activities, frame bundles and files."""

import base64
import posixpath
from html.parser import HTMLParser

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import NotFound
from app.features.plugins import gate, island, package, store
from app.features.plugins.calls import CallError
from app.features.plugins.install import running_plugins, stop_plugin
from app.features.plugins.lookups import plugin_icon_url, version_row
from app.features.plugins.manifest import (
    UiItem,
    WidgetSizes,
    load,
)
from app.features.plugins.models import (
    Plugin,
)
from app.features.plugins.schemas import (
    ContributedCommandOut,
    ContributedFenceOut,
    ContributedTemplateOut,
    ContributedThemeOut,
    ContributedUiOut,
    FrameFileOut,
    FramePictureOut,
    IslandActivityOut,
    IslandStateOut,
    PluginContributionsOut,
    PluginFrameBundleOut,
    PluginIslandOut,
    WidgetSizesOut,
)

# -- what the page shows ---------------------------------------------------------------------


async def contributions(db: AsyncSession) -> PluginContributionsOut:
    """What the slots render: the enabled plugins' approved versions only, nothing while
    the kill switch is on."""
    if await gate.kill_switch_on(db):
        return PluginContributionsOut(
            ui=[], commands=[], fences=[], themes=[], templates=[], disabled_all=True
        )
    out = PluginContributionsOut(
        ui=[], commands=[], fences=[], themes=[], templates=[], disabled_all=False
    )
    for plugin, version in await running_plugins(db):
        manifest = load(version.manifest)
        icon_url = plugin_icon_url(plugin, version, version.manifest)
        for ui in manifest.contributes.ui:
            out.ui.append(
                ContributedUiOut(
                    plugin=plugin.plugin_id,
                    plugin_name=manifest.name,
                    version=version.version,
                    icon_url=icon_url,
                    id=ui.id,
                    slot=ui.slot,
                    objects=list(ui.objects) if ui.objects else None,
                    title=ui.title,
                    icon=ui.icon,
                    entry=ui.entry,
                    height=ui.height,
                    fence=ui.fence,
                    permissions=list(manifest.permissions),
                    sizes=_sizes(ui),
                )
            )
            if ui.fence:
                out.fences.append(
                    ContributedFenceOut(plugin=plugin.plugin_id, fence=ui.fence, ui=ui.id)
                )
        for command in manifest.contributes.commands:
            out.commands.append(
                ContributedCommandOut(
                    plugin=plugin.plugin_id,
                    plugin_name=manifest.name,
                    version=version.version,
                    id=command.id,
                    title=command.title,
                    icon=command.icon,
                    keywords=list(command.keywords),
                    action=command.action.model_dump(mode="json", by_alias=True),
                )
            )
        for theme in manifest.contributes.themes:
            out.themes.append(
                ContributedThemeOut(
                    plugin=plugin.plugin_id,
                    id=theme.id,
                    name=theme.name,
                    appearance=theme.appearance.model_dump(
                        mode="json", by_alias=True, exclude_none=True
                    ),
                )
            )
        for template in manifest.contributes.templates:
            out.templates.append(
                ContributedTemplateOut(
                    plugin=plugin.plugin_id,
                    id=template.id,
                    kind=template.kind,
                    title=template.title,
                )
            )
    return out


async def island_activities(db: AsyncSession) -> PluginIslandOut:
    """The Island states of the enabled plugins with an island UI (none with the kill
    switch on), for a tab that just opened; later changes come as `plugin.island` events."""
    if await gate.kill_switch_on(db):
        return PluginIslandOut(activities=[])
    out: list[IslandActivityOut] = []
    for plugin, version in await running_plugins(db):
        ui = next(
            (
                u
                for u in version.manifest.get("contributes", {}).get("ui", [])
                if u["slot"] == "island"
            ),
            None,
        )
        state = await island.state_of(plugin.plugin_id) if ui else None
        if ui is not None and state is not None:
            out.append(
                IslandActivityOut(
                    plugin=plugin.plugin_id,
                    ui=ui["id"],
                    state=IslandStateOut.model_validate(state.model_dump()),
                )
            )
    return PluginIslandOut(activities=out)


def _sizes(ui: UiItem) -> WidgetSizesOut | None:
    if ui.slot != "home.widget":
        return None
    sizes = ui.sizes or WidgetSizes()
    return WidgetSizesOut(min=sizes.min, default=sizes.default, max=sizes.max)


class _References(HTMLParser):
    """The scripts and stylesheets an entry's HTML names, in order."""

    def __init__(self) -> None:
        super().__init__()
        self.scripts: list[str] = []
        self.styles: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = {k.lower(): v or "" for k, v in attrs}
        if tag == "script" and values.get("src"):
            self.scripts.append(values["src"])
        if tag == "link" and "stylesheet" in values.get("rel", "").lower() and values.get("href"):
            self.styles.append(values["href"])


def _package_path(entry: str, reference: str) -> str | None:
    """A reference relative to the entry, as a package path (None: not a package file,
    e.g. https://...: the frame can't load it anyway)."""
    if ":" in reference or reference.startswith("//"):
        return None
    reference = reference.split("?", 1)[0].split("#", 1)[0]
    joined = posixpath.normpath(posixpath.join(posixpath.dirname(entry), reference.lstrip("/")))
    return None if joined.startswith("..") else joined


async def frame_bundle(
    db: AsyncSession, plugin: Plugin, version: str, ui_id: str
) -> PluginFrameBundleOut:
    """What the host hands a frame (§6.1): the entry's HTML, the scripts and styles it
    names (in order) followed by the version's other .js/.mjs files (for module imports),
    all checked against their hashes. The approved version of an enabled plugin, or a
    version under review (a preview)."""
    if await gate.kill_switch_on(db):
        raise CallError("unavailable", gate.KILL_SWITCH_ON)
    row = await version_row(db, plugin, version)
    if row.status == "rejected":
        raise NotFound("A rejected version's files are deleted", code="plugin_version_not_found")
    if row.status in ("approved", "superseded"):
        # A preview is of a version under review; what was approved runs only when on.
        if row.status != "approved" or not plugin.enabled or plugin.error:
            raise CallError("unavailable", f"The plugin {plugin.name} is switched off.")
    ui = next(
        (u for u in row.manifest.get("contributes", {}).get("ui", []) if u["id"] == ui_id), None
    )
    if ui is None or not ui.get("entry"):
        raise NotFound(f"The plugin has no UI “{ui_id}”", code="plugin_ui_not_found")
    try:
        html = store.read_file(plugin.plugin_id, row.hash, ui["entry"], row.files).decode("utf-8")
        parser = _References()
        parser.feed(html)

        def files_for_paths(paths: list[str]) -> list[FrameFileOut]:
            out: list[FrameFileOut] = []
            for path in paths:
                data = store.read_file(plugin.plugin_id, row.hash, path, row.files)
                out.append(FrameFileOut(path=path, text=data.decode("utf-8")))
            return out

        def files_for(references: list[str]) -> list[FrameFileOut]:
            paths: list[str] = []
            for reference in references:
                path = _package_path(ui["entry"], reference)
                if path is not None and path in row.files and path not in paths:
                    paths.append(path)
            return files_for_paths(paths)

        scripts, styles = files_for(parser.scripts), files_for(parser.styles)
        # Then every other script of the version: module scripts import them ("./util.js"),
        # and the bootstrap resolves those imports against the bundle. It only runs the
        # scripts the HTML names, so the extra ones are just there to be imported.
        named = {script.path for script in scripts}
        others = sorted(
            path
            for path in row.files
            if path not in named and posixpath.splitext(path.lower())[1] in (".js", ".mjs")
        )
        scripts += files_for_paths(others)
        pictures = [
            FramePictureOut(
                path=path,
                data_url=f"data:{MEDIA_TYPES[posixpath.splitext(path.lower())[1]]};base64,"
                + base64.b64encode(
                    store.read_file(plugin.plugin_id, row.hash, path, row.files)
                ).decode(),
            )
            for path in sorted(row.files)
            if path.lower().endswith(package.PICTURE_TYPES)
        ]
    except store.FilesChanged as exc:
        if row.status == "approved":
            await stop_plugin(db, plugin, exc.message)
        raise
    return PluginFrameBundleOut(
        entry=ui["entry"],
        html=html,
        scripts=scripts,
        styles=styles,
        hash=row.hash,
        pictures=pictures,
    )


MEDIA_TYPES = {
    ".png": "image/png",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".woff2": "font/woff2",
}


async def file_content(
    db: AsyncSession, plugin: Plugin, version: str, path: str
) -> tuple[bytes, str, str]:
    """One file of a version for the host and the code view: (content, media type,
    sha256). A file that no longer matches its hash stops an approved plugin."""
    row = await version_row(db, plugin, version)
    if row.status == "rejected":
        raise NotFound("A rejected version's files are deleted", code="plugin_version_not_found")
    try:
        data = store.read_file(plugin.plugin_id, row.hash, path, row.files)
    except store.FilesChanged as exc:
        if row.status == "approved":
            await stop_plugin(db, plugin, exc.message)
        raise
    suffix = posixpath.splitext(path.lower())[1]
    media = MEDIA_TYPES.get(suffix, "text/plain; charset=utf-8")
    return data, media, package.sha256(data)

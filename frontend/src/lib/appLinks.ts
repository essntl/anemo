/**
 * Links from one thing in the app to another, as written into Markdown (task notes,
 * documents). They are plain addresses of the app's own pages, so they also work when
 * pasted into a chat or opened in a new tab.
 */
export const documentLink = (id: string) => `/documents/${id}`
export const taskLink = (id: string) => `/tasks?task=${id}`
/** A calendar event (the calendar opens on its day with the event shown). */
export const eventLink = (id: string) => `/calendar?event=${id}`
export const chatLink = (id: string) => `/c/${id}`
/** A Claude Code job on the Code page (its whole thread). */
export const codeJobLink = (id: string) => `/code/${id}`
/** A file in Files: "/files?path=projects/thesis/draft.pdf" (slashes kept for readability). */
export const fileLink = (path: string) => `/files?path=${encodeURIComponent(path).replace(/%2F/g, '/')}`

/** An address inside this app ("/documents/…", "?doc=2") rather than another site. */
export function isAppLink(href: string): boolean {
  // "//host" and "/\host" are other sites to a browser, not paths of this app.
  return (href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/\\')) || href.startsWith('?')
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const DOCUMENT_ADDRESS = new RegExp(`^/documents/(${UUID})$`, 'i')
const SKETCH_PREVIEW = new RegExp(`^/api/documents/(${UUID})/sketch/preview$`, 'i')

/** The image of a sketch document, as the app serves it (so it shows without asking). */
export const sketchPreviewUrl = (id: string) => `/api/documents/${id}/sketch/preview`

/**
 * A sketch is embedded in Markdown as an image whose address is the sketch's page:
 * `![Title](/documents/<id>)`. Returns the id when `src` is such an address.
 */
export function embeddedSketchId(src: string | null | undefined): string | null {
  return (src && DOCUMENT_ADDRESS.exec(src)?.[1]) || null
}

/** The id of the sketch whose image `src` is (the editor shows embeds by their image). */
export function sketchIdOfPreview(src: string | null | undefined): string | null {
  return (src && SKETCH_PREVIEW.exec(src)?.[1]) || null
}

const LINE_RANGE_HASH = /^#L\d+(?:-L?\d+)?$/i
const DOC_UUID_PATH = new RegExp(`^documents/${UUID}$`, 'i')
const CHAT_UUID_PATH = new RegExp(`^c/${UUID}$`, 'i')
const WORKSPACE_ROOT_PREFIX = /^(?:documents|projects|files|scratch|workspace)\//i
const APP_ROUTE_PREFIX = /^\/(?:documents\/|files(?:$|[/?#])|tasks(?:$|[/?#])|calendar(?:$|[/?#])|c\/|code(?:$|[/?#])|runs(?:$|[/?#])|settings(?:$|[/?#])|s\/)/i
const AGY_WORK_PREFIX = /^tmp\/agy-work\/[0-9a-f]+\//i

function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function encodePathSegments(path: string): string {
  return path.split('/').map((seg) => encodeURIComponent(seg)).join('/')
}

function cleanHash(hash: string): string {
  if (!hash || LINE_RANGE_HASH.test(hash)) return ''
  return hash
}

/**
 * Strip host/container workspace prefixes (e.g. `/DATA/AppData/anemo/workspace/...`,
 * `/workspace/...`, `/tmp/agy-work/<slug>/...`) and reject `..` traversal segments.
 */
function stripWorkspacePrefix(rawPath: string): string | null {
  let path = decodeSafe(rawPath).replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')
  if (!path) return null
  const segments = path.split('/').filter(Boolean)
  if (segments.some((s) => s === '.' || s === '..')) return null
  path = segments.join('/')
  const wsMatch = /(?:^|\/)workspace\/(.+)$/i.exec(path)
  if (wsMatch) path = wsMatch[1]
  path = path.replace(AGY_WORK_PREFIX, '')
  return path || null
}

/** Map a workspace or app path (+ optional search/hash) into a canonical Anemo app route. */
function mapWorkspaceHref(rawPath: string, rawSearch: string, rawHash: string): string | null {
  const path = stripWorkspacePrefix(rawPath)
  if (!path) return null
  const hash = cleanHash(rawHash)
  if (path === 'files' && rawSearch.startsWith('?path=')) return `/files${rawSearch}${hash}`
  if (path === 'tasks' && rawSearch.startsWith('?task=')) return `/tasks${rawSearch}${hash}`
  if (path === 'calendar' && rawSearch.startsWith('?event=')) return `/calendar${rawSearch}${hash}`
  if (CHAT_UUID_PATH.test(path)) return `/${path}${hash}`
  if (DOC_UUID_PATH.test(path)) return `/${path}${hash}`
  if (/^documents\/.+\.md$/i.test(path)) return `/${encodePathSegments(path)}${hash}`
  return fileLink(path)
}

function splitUrlParts(raw: string): { path: string; search: string; hash: string } {
  const hashIdx = raw.indexOf('#')
  const hash = hashIdx >= 0 ? raw.slice(hashIdx) : ''
  const noHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw
  const queryIdx = noHash.indexOf('?')
  const search = queryIdx >= 0 ? noHash.slice(queryIdx) : ''
  const path = queryIdx >= 0 ? noHash.slice(0, queryIdx) : noHash
  return { path, search, hash }
}

/**
 * Rewrite `file://` links (which coding agents like Antigravity emit by default and
 * react-markdown would otherwise strip to `""`), workspace paths (`/workspace/...`,
 * `/projects/<file>`, `documents/<file>.md`), and same-origin app URLs into canonical
 * Anemo links (`/documents/...`, `/files?path=...`, `/tasks?task=...`, ...).
 *
 * Returns `null` when `raw` should be left to standard URL handling.
 */
export function normalizeAppHref(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  // file:// URLs (e.g. file:///workspace/documents/foo.md, file:///projects/a/pic.png, file://documents/foo.md)
  if (/^file:/i.test(trimmed)) {
    const rest = trimmed.replace(/^file:\/\//i, '').replace(/^file:/i, '')
    const { path: rawPath, search, hash } = splitUrlParts(rest)
    const withoutLocalhost = rawPath.replace(/^localhost(?=\/)/i, '')
    return mapWorkspaceHref(withoutLocalhost, search, hash)
  }

  // Leading-slash paths that represent workspace folders rather than SPA routes,
  // or /documents/... links with code-style `#L10-L20` line-range hashes.
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.startsWith('/\\')) {
    const { path, search, hash } = splitUrlParts(trimmed)
    if (/^\/(?:workspace|projects|files|scratch)\/.+/i.test(path)) {
      return mapWorkspaceHref(path, search, hash)
    }
    if (/^\/documents\/.+/i.test(path) && LINE_RANGE_HASH.test(hash)) {
      return `${path}${search}`
    }
    return null
  }

  // Bare workspace-relative paths without a leading slash or protocol (e.g. documents/a.md, projects/x/img.png).
  if (!trimmed.startsWith('?') && !trimmed.startsWith('#') && WORKSPACE_ROOT_PREFIX.test(trimmed)) {
    const { path, search, hash } = splitUrlParts(trimmed)
    return mapWorkspaceHref(path, search, hash)
  }

  // Same-origin absolute URLs pointing at an Anemo app route -> open in-app with chip styling.
  if (/^https?:\/\//i.test(trimmed) && typeof window !== 'undefined' && window.location?.origin) {
    try {
      const parsed = new URL(trimmed)
      if (parsed.origin === window.location.origin && APP_ROUTE_PREFIX.test(parsed.pathname)) {
        return `${parsed.pathname}${parsed.search}${cleanHash(parsed.hash)}`
      }
    } catch {
      return null
    }
  }

  return null
}

/**
 * Rewrite `file://` workspace image paths into same-origin `/api/files/download?path=...`
 * (or `/documents/<id>` for sketch embeds). External http(s) URLs return `null` so
 * remote-image click-to-load rules stay untouched.
 */
export function normalizeAppImageSrc(raw: string): string | null {
  const trimmed = raw.trim()
  if (!/^file:/i.test(trimmed)) return null
  const rest = trimmed.replace(/^file:\/\//i, '').replace(/^file:/i, '')
  const { path: rawPath, search } = splitUrlParts(rest)
  const withoutLocalhost = rawPath.replace(/^localhost(?=\/)/i, '')
  const path = stripWorkspacePrefix(withoutLocalhost)
  if (!path) return null
  if (path === 'api/files/download' && search.startsWith('?path=')) return `/api/files/download${search}`
  if (DOC_UUID_PATH.test(path)) return `/${path}`
  return `/api/files/download?path=${encodeURIComponent(path)}`
}

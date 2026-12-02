/**
 * Track ids, and the music library on the server (controller.ts): saving tracks to it and
 * making queue entries from it.
 */
import { api, unwrap } from '@/api/client'
import type { SourceKind, Track } from './types'
import { usePlayerStore } from './playerStore'

let counter = 0
export function uid(): string {
  counter += 1
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : String(Math.random())
  return `${random}-${counter}`
}

/** A copy with its own id, so the queue and a playlist can each reorder their own. */
export function copyTrack(t: Track): Track {
  return { ...t, id: uid() }
}

export function shuffled<T>(items: T[]): T[] {
  const a = [...items]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

/* ───────────── the music library on the server ───────────── */

type LibraryTrack = { id: string; source: SourceKind; ref: string; url: string; title: string; artist: string; artwork: string | null; live: boolean }

/** Listeners told when the library changed from here (the Music page refreshes its lists). */
const libraryListeners = new Set<() => void>()
export function onLibraryChanged(fn: () => void): () => void {
  libraryListeners.add(fn)
  return () => libraryListeners.delete(fn)
}

/**
 * Save tracks to the library and note their library ids (in the queue too). Works
 * offline as well: then the tracks just have no id yet, and get one next time.
 */
export async function saveToLibrary(tracks: Track[]): Promise<Track[]> {
  if (!tracks.length) return tracks
  try {
    const saved = unwrap(
      await api.POST('/api/music/tracks', {
        body: {
          tracks: tracks.map((t) => ({
            source: t.source, ref: t.ref, url: t.url, title: t.title.slice(0, 300),
            artist: t.artist.slice(0, 300), artwork: t.artwork, live: !!t.live,
          })),
        },
      }),
    ) as LibraryTrack[]
    const withIds = tracks.map((t, i) => ({ ...t, trackId: saved[i]?.id ?? t.trackId }))
    const byKey = new Map(withIds.map((t) => [`${t.source}:${t.ref}`, t.trackId]))
    usePlayerStore.setState((p) => ({
      queue: p.queue.map((q) => (byKey.has(`${q.source}:${q.ref}`) ? { ...q, trackId: byKey.get(`${q.source}:${q.ref}`) } : q)),
    }))
    libraryListeners.forEach((fn) => fn())
    return withIds
  } catch {
    return tracks
  }
}

/** A queue entry for a track from the library (a playlist's track). */
export function fromLibrary(t: LibraryTrack): Track {
  return { id: uid(), trackId: t.id, source: t.source, ref: t.ref, url: t.url, title: t.title, artist: t.artist, artwork: t.artwork, live: t.live }
}

/* ───────────── adapters ───────────── */

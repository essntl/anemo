/**
 * Turning what was pasted (a link, a playlist, several lines) into tracks, and filling in
 * their titles afterwards (controller.ts).
 */
import { t } from '@/lib/i18n'
import { audioTitle, detectSource, fetchOEmbed, youtubeThumb } from './detect'
import type { Track } from './types'
import { expandYouTubePlaylist } from './youtube'
import { patchQueue } from './playerStore'
import { uid, saveToLibrary } from './library'

export function placeholderTitle(t: Pick<Track, 'source'>): string {
  return t.source === 'youtube' ? 'YouTube video' : t.source === 'soundcloud' ? 'SoundCloud track' : 'Audio stream'
}

export type PlaylistChoice = 'all' | 'video'

export async function buildTracks(input: string, choice: PlaylistChoice = 'all'): Promise<Track[]> {
  const detected = detectSource(input)
  if (!detected) throw new Error(t('Paste a YouTube, SoundCloud or audio link.'))

  if (detected.kind === 'youtube-playlist' || (detected.kind === 'youtube' && detected.listId && choice === 'all')) {
    const ids = await expandYouTubePlaylist(detected.listId!)
    return ids.map((id) => ({
      id: uid(), source: 'youtube' as const, ref: id, url: `https://www.youtube.com/watch?v=${id}`,
      title: 'YouTube video', artist: '', artwork: youtubeThumb(id),
    }))
  }

  if (detected.kind === 'youtube') {
    const track: Track = {
      id: uid(), source: 'youtube', ref: detected.videoId, url: `https://www.youtube.com/watch?v=${detected.videoId}`,
      title: 'YouTube video', artist: '', artwork: youtubeThumb(detected.videoId),
    }
    const meta = await fetchOEmbed('youtube', track.url)
    if (meta?.title) track.title = meta.title
    if (meta?.artist) track.artist = meta.artist
    return [track]
  }

  if (detected.kind === 'soundcloud') {
    const meta = await fetchOEmbed('soundcloud', detected.url)
    if (!meta) throw new Error(t("SoundCloud didn't recognise that link (is it private?)."))
    return [{
      id: uid(), source: 'soundcloud', ref: detected.url, url: detected.url,
      title: meta.title ?? 'SoundCloud track', artist: meta.artist ?? '', artwork: meta.artwork,
    }]
  }

  return [{ id: uid(), source: 'audio', ref: detected.url, url: detected.url, ...audioTitle(detected.url), artwork: null }]
}

/** Fill in the titles of playlist videos a few at a time, then save them to the library. */
export async function hydrateTitles(tracks: Track[]) {
  const pending = tracks.filter((t) => t.source === 'youtube' && t.title === 'YouTube video').slice(0, 100)
  const done: Track[] = []
  for (let i = 0; i < pending.length; i += 6) {
    await Promise.all(
      pending.slice(i, i + 6).map(async (t) => {
        const meta = await fetchOEmbed('youtube', t.url)
        if (!meta?.title) return
        const patch = { title: meta.title, artist: meta.artist ?? '' }
        patchQueue((q) => q.source === t.source && q.ref === t.ref, patch)
        done.push({ ...t, ...patch })
      }),
    )
  }
  if (done.length) await saveToLibrary(done)
}

/* ───────────── what the app calls ───────────── */

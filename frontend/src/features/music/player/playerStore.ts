/**
 * The player's state (controller.ts): what this device keeps (the queue, where it is,
 * volume, shuffle, repeat), what changes while it plays, and which track comes next.
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { msg } from '@/lib/i18n'
import type { AdapterState, Track } from './types'

export type Repeat = 'off' | 'all' | 'one'

interface PlayerData {
  queue: Track[]
  index: number
  volume: number
  /** The volume to go back to after unmuting. */
  lastVolume: number
  shuffle: boolean
  repeat: Repeat
  /** Where the current track was (seconds), to carry on after a reload. */
  position: number
}

export interface PlayerRuntime {
  status: AdapterState
  position: number
  duration: number
  /** Whether the current track has been loaded into a player in this session. */
  loaded: boolean
  error: string | null
  /** The error was YouTube refusing to play here (offer the YouTube check). */
  blocked: boolean
  adding: boolean
}

export const usePlayerStore = create<PlayerData>()(
  persist(
    (): PlayerData => ({ queue: [], index: 0, volume: 0.7, lastVolume: 0.7, shuffle: false, repeat: 'all', position: 0 }),
    { name: 'anemo-player', version: 1 },
  ),
)

export const usePlayerRuntime = create<PlayerRuntime>(() => ({
  status: 'unstarted',
  position: 0,
  duration: 0,
  loaded: false,
  error: null,
  blocked: false,
  adding: false,
}))

/** Settings → Music (copied in by <PlayerEngine>). */
export function setRuntime(patch: Partial<PlayerRuntime>) {
  usePlayerRuntime.setState(patch)
}

export function currentTrack(): Track | null {
  const { queue, index } = usePlayerStore.getState()
  return queue[index] ?? null
}

export function patchQueue(match: (t: Track) => boolean, patch: Partial<Track>) {
  usePlayerStore.setState((p) => ({ queue: p.queue.map((t) => (match(t) ? { ...t, ...patch } : t)) }))
}
export function nextIndex(direction: 1 | -1): number | null {
  const { queue, index, shuffle, repeat } = usePlayerStore.getState()
  if (!queue.length) return null
  if (shuffle && queue.length > 1 && direction === 1) {
    let n = index
    while (n === index) n = Math.floor(Math.random() * queue.length)
    return n
  }
  const n = index + direction
  if (n >= 0 && n < queue.length) return n
  if (repeat === 'all') return (n + queue.length) % queue.length
  return null
}

export const REPEAT_LABEL: Record<Repeat, string> = { off: msg('Repeat off'), all: msg('Repeat the queue'), one: msg('Repeat this track') }

/** Everything a player display needs. */
export function usePlayer() {
  const data = usePlayerStore()
  const rt = usePlayerRuntime()
  const track = data.queue[data.index] ?? null
  return {
    ...data,
    ...rt,
    track,
    playing: rt.status === 'playing' || rt.status === 'buffering',
    /** Something to show (the Island): a track that has been played in this session. */
    active: !!track && rt.loaded,
  }
}

/** The track that plays after the current one, if it is known (not while shuffling). */
export function upNext(p: { queue: Track[]; index: number; shuffle: boolean; repeat: Repeat }): { index: number; track: Track } | null {
  if (p.shuffle || p.queue.length < 2) return null
  const n = p.index + 1 < p.queue.length ? p.index + 1 : p.repeat === 'all' ? 0 : -1
  return n >= 0 ? { index: n, track: p.queue[n] } : null
}

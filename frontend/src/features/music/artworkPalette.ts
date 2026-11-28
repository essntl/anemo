/**
 * Reads a cover's palette in the browser: the picture is loaded with CORS, drawn small on
 * a canvas and measured (palette.ts). Palettes are kept per address, in memory and in
 * localStorage, so a track played before has its colours at once.
 */
import { useEffect, useState } from 'react'
import { isHex } from '@/lib/color'
import { extractPalette, type Palette } from './palette'

/**
 * The picture hosts that are read: YouTube's and SoundCloud's, which both send
 * `Access-Control-Allow-Origin: *`. A CORS request tells the host which site is asking
 * (the `Origin` header), which for a self-hosted app is your server's name, so covers
 * from anywhere else are not read.
 */
const HOSTS = ['ytimg.com', 'sndcdn.com']

/** The picture is drawn this many pixels long on its longer side. */
const SIZE = 48
const TIMEOUT_MS = 10_000

export const PALETTES_KEY = 'anemo.palettes'
export const MAX_PALETTES = 200
/** Raise when palette.ts picks colours differently: stored palettes are then read anew. */
const VERSION = 1

export function canReadArtwork(src: string): boolean {
  try {
    const { protocol, hostname } = new URL(src)
    return protocol === 'https:' && HOSTS.some((h) => hostname === h || hostname.endsWith(`.${h}`))
  } catch {
    return false
  }
}

/* ───────────── the cache: least recently used first ───────────── */

let memory: Map<string, Palette> | null = null

function isEntry(entry: unknown): entry is [string, Palette] {
  if (!Array.isArray(entry) || typeof entry[0] !== 'string') return false
  const p = entry[1] as Partial<Palette> | null | undefined
  // Checked because these end up in a style attribute.
  const colour = (v: unknown) => typeof v === 'string' && isHex(v)
  return !!p && colour(p.dominant) && colour(p.second) && (p.vibrant === null || colour(p.vibrant))
}

function entries(): Map<string, Palette> {
  if (memory) return memory
  memory = new Map()
  try {
    const stored = JSON.parse(localStorage.getItem(PALETTES_KEY) ?? 'null') as { v?: number; entries?: unknown } | null
    if (stored?.v === VERSION && Array.isArray(stored.entries)) memory = new Map(stored.entries.filter(isEntry))
  } catch {
    // Unreadable (or storage is blocked): start empty.
  }
  return memory
}

export function cachedPalette(src: string): Palette | undefined {
  return entries().get(src)
}

/** Keep a palette, as the most recently used one. */
export function rememberPalette(src: string, palette: Palette): void {
  const map = entries()
  map.delete(src)
  map.set(src, palette)
  for (const oldest of map.keys()) {
    if (map.size <= MAX_PALETTES) break
    map.delete(oldest)
  }
  try {
    localStorage.setItem(PALETTES_KEY, JSON.stringify({ v: VERSION, entries: [...map] }))
  } catch {
    // Storage is full or blocked: the memory cache still works.
  }
}

/** For tests: forget what is in memory (localStorage is read again on the next use). */
export function resetPaletteCache(): void {
  memory = null
  loading.clear()
}

/* ───────────── reading a picture ───────────── */

/** The picture's pixels, drawn small. Rejects when it doesn't load or may not be read. */
function readPixels(src: string): Promise<ImageData> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    // Without this the canvas is "tainted" and its pixels can't be read.
    img.crossOrigin = 'anonymous'
    img.referrerPolicy = 'no-referrer'
    const timer = setTimeout(() => reject(new Error('The cover took too long to load')), TIMEOUT_MS)
    img.onerror = () => {
      clearTimeout(timer)
      reject(new Error('The cover did not load'))
    }
    img.onload = () => {
      clearTimeout(timer)
      try {
        const scale = SIZE / Math.max(img.naturalWidth, img.naturalHeight, 1)
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
        const context = canvas.getContext('2d', { willReadFrequently: true })
        if (!context) throw new Error('No canvas')
        context.drawImage(img, 0, 0, canvas.width, canvas.height)
        resolve(context.getImageData(0, 0, canvas.width, canvas.height))
      } catch (err) {
        reject(err instanceof Error ? err : new Error('The cover could not be read'))
      }
    }
    img.src = src
  })
}

const loading = new Map<string, Promise<Palette | null>>()

/** The palette of the picture at `src`; null when it can't be had. */
export function loadPalette(src: string): Promise<Palette | null> {
  const known = cachedPalette(src)
  if (known) return Promise.resolve(known)
  if (!canReadArtwork(src)) return Promise.resolve(null)
  let pending = loading.get(src)
  if (!pending) {
    pending = readPixels(src)
      .then(({ data, width, height }) => {
        const palette = extractPalette(data, width, height)
        if (palette) rememberPalette(src, palette)
        return palette
      })
      // A failure is not cached: the next time the track plays, it is tried again.
      .catch(() => null)
      .finally(() => loading.delete(src))
    loading.set(src, pending)
  }
  return pending
}

/**
 * The palette of a cover: `undefined` while it is being read, null when there is no cover
 * or it can't be read.
 */
export function useArtworkPalette(src: string | null): Palette | null | undefined {
  const [read, setRead] = useState<{ src: string; palette: Palette | null } | null>(null)

  useEffect(() => {
    if (!src) return
    const known = cachedPalette(src)
    if (known) {
      rememberPalette(src, known) // used again: the last to be dropped
      return
    }
    let current = true
    void loadPalette(src).then((palette) => {
      if (current) setRead({ src, palette })
    })
    return () => {
      current = false
    }
  }, [src])

  if (!src || !canReadArtwork(src)) return null
  return cachedPalette(src) ?? (read?.src === src ? read.palette : undefined)
}

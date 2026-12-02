/**
 * "Keep a copy on this device" (docs/specs/43-offline-copy.md): opt-in, per device, off by
 * default. While it is on:
 *
 * - The query cache (what the pages showed) is saved to IndexedDB a moment after it changes
 *   and loaded back when the app starts, so pages open at once with the last data and work
 *   read-only without a connection. A copy older than MAX_AGE, or made by another build of
 *   the app (its data shapes may differ), is not used.
 * - Captures made offline wait in a queue on the device and are sent when the connection is
 *   back (useOfflineSync).
 * - The service worker may show the last app page when the server can't be reached (it is
 *   told through a message; it still always asks the network first, so a deploy is never
 *   hidden behind an old copy).
 *
 * Switching it off, or signing out, deletes the copy and the queue.
 */
import { dehydrate, hydrate, type QueryClient } from '@tanstack/react-query'

const FLAG = 'anemo.offline.copy'
const DB = 'anemo-offline'
const STORE = 'kv'
const CACHE_KEY = 'cache'
const QUEUE_KEY = 'queue'
export const MAX_AGE_MS = 7 * 24 * 3600_000
const SAVE_AFTER_MS = 2000
// This module's file name carries the build's hash: another build, another copy.
const BUILD = import.meta.url

interface Saved {
  build: string
  savedAt: number
  state: unknown
}

export interface QueuedCapture {
  id: string
  kind: 'task'
  body: Record<string, unknown>
  queuedAt: number
}

export const offlineCopyOn = (): boolean => {
  try {
    return localStorage.getItem(FLAG) === '1'
  } catch {
    return false
  }
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function read<T>(key: string): Promise<T | undefined> {
  const db = await open()
  return new Promise<T | undefined>((resolve, reject) => {
    const req = db.transaction(STORE).objectStore(STORE).get(key)
    req.onsuccess = () => resolve(req.result as T | undefined)
    req.onerror = () => reject(req.error)
  }).finally(() => db.close()) // an open connection would block deleting the copy
}

async function write(key: string, value: unknown): Promise<void> {
  const db = await open()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put(value, key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  }).finally(() => db.close())
}

/** Tell the service worker whether it may show the last app page offline. */
function tellServiceWorker(on: boolean) {
  void navigator.serviceWorker?.ready.then((reg) => reg.active?.postMessage({ type: 'offline-copy', on })).catch(() => undefined)
}

/** Delete the copy and the queue (switching it off, signing out). */
export async function clearOfflineCopy(): Promise<void> {
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(DB)
    req.onsuccess = req.onerror = req.onblocked = () => resolve()
  })
}

export async function setOfflineCopy(on: boolean): Promise<void> {
  if (on) localStorage.setItem(FLAG, '1')
  else localStorage.removeItem(FLAG)
  tellServiceWorker(on)
  if (!on) await clearOfflineCopy()
}

/** When the saved copy was made (null: none). */
export async function offlineCopySavedAt(): Promise<number | null> {
  const saved = await read<Saved>(CACHE_KEY).catch(() => undefined)
  return saved?.savedAt ?? null
}

/** At start: put the saved copy into the cache, if there is a usable one. */
export async function restoreOfflineCopy(qc: QueryClient, now = Date.now()): Promise<boolean> {
  if (!offlineCopyOn()) return false
  tellServiceWorker(true)
  const saved = await read<Saved>(CACHE_KEY).catch(() => undefined)
  if (!saved || saved.build !== BUILD || now - saved.savedAt > MAX_AGE_MS) return false
  hydrate(qc, saved.state as Parameters<typeof hydrate>[1])
  return true
}

/** Save the cache a moment after it changes, while the copy is on. Returns the unsubscribe. */
export function keepOfflineCopy(qc: QueryClient): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  const save = () => {
    timer = null
    if (!offlineCopyOn()) return
    const state = dehydrate(qc, { shouldDehydrateQuery: (q) => q.state.status === 'success' })
    void write(CACHE_KEY, { build: BUILD, savedAt: Date.now(), state } satisfies Saved).catch(() => undefined)
  }
  return qc.getQueryCache().subscribe(() => {
    if (timer === null && offlineCopyOn()) timer = setTimeout(save, SAVE_AFTER_MS)
  })
}

export async function queuedCaptures(): Promise<QueuedCapture[]> {
  return (await read<QueuedCapture[]>(QUEUE_KEY).catch(() => undefined)) ?? []
}

/** Keep a capture made offline, to send later. */
export async function queueCapture(kind: QueuedCapture['kind'], body: Record<string, unknown>): Promise<void> {
  const queue = await queuedCaptures()
  queue.push({ id: crypto.randomUUID(), kind, body, queuedAt: Date.now() })
  await write(QUEUE_KEY, queue)
}

/** Send what waits, in order; each that went (or was refused for good) leaves the queue. A
 *  failure for lack of a connection stops and keeps the rest. Returns how many went. */
export async function flushCaptures(send: (item: QueuedCapture) => Promise<'sent' | 'refused' | 'offline'>): Promise<number> {
  const queue = await queuedCaptures()
  let sent = 0
  while (queue.length > 0) {
    const result = await send(queue[0])
    if (result === 'offline') break
    queue.shift()
    if (result === 'sent') sent += 1
    await write(QUEUE_KEY, queue)
  }
  return sent
}

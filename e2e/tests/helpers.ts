import { expect, type APIRequestContext, type Page, test } from '@playwright/test'
import { appLock, releaseAppLocks } from './appLock'

/*
 * Shared helpers. These tests run against a live instance that may also be in
 * real use, so they never change the user's settings: they pick the mode and model
 * explicitly in the UI, and anything they must change temporarily is restored.
 */

export const USERNAME = process.env.E2E_USERNAME ?? 'admin'
export const PASSWORD = process.env.E2E_PASSWORD ?? ''

export async function login(page: Page) {
  await page.goto('/login')
  await page.getByLabel('Username').fill(USERNAME)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL((url) => !url.pathname.startsWith('/login'))
  // The first page of a session is the start page (Home, or a new chat: Settings → General).
  // Wait until it is showing, not just on the way there (/ may still redirect to Home).
  await expect(page.locator('#main-column')).toBeVisible()
  await expect(
    page.getByRole('heading', { name: /^Good (morning|afternoon|evening)/ }).or(page.getByPlaceholder('Message the assistant…')).first(),
  ).toBeVisible()
}

/**
 * Returns the ids of the fake provider's echo/slow/agent models (and the `extra` ones
 * asked for), importing any that are missing. Skips the test when no enabled fake provider exists: the tests must
 * never create or enable providers, or run against a real (paid) model.
 */
export async function fakeModels(request: APIRequestContext, extra: string[] = []): Promise<Record<string, string>> {
  const wanted = ['echo', 'slow', 'agent', ...extra]
  type P = { id: string; type: string; enabled: boolean }
  const providers = (await (await request.get('/api/providers')).json()) as P[]
  const fake = providers.find((p) => p.type === 'fake' && p.enabled)
  test.skip(!fake, 'Needs an enabled fake provider (ENABLE_FAKE_PROVIDER=true, added in Settings)')
  type M = { id: string; model_key: string; provider_id: string }
  const list = async () =>
    ((await (await request.get('/api/models')).json()) as M[]).filter((m) => m.provider_id === fake!.id)
  let models = await list()
  const missing = wanted.filter((k) => !models.some((m) => m.model_key === k))
  if (missing.length) {
    await request.post(`/api/providers/${fake!.id}/models/import`, { data: { model_keys: missing } })
    models = await list()
  }
  return Object.fromEntries(models.map((m) => [m.model_key, m.id]))
}

/** Opens a new chat with an explicit mode and model. */
export async function newChat(page: Page, mode: 'Chat' | 'Agent', modelId: string) {
  await page.goto('/')
  await page.getByRole('radio', { name: mode }).click()
  await pickModel(page, modelId)
}

/**
 * A new Agent-mode chat whose runs use the given permission levels (e.g. `{ 'tasks.write':
 * 'ask' }`), through an agent profile of its own: the user's settings stay as they are, so
 * tests running at the same time see the usual permissions. Returns the profile's id; the
 * caller deletes it with `page.request.delete(`/api/profiles/${id}`)`.
 */
export async function newAgentChatWithLevels(page: Page, modelId: string, levels: Record<string, string>): Promise<string> {
  const name = `e2e levels ${Math.random().toString(36).slice(2, 8)}`
  const r = await page.request.post('/api/profiles', { data: { name, permission_levels: levels } })
  expect(r.ok(), await r.text()).toBe(true)
  const id = ((await r.json()) as { id: string }).id
  await newChat(page, 'Agent', modelId)
  await page.getByRole('button', { name: 'Chat options' }).click()
  await page.getByRole('combobox', { name: 'Agent profile' }).click()
  await page.getByRole('option', { name }).click()
  // As in pickModel: wait for the list to close, or Enter would open it again instead of sending.
  await expect(page.getByRole('listbox')).toHaveCount(0)
  return id
}

/**
 * On a phone the message box is one line until it is used: tapping into it brings up
 * its controls (the mode switch, the model button).
 */
export async function openMessageBox(page: Page) {
  await page.getByPlaceholder('Message the assistant…').click()
  await expect(page.getByRole('radio', { name: 'Chat' })).toBeEnabled()
}

/** Chooses a model in the composer: its model dropdown, or on a phone its options sheet. */
export async function pickModel(page: Page, modelId: string) {
  const sheetButton = page.getByRole('button', { name: 'Model and options' })
  if (await sheetButton.isVisible()) {
    await sheetButton.click()
    const sheet = page.getByRole('dialog', { name: 'Model and options' })
    // A model that is not among the first few is further down: bring the rest up.
    const more = sheet.getByRole('button', { name: 'Show more' })
    if (await more.isEnabled()) await more.click()
    await sheet.locator(`[role="radio"][data-value="${modelId}"]`).click()
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    return
  }
  await page.getByRole('combobox', { name: 'Model' }).click()
  await page.locator(`[role="option"][data-value="${modelId}"]`).click()
  // The list hands focus back to its button when its closing animation ends; typing
  // before that would have Enter open the list again instead of sending.
  await expect(page.getByRole('listbox')).toHaveCount(0)
}

/** Types an answer into the app's name dialog (e.g. "New folder") and submits it. */
export async function answerPrompt(page: Page, value: string) {
  const box = page.getByRole('dialog').getByRole('textbox')
  await box.fill(value)
  await box.press('Enter')
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

/** Clicks the confirm button of the app's confirmation dialog. */
export async function confirmWith(page: Page, label: string) {
  await page.getByRole('dialog').getByRole('button', { name: label }).click()
}

export async function send(page: Page, text: string) {
  await page.getByPlaceholder('Message the assistant…').fill(text)
  // Enter sends only when the box can send: not while the last answer is still running
  // (its text can be on the page before the run has ended), nor while a file uploads.
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
  await page.keyboard.press('Enter')
}

/**
 * Keeps this tab off the app's event stream (/api/events), for a test that checks what the
 * Island shows: there is one user, so another worker's agent run that finishes or waits for
 * approval would otherwise pop up here as an alert. Call it before `login`. (A 204 answer
 * makes the browser's EventSource stop reconnecting.)
 */
export async function ignoreAppEvents(page: Page): Promise<void> {
  await page.route('**/api/events?*', (route) => route.fulfill({ status: 204 }))
}

/** Sign out after each test, so test logins don't pile up under Settings > Active sessions. */
export function signOutAfterEach() {
  test.afterEach(async ({ page }) => {
    try {
      await restoreTimer(page)
      await page.request.post('/api/auth/logout').catch(() => undefined)
    } finally {
      releaseAppLocks()
    }
  })
}

/**
 * For a test that changes or depends on the Home layout (one per user): waits until no
 * other worker's test does, until the end of this test. Needs `signOutAfterEach`.
 */
export async function useHomeLayout(): Promise<void> {
  await appLock('home-layout')
}

/**
 * For a test that changes or depends on Settings > Pages (one per user: the rail, the
 * launcher, a phone's tabs): waits until no other worker's test does, until the end of
 * this test. Needs `signOutAfterEach`. Put the user's choice back in `finally`.
 */
export async function useNavigationLock(): Promise<void> {
  await appLock('navigation')
}

type TimerOut = { state: Record<string, unknown> | null; version: number }
const savedTimers = new WeakMap<Page, TimerOut['state']>()

/**
 * The focus timer is one state on the server, shared by every tab and device (and the
 * browser extension). A test that uses it calls this after `login`: it starts from a
 * stopped timer, and `signOutAfterEach` puts back what was there (the instance may be in
 * real use, and a phase one test finished would otherwise still run in the next).
 * It also takes the timer's lock, so no other worker's test uses the timer meanwhile.
 */
export async function useStoppedTimer(page: Page): Promise<void> {
  await appLock('focus-timer')
  const before = (await (await page.request.get('/api/focus/timer')).json()) as TimerOut
  savedTimers.set(page, before.state)
  const focus = (await (await page.request.get('/api/settings')).json()).focus as { focus_minutes: number }
  const stopped = {
    phase: 'focus', status: 'idle', phase_started_at: null, started_at: null, paused_at: null,
    accumulated: 0, duration: focus.focus_minutes * 60_000, round: 0, task_id: null, session_id: `e2e-${Date.now()}`,
  }
  const r = await page.request.put('/api/focus/timer', { data: { state: stopped, base_version: before.version, source: 'e2e' } })
  expect(r.ok(), await r.text()).toBe(true)
}

async function restoreTimer(page: Page): Promise<void> {
  if (!savedTimers.has(page)) return
  const saved = savedTimers.get(page)
  savedTimers.delete(page)
  if (!saved) return // there was none: it stays stopped
  const now = (await (await page.request.get('/api/focus/timer')).json()) as TimerOut
  await page.request.put('/api/focus/timer', { data: { state: saved, base_version: now.version, source: 'e2e' } }).catch(() => undefined)
}

/**
 * Records the name of every CSS animation that starts on the page from now on (also
 * after reloads). Returns a function that reads the names seen so far. Call it before
 * `login`. Used to check that something animated, however briefly.
 */
export async function recordAnimations(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const seen: string[] = []
    ;(window as unknown as { animationsSeen: string[] }).animationsSeen = seen
    document.addEventListener('animationstart', (e) => seen.push(e.animationName), true)
  })
  return () => page.evaluate(() => (window as unknown as { animationsSeen: string[] }).animationsSeen)
}

/** Adds the app's own sound file to the queue on the Music page (it starts playing). */
export async function startMusic(page: Page, baseURL: string) {
  await page.goto('/music')
  await page.getByRole('textbox', { name: 'Music link' }).fill(`${baseURL}/sounds/timer.mp3`)
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByTestId('island')).toBeVisible()
}

/** Removes that track from the music library again. */
export async function removeTrack(page: Page, baseURL: string) {
  const tracks = (await (await page.request.get('/api/music/tracks')).json()) as { id: string; url: string }[]
  for (const t of tracks.filter((x) => x.url === `${baseURL}/sounds/timer.mp3`)) await page.request.delete(`/api/music/tracks/${t.id}`)
}


import { createHmac } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { login, PASSWORD, signOutAfterEach, useHomeLayout, useStoppedTimer } from './helpers'
import { PLUGIN_FILES, PLUGIN_ID } from './platformPlugin'
import { zip } from './zip'

/*
 * The plugin platform's new parts (docs/specs/27-plugin-platform-gaps.md) in a real browser,
 * with a test plugin (platformPlugin.ts) installed for the test and removed after it:
 *
 *  1. its Home widget is drawn in a sandboxed frame on Home;
 *  2. the widget sets the Island's compact state, which the Island draws;
 *  3. the widget fetches with a secret in a header: the request succeeds and the value is
 *     nowhere in the frame or the page;
 *  4. a signed request to the plugin's webhook runs its script (in the worker's Deno
 *     sandbox), which updates the widget through the shared store and ui.broadcast, and
 *     its return value is the webhook's answer.
 *
 * It needs the app's event stream (the widget's live update), so other workers' notices may
 * show meanwhile; nothing here drags or clicks under them.
 */

signOutAfterEach()

const SECRET = `e2e-secret-${Math.random().toString(36).slice(2, 10)}`
const WIDGET = `plugin:${PLUGIN_ID}/board`

test('a plugin: Home widget, Island state, a secret it never sees, a webhook that updates it', async ({ page }) => {
  test.setTimeout(120_000)
  await useHomeLayout()
  await login(page)
  await useStoppedTimer(page) // a running timer would take the Island's place
  const reauth = await page.request.post('/api/auth/reauth', { data: { password: PASSWORD } })
  expect(reauth.ok(), await reauth.text()).toBe(true)
  const settings = await (await page.request.get('/api/settings')).json()
  const web = settings.web as { allowed_private_hosts: string[] }
  const home = settings.home as { layout: unknown[]; mobile_layout: unknown[] }
  try {
    // The plugin may reach the stack's own address for this test (private hosts are blocked otherwise).
    const allow = await page.request.put('/api/settings/web', { data: { ...web, allowed_private_hosts: [...web.allowed_private_hosts, '127.0.0.1'] } })
    expect(allow.ok(), await allow.text()).toBe(true)

    // Install and approve it (as the review would, with the hash of what was shown).
    const installed = await page.request.post('/api/plugins/install/zip', {
      multipart: { file: { name: 'e2e-platform.zip', mimeType: 'application/zip', buffer: zip(PLUGIN_FILES) } },
    })
    expect(installed.ok(), await installed.text()).toBe(true)
    const detail = await installed.json()
    const version = detail.versions.find((v: { version: string }) => v.version === '1.0.0')
    const approved = await page.request.post(`/api/plugins/${PLUGIN_ID}/versions/1.0.0/approve`, { data: { hash: version.hash, enable: true } })
    expect(approved.ok(), await approved.text()).toBe(true)
    const kinds = version.contributions.map((c: { kind: string; risk: string }) => `${c.kind}:${c.risk}`)
    expect(kinds).toEqual(expect.arrayContaining(['ui:low', 'triggers:high', 'secrets:low']))

    const secret = await page.request.put(`/api/plugins/${PLUGIN_ID}/secrets/DEMO_KEY`, { data: { value: SECRET } })
    expect(secret.ok(), await secret.text()).toBe(true)
    expect(await secret.text()).not.toContain(SECRET)

    // Put the widget on Home (a new plugin widget waits hidden in the tray).
    const layout = await page.request.put('/api/settings/home', { data: { layout: [{ id: WIDGET, w: 2, h: 1, hidden: false }], mobile_layout: [] } })
    expect(layout.ok(), await layout.text()).toBe(true)

    // 1. The widget, in its sandboxed frame.
    await page.goto('/home')
    const card = page.locator(`[data-plugin-widget="${WIDGET}"]`)
    await expect(card.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts')
    const frame = card.frameLocator('iframe')
    await expect(frame.getByText('E2E board')).toBeVisible({ timeout: 20_000 })

    // 3. The fetch with the secret went through; the frame never got the value.
    await expect(frame.locator('#fetch')).toHaveText('fetch: 200', { timeout: 20_000 })
    expect(await frame.locator('#answer').textContent()).not.toContain(SECRET)
    expect(await page.content()).not.toContain(SECRET)
    for (const f of page.frames()) expect(await f.content()).not.toContain(SECRET)

    // 2. The Island draws the plugin's state (no plugin HTML in it).
    const island = page.getByTestId('island')
    await expect(island).toContainText('E2E island ready', { timeout: 20_000 })
    await expect(island.locator('iframe')).toHaveCount(0)

    // 4. A signed webhook request runs the script, which updates the widget.
    const hooks = (await (await page.request.get(`/api/plugins/${PLUGIN_ID}/webhooks`)).json()).webhooks as { id: string; url: string }[]
    const signing = (await (await page.request.post(`/api/plugins/${PLUGIN_ID}/webhooks/inbox/secret`)).json()).secret as string
    const body = JSON.stringify({ unread: 3 })
    const stamp = Math.floor(Date.now() / 1000).toString()
    const signature = 'sha256=' + createHmac('sha256', signing).update(`${stamp}.${body}`).digest('hex')
    const answer = await page.request.post(new URL(hooks[0].url).pathname, {
      data: body,
      headers: { 'Content-Type': 'application/json', 'X-Anemo-Timestamp': stamp, 'X-Anemo-Signature': signature },
    })
    expect([200, 202]).toContain(answer.status())
    if (answer.status() === 200) expect(await answer.json()).toEqual({ focus: false, unread: 3 })
    await expect(frame.locator('#stored')).toHaveText('stored: 3', { timeout: 45_000 })
    await expect(frame.locator('#live')).toHaveText('live: 3')

    // Without the signature: the same 404 as for any unknown address.
    const unsigned = await page.request.post(new URL(hooks[0].url).pathname, { data: body, headers: { 'Content-Type': 'application/json' } })
    expect(unsigned.status()).toBe(404)
  } finally {
    await page.request.post('/api/auth/reauth', { data: { password: PASSWORD } }).catch(() => undefined)
    await page.request.delete(`/api/plugins/${PLUGIN_ID}?data=remove`).catch(() => undefined)
    await page.request.put('/api/settings/web', { data: web }).catch(() => undefined)
    await page.request.put('/api/settings/home', { data: { layout: home.layout ?? [], mobile_layout: home.mobile_layout ?? [] } }).catch(() => undefined)
  }
})

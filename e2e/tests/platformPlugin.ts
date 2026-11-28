/**
 * The test plugin of plugin-platform.spec.ts (docs/specs/27-plugin-platform-gaps.md §8): a
 * minimal webhook demo. Never bundled: the spec installs it and removes it again.
 *
 *  - a Home widget that sets the Island's compact state, fetches Anemo's own /api/health
 *    with a secret in a header (the server fills it in; the frame shows the whole answer,
 *    so the test can check the value is in none of it), and shows the `unread` count from
 *    the plugin's store and from `plugin.event`;
 *  - an Island activity (state only, no view);
 *  - a webhook whose script stores the count, broadcasts it and returns `{focus: false}`.
 */
export const PLUGIN_ID = 'e2e.platform'

const manifest = {
  manifestVersion: 1,
  id: PLUGIN_ID,
  version: '1.0.0',
  name: 'E2E platform',
  description: 'A test plugin: a Home widget, the Island, a secret and a webhook.',
  author: { name: 'Anemo e2e' },
  // The stack's own address, seen from its API process (allowed for the test: Settings > Web).
  permissions: ['network:127.0.0.1'],
  secrets: [{ name: 'DEMO_KEY', label: 'Demo key' }],
  contributes: {
    ui: [
      { id: 'board', slot: 'home.widget', title: 'E2E board', icon: 'bell', entry: 'ui/widget.html', sizes: { min: [1, 1], default: [2, 1], max: [3, 2] } },
      { id: 'island', slot: 'island', title: 'E2E island', icon: 'bell' },
    ],
    scripts: [{ id: 'receive', name: 'Receive', file: 'scripts/receive.ts' }],
    triggers: [{ id: 'inbox', webhook: true, script: 'receive' }],
  },
}

const widgetHtml = `<div class="stack" style="padding: 10px">
  <strong>E2E board</strong>
  <span id="stored">stored: -</span>
  <span id="live">live: -</span>
  <span id="fetch">fetch: -</span>
  <pre id="answer" class="small"></pre>
</div>
<script src="widget.js"></script>
`

const widgetJs = `;(async function () {
  await anemo.ready
  const show = (id, text) => { document.getElementById(id).textContent = text }
  const stored = async () => show('stored', 'stored: ' + (await anemo.storage.get('unread')))
  anemo.on('storage.changed', (e) => { if (e.key === 'unread') stored() })
  anemo.on('plugin.event', (e) => { if (e.event === 'unread') show('live', 'live: ' + e.data.unread) })
  await anemo.island.set({ icon: 'bell', text: 'E2E island ready', badge: '1', tone: 'info' })
  await stored()
  try {
    const answer = await anemo.call('http.fetch', {
      url: 'http://127.0.0.1:8080/api/health',
      headers: { 'X-Demo-Key': '{{secret:DEMO_KEY}}' },
    })
    show('fetch', 'fetch: ' + answer.status)
    show('answer', JSON.stringify(answer))
  } catch (err) {
    show('fetch', 'fetch failed: ' + err.code + ' ' + err.message)
  }
})()
`

const receiveTs = `export default async function main(input: any, anemo: any) {
  const body = input.event?.data?.body ?? {}
  const unread = Number.isInteger(body.unread) ? body.unread : 0
  await anemo.api('storage.set', { key: 'unread', value: unread })
  await anemo.api('ui.broadcast', { event: 'unread', data: { unread } })
  return { focus: false, unread }
}
`

export const PLUGIN_FILES: Record<string, string> = {
  'anemo-plugin.json': JSON.stringify(manifest, null, 2),
  'ui/widget.html': widgetHtml,
  'ui/widget.js': widgetJs,
  'scripts/receive.ts': receiveTs,
}

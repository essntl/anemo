import { expect, test } from '@playwright/test'
import { FakeComputer, type FakeJob, jobId } from './fakeDevice'
import { login, signOutAfterEach } from './helpers'

/*
 * The Code page (docs/specs/code-sessions.md): a fake Anemo Desktop shares a Claude Code
 * job over the device WebSocket (docs/device-contracts.md §7), and the page shows it live:
 * in the list under its project, then its todo list, tool calls and result as they come.
 * A watched computer's jobs are ignored. The devices the test adds are deleted again
 * (their jobs go with them), also when the test fails.
 */

signOutAfterEach()

const suffix = () => Date.now().toString(36)

function job(id: string, project: string, prompt: string, state: FakeJob['state'] = 'running'): FakeJob {
  return {
    id,
    device_job_dir: `C:\\anemo-bridge\\jobs\\${id}`,
    project,
    dir: `C:\\dev\\${project}`,
    started: new Date().toISOString(),
    prompt,
    resume_session: null,
    model: null,
    pid: 4242,
    state,
    ended: state === 'running' ? null : new Date().toISOString(),
    branch: 'fix/calc',
    stderr_tail: null,
  }
}

const SESSION = '0b6c3f9e-7d2a-4c41-9a51-5d1f3e2a9c10'

const firstEvents = [
  { type: 'system', subtype: 'init', session_id: SESSION, model: 'claude-opus-5-5', cwd: 'C:\\dev\\calc', tools: ['Bash', 'Read', 'Edit', 'TodoWrite'] },
  {
    type: 'assistant',
    session_id: SESSION,
    parent_tool_use_id: null,
    message: {
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          id: 'toolu_todo1',
          name: 'TodoWrite',
          input: {
            todos: [
              { content: 'Find the bug in add()', status: 'completed', activeForm: 'Finding the bug' },
              { content: 'Run the check', status: 'in_progress', activeForm: 'Running the check' },
            ],
          },
        },
      ],
    },
  },
  {
    type: 'assistant',
    session_id: SESSION,
    parent_tool_use_id: null,
    message: {
      role: 'assistant',
      content: [
        { type: 'text', text: 'The function subtracts instead of adding. Checking it now.' },
        { type: 'tool_use', id: 'toolu_bash1', name: 'Bash', input: { command: 'python -c "import calc; print(calc.add(2, 3))"' } },
      ],
    },
  },
  {
    type: 'user',
    session_id: SESSION,
    parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_bash1', content: '5', is_error: false }] },
    tool_use_result: { stdout: '5', stderr: '', interrupted: false },
  },
]

const lastEvents = [
  {
    type: 'assistant',
    session_id: SESSION,
    parent_tool_use_id: null,
    message: { role: 'assistant', content: [{ type: 'text', text: 'All checks pass now.' }] },
  },
  {
    type: 'result',
    subtype: 'success',
    is_error: false,
    num_turns: 4,
    duration_ms: 18_000,
    total_cost_usd: 0.0421,
    session_id: SESSION,
    result: 'Fixed `add()` in calc.py: https://github.com/essntl/calc/pull/7',
  },
]

test('a shared Claude Code job shows on the Code page and updates live', async ({ page, baseURL }) => {
  await login(page)
  await page.request.put('/api/settings/code', { data: { engine: 'claude' } })
  const s = suffix()
  const project = `e2e-calc-${s}`
  const title = `Fix the add bug ${s}`
  let computer: FakeComputer | undefined
  let watched: FakeComputer | undefined
  try {
    computer = await FakeComputer.connect(page.request, baseURL!, `E2E Code PC ${s}`)
    const id = jobId()
    computer.job(job(id, project, `${title}\n\nThen run the check.`))
    expect(await computer.ackAtLeast(id, 0)).toBe(0)
    computer.events(id, 1, firstEvents)
    expect(await computer.ackAtLeast(id, firstEvents.length)).toBe(firstEvents.length)
    // A repeated frame is stored once: the ack doesn't move.
    computer.events(id, 1, firstEvents.slice(0, 2))
    expect(await computer.ackAtLeast(id, firstEvents.length)).toBe(firstEvents.length)

    await page.goto('/code')
    await expect(page.getByText(project).first()).toBeVisible()
    // The row carries the job's short title from the background model (spec 28 §5); the
    // scripted model titles everything "Fake conversation title", so find it by its project.
    const row = page.getByRole('region', { name: project, exact: true }).getByTestId('code-thread')
    await expect(row).toBeVisible()
    await expect(row).toContainText('Fake conversation title')
    await expect(row).not.toContainText('Then run the check')
    await expect(row.getByText('Running', { exact: true })).toBeVisible()
    await row.click()
    await expect(page).toHaveURL(/\/code\/[0-9a-f-]{36}/)

    // The todo list, the assistant's text and the command it ran.
    await expect(page.getByText('Todo list').first()).toBeVisible()
    await expect(page.getByText('Run the check').first()).toBeVisible()
    await expect(page.getByText('The function subtracts instead of adding.').first()).toBeVisible()
    await expect(page.getByText('python -c "import calc; print(calc.add(2, 3))"').first()).toBeVisible()

    // Live: the rest of the job arrives while the page is open.
    computer.events(id, firstEvents.length + 1, lastEvents)
    const total = firstEvents.length + lastEvents.length
    expect(await computer.ackAtLeast(id, total)).toBe(total)
    computer.job(job(id, project, `${title}\n\nThen run the check.`, 'done'))
    await expect(page.getByText('All checks pass now.').first()).toBeVisible()
    await expect(page.getByText('API-equivalent cost').first()).toBeVisible()
    await expect(page.getByRole('link', { name: /github\.com\/essntl\/calc\/pull\/7|#7/ }).first()).toBeVisible()
    await expect(row.getByText('Done', { exact: true })).toBeVisible()

    // A watched computer's jobs are ignored: no ack, nothing listed.
    watched = await FakeComputer.connect(page.request, baseURL!, `E2E Code watched ${s}`, 'watched')
    const ignored = jobId()
    watched.job(job(ignored, `${project}-watched`, `Ignored ${s}`))
    await page.waitForTimeout(2000)
    expect(watched.lastAck(ignored)).toBeUndefined()
    await page.reload()
    await expect(page.getByRole('region', { name: project, exact: true }).getByTestId('code-thread')).toBeVisible()
    await expect(page.getByText(`Ignored ${s}`)).toHaveCount(0)
  } finally {
    await computer?.remove()
    await watched?.remove()
  }
})

test('the usage indicator, and a message for a running job delivered at its next step', async ({ page, baseURL }) => {
  await login(page)
  await page.request.put('/api/settings/code', { data: { engine: 'claude' } })
  const s = suffix()
  const project = `e2e-queue-${s}`
  const title = `Refactor the parser ${s}`
  let computer: FakeComputer | undefined
  try {
    computer = await FakeComputer.connect(page.request, baseURL!, `E2E Queue PC ${s}`)
    // Anemo Desktop 1.9.0: it lets Anemo start jobs, and they take messages while they run.
    computer.offer({ control: true, code_start: true, code_input: true })
    computer.answer = (command) => ({ job_id: command.job_id, message_id: command.message_id, state: 'sent' })
    const id = jobId()
    computer.job({ ...job(id, project, title), input: true })
    expect(await computer.ackAtLeast(id, 0)).toBe(0)
    const resetsAt = Math.floor(Date.now() / 1000) + 3 * 3600
    const events = [
      { type: 'system', subtype: 'init', session_id: SESSION, model: 'claude-opus-5-5' },
      { type: 'user', message: { role: 'user', content: title }, isReplay: true, uuid: 'prompt-echo', session_id: SESSION },
      {
        type: 'rate_limit_event',
        rate_limit_info: {
          status: 'allowed', resetsAt, rateLimitType: 'five_hour',
          unifiedWindows: {
            five_hour: { utilization: 0.49, resetsAt, status: 'allowed' },
            seven_day: { utilization: 0.25, resetsAt: resetsAt + 86400, status: 'allowed' },
          },
        },
      },
      {
        type: 'assistant', session_id: SESSION, parent_tool_use_id: null,
        message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_sleep', name: 'Bash', input: { command: 'npm test' } }] },
      },
    ]
    computer.events(id, 1, events)
    expect(await computer.ackAtLeast(id, events.length)).toBe(events.length)

    await page.goto('/code')
    await page.getByRole('region', { name: project, exact: true }).getByTestId('code-thread').click()
    // The usage shows in the thread's header (and the list's); the event isn't a step of the job.
    await expect(page.getByTestId('code-usage').first()).toContainText('49%')
    await expect(page.getByTestId('code-usage').first()).toContainText('25%')
    await expect(page.getByText('Event: rate_limit_event')).toHaveCount(0)

    // A message while it runs goes to the job at once; Claude Code takes it in at its next step.
    await page.getByRole('textbox', { name: 'Message for this job' }).fill('Keep the old API working too.')
    await page.getByRole('button', { name: 'Queue message' }).click()
    const sent = await computer.command('code_input')
    expect(sent).toMatchObject({ job_id: id, prompt: 'Keep the old API working too.', now: false })
    await expect(page.getByTestId('queued-message')).toContainText('Queued: Claude Code takes it in after its current step')

    computer.events(id, events.length + 1, [
      { type: 'user', session_id: SESSION, parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_sleep', content: 'ok' }] } },
      { type: 'user', message: { role: 'user', content: 'Keep the old API working too.' }, isReplay: true, uuid: sent.message_id, session_id: SESSION },
    ])
    await expect(page.getByTestId('delivered-message')).toContainText('Keep the old API working too.')
    await expect(page.getByTestId('delivered-message')).toContainText('Delivered')
    await expect(page.getByTestId('queued-message')).toHaveCount(0)
  } finally {
    await computer?.remove()
  }
})


test('a Claude Code command from the new-job box, and a job started with effort and a sub-agent model (spec 45)', async ({ page, baseURL }) => {
  await login(page)
  await page.request.put('/api/settings/code', { data: { engine: 'claude' } })
  const s = suffix()
  const project = `e2e-cmd-${s}`
  const name = `E2E Command PC ${s}`
  let computer: FakeComputer | undefined
  try {
    // Anemo Desktop 1.11.0: runs allowlisted commands and takes effort and the sub-agents' model.
    computer = await FakeComputer.connect(page.request, baseURL!, name, 'trusted', { version: '1.11.0', capabilities: ['code.commands', 'code.options'] })
    computer.offer({ control: true, code_start: true })
    const started = jobId()
    computer.answer = (command) => {
      if (command.action === 'code_projects') return { projects: [{ name: project, dir: `C:\\dev\\${project}`, remote: null }], remote: [], note: null }
      if (command.action === 'code_command') {
        return { command: command.command, text: 'Current session: 25% used · resets 6pm (UTC)\nCurrent week (all models): 40% used\n\nWhat\'s contributing to your usage?\n\nLast 24h · 12 requests · 1 sessions\n  80%  Start fresh when you switch tasks · run /clear' }
      }
      if (command.action === 'code_start') return { job_id: started, dir: `C:\\dev\\${project}`, project }
      throw new Error(`unexpected ${command.action}`)
    }

    await page.goto('/code')
    await page.getByRole('button', { name: 'New job' }).click()
    const dialog = page.getByRole('dialog', { name: 'New Claude Code job' })
    await dialog.getByRole('combobox', { name: 'Computer', exact: true }).click()
    await page.getByRole('option', { name, exact: true }).click()

    // "/" lists the commands; /usage runs on the computer, without a job.
    const prompt = dialog.getByRole('textbox', { name: 'Prompt' })
    await prompt.fill('/us')
    await expect(page.getByRole('listbox', { name: 'Claude Code commands' })).toContainText('/usage')
    await prompt.press('Enter')
    const panel = page.getByTestId('code-command-panel')
    await expect(panel).toContainText('Current session: 25% used')
    expect(await computer.command('code_command')).toMatchObject({ command: 'usage' })
    expect(computer.commands.some((c) => c.action === 'code_start')).toBe(false)
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)

    // A job with effort and the sub-agents' model: both go to the computer.
    await dialog.getByRole('combobox', { name: /^Project/ }).fill(project)
    await prompt.fill('Fix the flaky test')
    await dialog.getByRole('combobox', { name: 'Effort', exact: true }).click()
    await page.getByRole('option', { name: 'Extra high' }).click()
    await dialog.getByRole('combobox', { name: 'Sub-agents’ model' }).click()
    await page.getByRole('option', { name: 'Haiku' }).click()
    await dialog.getByRole('button', { name: 'Start job' }).click()
    expect(await computer.command('code_start')).toMatchObject({ project, prompt: 'Fix the flaky test', effort: 'xhigh', subagent_model: 'haiku' })
    await expect(page).toHaveURL(/\/code\/[0-9a-f-]{36}/)
    await expect(page.getByText('Extra high', { exact: true }).first()).toBeVisible()
  } finally {
    await computer?.remove()
  }
})

test('first-run setup prompt, switching to Antigravity, and running an Antigravity job live', async ({ page, baseURL }) => {
  await login(page)
  const s = suffix()
  const project = `e2e-agy-${s}`
  const name = `E2E Agy PC ${s}`
  let computer: FakeComputer | undefined
  try {
    computer = await FakeComputer.connect(page.request, baseURL!, name, 'trusted', {
      version: '1.12.0',
      capabilities: ['code.commands', 'code.options', 'code.engines'],
    })
    computer.offer({ control: true, code_start: true, code_engines: ['claude', 'antigravity'] })
    const started = jobId()
    computer.answer = (command) => {
      if (command.action === 'code_projects') return { projects: [{ name: project, dir: `/dev/${project}`, remote: null }], remote: [], note: null }
      if (command.action === 'code_start') return { job_id: started, dir: `/dev/${project}`, project }
      throw new Error(`unexpected ${command.action}`)
    }

    // Present an unconfigured default engine to this tab only, so parallel E2E workers
    // visiting /code don't get intercepted by the first-run setup modal.
    let picked = false
    await page.route('**/api/settings', async (route) => {
      const response = await route.fetch()
      if (picked) {
        await route.fulfill({ response })
        return
      }
      const data = (await response.json()) as { code: Record<string, unknown> }
      await route.fulfill({ response, json: { ...data, code: { ...data.code, engine: '' } } })
    })

    await page.goto('/code')
    // First-run setup dialog opens automatically when no engine has been picked yet.
    const setup = page.getByRole('dialog', { name: 'Set up coding' })
    await expect(setup).toBeVisible()
    await expect(setup.getByTestId('setup-card-antigravity')).toContainText(name)
    picked = true
    await setup.getByRole('button', { name: 'Use Antigravity' }).click()
    await expect(setup).toHaveCount(0)

    // Segmented engine switcher shows Antigravity active (persisted via PUT /api/settings/code).
    const switcher = page.getByTestId('code-engine-switch')
    await expect(switcher.getByRole('radio', { name: 'Antigravity' })).toHaveAttribute('aria-checked', 'true')

    // Start an Antigravity job.
    await page.getByRole('button', { name: 'New job' }).click()
    const dialog = page.getByRole('dialog', { name: 'New Antigravity job' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('combobox', { name: 'Sub-agents’ model' })).toHaveCount(0)
    await dialog.getByRole('combobox', { name: 'Computer', exact: true }).click()
    await page.getByRole('option', { name, exact: true }).click()
    await dialog.getByRole('combobox', { name: /^Project/ }).fill(project)
    await dialog.getByRole('textbox', { name: 'Prompt' }).fill('Add Antigravity tests')
    await dialog.getByRole('button', { name: 'Start job' }).click()
    expect(await computer.command('code_start')).toMatchObject({
      engine: 'antigravity',
      project,
      prompt: 'Add Antigravity tests',
    })
    await expect(page).toHaveURL(/\/code\/[0-9a-f-]{36}/)

    // Live message box is hidden while an Antigravity job is running.
    await expect(page.getByRole('textbox', { name: 'Message for this job' })).toHaveCount(0)

    // Stream Antigravity init, step_update deltas, tool, and result events live.
    computer.events(started, 1, [
      { event: 'init', conversation_id: 'agy-conv-1', init: { model: 'gemini-4-neon-high', cwd: `/dev/${project}` } },
      { event: 'step_update', step_update: { step_index: 1, agent_response: { text_delta: 'Running ' } } },
      { event: 'step_update', step_update: { step_index: 1, agent_response: { text_delta: 'checks now.' } } },
      { event: 'step_update', step_update: { step_index: 2, tool: { tool_name: 'run_command', parameters: { command: 'pytest -q' }, output: '12 passed', status: 'DONE' } } },
      { event: 'result', result: { conversation_id: 'agy-conv-1', status: 'SUCCESS', response: 'All 12 tests pass.', duration_seconds: 2.5, num_turns: 1 } },
    ])
    expect(await computer.ackAtLeast(started, 5)).toBe(5)
    computer.job({ ...job(started, project, 'Add Antigravity tests', 'done'), engine: 'antigravity' })
    await expect(page.getByText('Running checks now.').first()).toBeVisible()
    await expect(page.getByText('pytest -q').first()).toBeVisible()
    await expect(page.getByText('All 12 tests pass.').first()).toBeVisible()
    // Follow-up box appears once done with a conversation_id.
    await expect(page.getByRole('textbox', { name: 'Follow-up' })).toBeVisible()

    // Switch back to Claude Code via header toggle.
    await switcher.getByRole('radio', { name: 'Claude Code' }).click()
    await expect(switcher.getByRole('radio', { name: 'Claude Code' })).toHaveAttribute('aria-checked', 'true')
  } finally {
    await page.request.put('/api/settings/code', { data: { engine: 'claude' } }).catch(() => undefined)
    await computer?.remove()
  }
})

test('OpenCode job with Anemo Provider proxy, local model discovery, live timeline, and follow-up', async ({ page, baseURL }) => {
  await login(page)
  await page.request.put('/api/settings/code', { data: { engine: 'claude' } })
  const s = suffix()
  const project = `e2e-oc-${s}`
  const name = `E2E OpenCode PC ${s}`
  let computer: FakeComputer | undefined
  try {
    computer = await FakeComputer.connect(page.request, baseURL!, name, 'trusted', {
      version: '1.13.0',
      capabilities: ['code.commands', 'code.options', 'code.engines', 'code.opencode'],
    })
    computer.offer({ control: true, code_start: true, code_engines: ['claude', 'antigravity', 'opencode'] })
    const firstId = jobId()
    const followId = jobId()
    let startCount = 0
    computer.answer = (command) => {
      if (command.action === 'code_projects') return { projects: [{ name: project, dir: `/dev/${project}`, remote: null }], remote: [], note: null }
      if (command.action === 'code_command' && command.engine === 'opencode' && command.command === 'models') {
        return { command: 'models', engine: 'opencode', text: 'ollama/qwen3-coder:30b\nopenai/gpt-4o\n' }
      }
      if (command.action === 'code_start') {
        startCount += 1
        return { job_id: startCount === 1 ? firstId : followId, dir: `/dev/${project}`, project }
      }
      throw new Error(`unexpected ${command.action}`)
    }

    await page.goto('/code')
    const switcher = page.getByTestId('code-engine-switch')
    await switcher.getByRole('radio', { name: 'OpenCode' }).click()
    await expect(switcher.getByRole('radio', { name: 'OpenCode' })).toHaveAttribute('aria-checked', 'true')

    // Open New OpenCode job dialog and verify both Anemo Provider & computer local models appear.
    await page.getByRole('button', { name: 'New job' }).click()
    const dialog = page.getByRole('dialog', { name: 'New OpenCode job' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('combobox', { name: 'Sub-agents’ model' })).toHaveCount(0)
    await dialog.getByRole('combobox', { name: 'Computer', exact: true }).click()
    await page.getByRole('option', { name, exact: true }).click()
    await dialog.getByRole('combobox', { name: /^Project/ }).fill(project)
    await dialog.getByRole('textbox', { name: 'Prompt' }).fill('Fix parser bug with OpenCode')

    await dialog.getByRole('combobox', { name: 'Model', exact: true }).click()
    await expect(page.getByRole('option', { name: /qwen3-coder:30b · Ollama \(local\)/ })).toBeVisible()
    const anemoOption = page.getByRole('option', { name: /echo.*Fake models/i }).first()
    await expect(anemoOption).toBeVisible()
    await anemoOption.click()

    await dialog.getByRole('button', { name: 'Start job' }).click()
    const startCmd = await computer.command('code_start')
    expect(startCmd).toMatchObject({ engine: 'opencode', project, prompt: 'Fix parser bug with OpenCode' })
    expect(String(startCmd.model ?? '')).toMatch(/^anemo\//)
    const proxy = startCmd.opencode_proxy as { protocol: string; token: string; model_id: string } | undefined
    expect(proxy).toBeTruthy()
    expect(proxy!.protocol).toBe('openai')
    expect(proxy!.token).toBeTruthy()

    // Verify the job-scoped LLM proxy accepts the ephemeral token while the job runs.
    const proxyRes = await page.request.post('/api/code/llm-proxy/openai/v1/chat/completions', {
      headers: { Authorization: `Bearer ${proxy!.token}` },
      data: { model: proxy!.model_id, messages: [{ role: 'user', content: 'hi' }], stream: false },
    })
    expect(proxyRes.status()).toBe(200)

    await expect(page).toHaveURL(/\/code\/[0-9a-f-]{36}/)
    // Live stdin box is hidden while an OpenCode job runs.
    await expect(page.getByRole('textbox', { name: 'Message for this job' })).toHaveCount(0)

    // Stream OpenCode NDJSON events live and mark the job done.
    const ocSession = 'ses_e2e_oc_1'
    computer.events(firstId, 1, [
      { type: 'step_start', sessionID: ocSession, part: { model: String(startCmd.model), cwd: `/dev/${project}` } },
      { type: 'reasoning', sessionID: ocSession, part: { text: 'Checking edge cases first.' } },
      {
        type: 'tool_use',
        sessionID: ocSession,
        part: {
          callID: 'oc_c1',
          tool: 'bash',
          state: { status: 'completed', input: { command: 'pytest -q' }, output: '8 passed' },
        },
      },
      { type: 'text', sessionID: ocSession, part: { text: 'Fixed the parser and all 8 tests pass.' } },
      { type: 'step_finish', sessionID: ocSession, part: { reason: 'stop', cost: 0.04, tokens: { input: 200, output: 80, cache: { read: 50, write: 0 } } } },
    ])
    expect(await computer.ackAtLeast(firstId, 5)).toBe(5)
    computer.job({ ...job(firstId, project, 'Fix parser bug with OpenCode', 'done'), engine: 'opencode', model: String(startCmd.model) })

    await expect(page.getByText('OpenCode started').first()).toBeVisible()
    await expect(page.getByText('pytest -q').first()).toBeVisible()
    await expect(page.getByText('Fixed the parser and all 8 tests pass.').first()).toBeVisible()
    await expect(page.getByText('Finished', { exact: true }).first()).toBeVisible()
    await expect(page.getByText('$0.04').first()).toBeVisible()
    await expect(page.getByText('API-equivalent cost')).toHaveCount(0)

    // Ephemeral proxy token is revoked immediately once the job finishes.
    const revokedRes = await page.request.post('/api/code/llm-proxy/openai/v1/chat/completions', {
      headers: { Authorization: `Bearer ${proxy!.token}` },
      data: { model: proxy!.model_id, messages: [{ role: 'user', content: 'after done' }], stream: false },
    })
    expect(revokedRes.status()).toBe(401)

    // Follow-up inherits engine=opencode, resume_session, and mints a fresh proxy token.
    const followBox = page.getByRole('textbox', { name: 'Follow-up' })
    await expect(followBox).toBeVisible()
    await followBox.fill('Now add one more edge-case test')
    await page.getByRole('button', { name: 'Send' }).click()
    await expect.poll(() => computer!.commands.filter((c) => c.action === 'code_start').length).toBe(2)
    const followCmd = computer.commands.filter((c) => c.action === 'code_start')[1]
    expect(followCmd).toMatchObject({ engine: 'opencode', resume_session: ocSession, prompt: 'Now add one more edge-case test' })
    const followProxy = followCmd.opencode_proxy as { token: string } | undefined
    expect(followProxy?.token).toBeTruthy()
    expect(followProxy?.token).not.toBe(proxy!.token)
  } finally {
    await page.request.put('/api/settings/code', { data: { engine: 'claude' } }).catch(() => undefined)
    await computer?.remove()
  }
})

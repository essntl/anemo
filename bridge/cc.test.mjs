// node --test bridge/cc.test.mjs   (Node 18+). Runs on Windows, macOS and Linux with a fake Claude Code.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  AGY_COMMANDS,
  BridgeError,
  COMMANDS,
  ENGINES,
  IS_WINDOWS,
  JOB_ID,
  agyArgs,
  agyCommandArgs,
  cancelJob,
  claudeArgs,
  commandArgs,
  config,
  findAgy,
  formatEvent,
  isAlive,
  jobState,
  localIso,
  main,
  newJobId,
  parseArgs,
  readMeta,
  resolveProject,
  runCommand,
  startJob,
  subagentEnv,
} from './cc.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const FAKE = path.join(here, 'fixtures', 'fake-claude.mjs')
const FAKE_AGY = path.join(here, 'fixtures', 'fake-agy.mjs')
let root
let cfg

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'anemo-bridge-'))
  cfg = config({
    ANEMO_DEV_ROOT: path.join(root, 'dev'),
    ANEMO_JOBS_DIR: path.join(root, 'jobs'),
    ANEMO_CLAUDE: FAKE,
    ANEMO_AGY: FAKE_AGY,
    ANEMO_GITHUB_OWNER: 'nobody',
  })
  fs.mkdirSync(path.join(cfg.devRoot, 'anemo'), { recursive: true })
  fs.mkdirSync(path.join(cfg.devRoot, 'my-site'), { recursive: true })
  fs.mkdirSync(path.join(cfg.devRoot, 'my-shop'), { recursive: true })
})

after(() => fs.rmSync(root, { recursive: true, force: true }))

async function until(check, ms = 10_000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.fail('timed out')
}

test('job ids have the contract format', () => {
  const id = newJobId(new Date(2026, 10, 24, 9, 5, 7))
  assert.match(id, /^20261124-090507-[a-z0-9]{4}$/)
  assert.match(id, JOB_ID)
})

test('started is ISO 8601 with the local offset', () => {
  assert.match(localIso(new Date()), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$/)
})

test('the default folders are per system', () => {
  const plain = config({})
  if (process.platform === 'win32') {
    assert.equal(plain.devRoot, 'C:\\dev')
    assert.equal(plain.jobsDir, 'C:\\anemo-bridge\\jobs')
  } else {
    assert.equal(plain.devRoot, path.join(os.homedir(), 'dev'))
    assert.equal(plain.jobsDir, path.join(os.homedir(), 'anemo-bridge', 'jobs'))
  }
})

test('claude gets the same arguments as from Anemo Desktop, values checked', () => {
  assert.deepEqual(claudeArgs({}), ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'bypassPermissions'])
  assert.deepEqual(claudeArgs({ resume: 's-1', model: 'opus', maxTurns: 5 }).slice(6), ['--resume', 's-1', '--model', 'opus', '--max-turns', '5'])
  assert.throws(() => claudeArgs({ model: 'opus; rm -rf /' }), BridgeError)
  assert.throws(() => claudeArgs({ resume: 'a b' }), BridgeError)
  assert.throws(() => claudeArgs({ maxTurns: 501 }), BridgeError)
  assert.deepEqual(claudeArgs({ effort: 'xhigh' }).slice(6), ['--effort', 'xhigh'])
  assert.throws(() => claudeArgs({ effort: 'ultra' }), BridgeError)
  assert.throws(() => claudeArgs({ effort: 'high --dangerously' }), BridgeError)
})

test('a sub-agent model is forced through the environment, only from the list', () => {
  assert.deepEqual(subagentEnv(null), {})
  assert.deepEqual(subagentEnv('sonnet'), { CLAUDE_CODE_SUBAGENT_MODEL: 'sonnet', CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1' })
  assert.throws(() => subagentEnv('claude-opus-5-5'), BridgeError)
})

test('commands: only the allowlist, never free text; no session saved; a job\'s /context as a fork', () => {
  assert.deepEqual(COMMANDS, ['usage', 'context', 'mcp'])
  assert.deepEqual(commandArgs('usage'), ['-p', '/usage', '--output-format', 'json', '--no-session-persistence'])
  assert.deepEqual(commandArgs('context', { session: 's-1' }).slice(5), ['--resume', 's-1', '--fork-session'])
  for (const bad of ['compact', 'clear', 'init', 'usage now', '/usage', 'cost', '']) assert.throws(() => commandArgs(bad), BridgeError)
  assert.throws(() => commandArgs('usage', { session: 's-1' }), /Only \/context/)
  assert.throws(() => commandArgs('context', { session: 'a b' }), BridgeError)
  assert.ok(!commandArgs('context', { session: 's-1' }).includes('bypassPermissions'))
})

test('the command line is parsed', () => {
  assert.deepEqual(parseArgs(['start', '--project', 'x', '--new', '--max-turns', '3']), {
    command: 'start',
    options: { project: 'x', new: true, maxTurns: '3' },
  })
  assert.throws(() => parseArgs(['start', 'stray']), BridgeError)
})

test('projects resolve as in cc.ps1', () => {
  const none = () => []
  assert.equal(resolveProject(cfg, 'Anemo', false, none), path.join(cfg.devRoot, 'anemo'))
  assert.equal(resolveProject(cfg, 'site', false, none), path.join(cfg.devRoot, 'my-site'))
  assert.throws(() => resolveProject(cfg, 'my', false, none), /Several local projects match/)
  assert.throws(() => resolveProject(cfg, 'nothing-like-it', false, none), /No project matches/)
  assert.throws(() => resolveProject(cfg, '..', true, none), BridgeError)
})

test('a job is started detached in the folder format and ends done', async () => {
  const dir = path.join(cfg.devRoot, 'anemo')
  const job = startJob(cfg, { prompt: 'Grüße, list the files', dir, model: 'opus', effort: 'high', subagentModel: 'haiku' })

  assert.match(job.id, JOB_ID)
  const files = fs.readdirSync(job.jobDir).sort()
  assert.deepEqual(files, ['err.txt', 'meta.json', 'out.jsonl', 'prompt.txt'])
  assert.equal(fs.readFileSync(path.join(job.jobDir, 'prompt.txt'), 'utf8'), 'Grüße, list the files')
  const meta = readMeta(job.jobDir)
  assert.deepEqual(Object.keys(meta), ['id', 'pid', 'dir', 'resume', 'started', 'prompt_preview', 'model', 'effort', 'subagent_model'])
  assert.equal(meta.id, job.id)
  assert.equal(meta.effort, 'high')
  assert.equal(meta.subagent_model, 'haiku')
  assert.equal(meta.pid, job.pid)
  assert.equal(meta.dir, dir)
  assert.equal(meta.model, 'opus')

  await until(() => jobState(job.jobDir).state === 'done')
  const state = jobState(job.jobDir)
  assert.equal(state.session_id, 'sess-1')
  assert.equal(state.result.result, 'Done.')
  const init = state.events[0]
  assert.equal(fs.realpathSync(init.cwd), fs.realpathSync(dir)) // it ran in the project folder
  assert.deepEqual(init.args.slice(-4), ['--model', 'opus', '--effort', 'high'])
  assert.deepEqual(init.subagent_env, ['haiku', '1'])
  assert.equal(fs.readFileSync(path.join(job.jobDir, 'err.txt'), 'utf8'), 'a warning\n')

  const lines = []
  await main(['status', '--id', job.id], cfg, (l) => lines.push(l))
  assert.match(lines.join('\n'), /state: done[\s\S]*--- result ---\nDone\./)
  lines.length = 0
  await main(['list'], cfg, (l) => lines.push(l))
  assert.ok(lines.some((l) => l.startsWith(job.id) && l.includes('done')))
  lines.length = 0
  await main(['log', '--id', job.id], cfg, (l) => lines.push(l))
  assert.ok(lines.some((l) => l.startsWith('AI: You said: Grüße')))
  assert.equal((await cancelJob(cfg, job.id)), 'done') // already ended: nothing to cancel
})

test('cancel writes the marker and ends the whole process tree', async () => {
  const pidFile = path.join(root, 'child.pid')
  process.env.FAKE_CLAUDE_SLEEP_MS = '60000'
  process.env.FAKE_CLAUDE_CHILD_PID_FILE = pidFile
  let job
  try {
    job = startJob(cfg, { prompt: 'take your time', dir: path.join(cfg.devRoot, 'anemo') })
  } finally {
    delete process.env.FAKE_CLAUDE_SLEEP_MS
    delete process.env.FAKE_CLAUDE_CHILD_PID_FILE
  }
  await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').length > 0)
  const grandchild = Number(fs.readFileSync(pidFile, 'utf8'))
  assert.equal(jobState(job.jobDir).state, 'running')

  assert.equal(await cancelJob(cfg, job.id), 'cancelled')

  assert.ok(fs.existsSync(path.join(job.jobDir, 'cancelled')))
  await until(() => !isAlive(job.pid) && !isAlive(grandchild))
  assert.equal(jobState(job.jobDir).state, 'cancelled')
})

test('bad ids are refused', async () => {
  await assert.rejects(main(['status', '--id', '../etc'], cfg, () => {}), /not a job id/)
  await assert.rejects(main(['cancel', '--id', '20261124-101500-zzzz'], cfg, () => {}), /There is no job/)
})

test('a command runs with the allowlisted name; /context of a job resumes its session as a fork in its folder', async () => {
  const lines = []
  await main(['command', '--name', 'usage'], cfg, (l) => lines.push(l))
  assert.match(lines[0], /^\/usage in .* with --output-format json --no-session-persistence$/)
  await assert.rejects(main(['command', '--name', 'compact'], cfg, () => {}), /Unknown command 'compact'/)

  const dir = path.join(cfg.devRoot, 'my-site')
  const job = startJob(cfg, { prompt: 'hello', dir })
  await until(() => jobState(job.jobDir).state === 'done')
  const text = runCommand(cfg, { name: 'context', jobId: job.id })
  assert.match(text, /^\/context in .*my-site with .*--resume sess-1 --fork-session$/)
  // A plain start keeps meta.json as before (no effort or sub-agent keys).
  assert.deepEqual(Object.keys(readMeta(job.jobDir)), ['id', 'pid', 'dir', 'resume', 'started', 'prompt_preview', 'model'])
})

test('engines, config.agy, and findAgy', () => {
  assert.deepEqual(ENGINES, ['claude', 'antigravity', 'opencode'])
  assert.deepEqual(AGY_COMMANDS, ['usage', 'models'])
  assert.equal(config({}).agy, null)
  assert.equal(config({ ANEMO_AGY: '/custom/bin/agy' }).agy, '/custom/bin/agy')

  assert.equal(findAgy({ agy: '/custom/bin/agy', home: root }), '/custom/bin/agy')

  const fakeHome = path.join(root, 'agy-home')
  const localAgy = path.join(fakeHome, '.local', 'bin', IS_WINDOWS ? 'agy.exe' : 'agy')
  fs.mkdirSync(path.dirname(localAgy), { recursive: true })
  fs.writeFileSync(localAgy, '')
  assert.equal(findAgy({ agy: null, home: fakeHome }), localAgy)

  const emptyHome = path.join(root, 'empty-home')
  fs.mkdirSync(emptyHome, { recursive: true })
  const systemAgyExists = !IS_WINDOWS && (fs.existsSync('/opt/homebrew/bin/agy') || fs.existsSync('/usr/local/bin/agy'))
  if (!systemAgyExists) {
    const oldPath = process.env.PATH
    process.env.PATH = ''
    try {
      assert.throws(() => findAgy({ agy: null, home: emptyHome }), /Antigravity CLI \(agy\) isn't on PATH; set ANEMO_AGY to its full path/)
    } finally {
      process.env.PATH = oldPath
    }
  }
})

test('agy gets stream-json and permission arguments, values checked', () => {
  assert.deepEqual(agyArgs({}), ['--input-format', 'stream-json', '--output-format', 'stream-json', '--dangerously-skip-permissions'])
  assert.deepEqual(
    agyArgs({ resume: 'agy-conv-1', model: 'gemini-4-neon-high', effort: 'high' }).slice(5),
    ['--conversation', 'agy-conv-1', '--model', 'gemini-4-neon-high', '--effort', 'high'],
  )
  assert.throws(() => agyArgs({ resume: 'bad id' }), BridgeError)
  assert.throws(() => agyArgs({ model: 'gemini; rm -rf /' }), BridgeError)
  assert.throws(() => agyArgs({ effort: 'ultra' }), BridgeError)
  assert.throws(() => agyArgs({ effort: 'high --dangerously' }), BridgeError)
})

test('agyCommandArgs only allows AGY_COMMANDS and never skips permissions', () => {
  assert.deepEqual(agyCommandArgs('usage'), ['usage', '--output-format', 'json'])
  assert.deepEqual(agyCommandArgs('models'), ['models'])
  for (const name of AGY_COMMANDS) {
    assert.ok(!agyCommandArgs(name).includes('--dangerously-skip-permissions'))
  }
  for (const bad of ['context', 'mcp', 'compact', 'usage now', '/usage', '']) {
    assert.throws(() => agyCommandArgs(bad), BridgeError)
  }
})

test('an antigravity job writes prompt.txt and prompt.jsonl, records engine, ends done, and formats logs', async () => {
  const dir = path.join(cfg.devRoot, 'anemo')
  const job = startJob(cfg, {
    prompt: 'Grüße, inspect the repo',
    dir,
    engine: 'antigravity',
    resume: 'agy-prev-1',
    model: 'gemini-4-neon-high',
    effort: 'high',
  })

  assert.match(job.id, JOB_ID)
  const files = fs.readdirSync(job.jobDir).sort()
  assert.deepEqual(files, ['err.txt', 'meta.json', 'out.jsonl', 'prompt.jsonl', 'prompt.txt'])
  assert.equal(fs.readFileSync(path.join(job.jobDir, 'prompt.txt'), 'utf8'), 'Grüße, inspect the repo')
  const promptJsonl = fs.readFileSync(path.join(job.jobDir, 'prompt.jsonl'), 'utf8')
  assert.ok(promptJsonl.endsWith('\n'))
  assert.deepEqual(JSON.parse(promptJsonl.trim()), { event: 'user', message: { content: 'Grüße, inspect the repo' } })

  const meta = readMeta(job.jobDir)
  assert.equal(meta.engine, 'antigravity')
  assert.equal(meta.id, job.id)
  assert.equal(meta.dir, dir)
  assert.equal(meta.resume, 'agy-prev-1')
  assert.equal(meta.model, 'gemini-4-neon-high')
  assert.equal(meta.effort, 'high')

  await until(() => jobState(job.jobDir).state === 'done')
  const state = jobState(job.jobDir)
  assert.equal(state.engine, 'antigravity')
  assert.equal(state.session_id, 'agy-conv-1')
  assert.equal(state.result.event, 'result')
  assert.equal(state.result.result.status, 'SUCCESS')
  assert.equal(state.result.result.response, 'done')

  const initEvent = state.events[0]
  assert.equal(initEvent.event, 'init')
  assert.equal(fs.realpathSync(initEvent.init.cwd), fs.realpathSync(dir))
  assert.equal(initEvent.init.model, 'gemini-4-neon-high')
  assert.equal(initEvent.init.disable_auto_update, 'true')
  assert.deepEqual(initEvent.init.prompt_event, { event: 'user', message: { content: 'Grüße, inspect the repo' } })
  assert.deepEqual(initEvent.init.argv, [
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--dangerously-skip-permissions',
    '--conversation',
    'agy-prev-1',
    '--model',
    'gemini-4-neon-high',
    '--effort',
    'high',
  ])

  const statusLines = []
  await main(['status', '--id', job.id], cfg, (l) => statusLines.push(l))
  const statusOut = statusLines.join('\n')
  assert.match(statusOut, /engine: antigravity/)
  assert.match(statusOut, /state: done/)
  assert.match(statusOut, /session_id: agy-conv-1/)
  assert.match(statusOut, /--- result ---\ndone/)

  const logLines = []
  await main(['log', '--id', job.id], cfg, (l) => logLines.push(l))
  assert.ok(logLines.some((l) => l.startsWith('INIT (agy-conv-1')))
  assert.ok(logLines.includes('AI: done'))
  assert.ok(logLines.some((l) => l.startsWith('RESULT (SUCCESS, 0s, 1 turns, 120 tokens)')))
})

test('a failed antigravity job ends in failed state', async () => {
  const dir = path.join(cfg.devRoot, 'my-site')
  process.env.FAKE_AGY_FAIL = '1'
  let job
  try {
    job = startJob(cfg, { prompt: 'cause an error', dir, engine: 'antigravity' })
  } finally {
    delete process.env.FAKE_AGY_FAIL
  }
  await until(() => jobState(job.jobDir).state === 'failed')
  const state = jobState(job.jobDir)
  assert.equal(state.state, 'failed')
  assert.equal(state.session_id, 'agy-conv-1')
  assert.equal(state.result.result.status, 'ERROR')
})

test('antigravity rejects --subagent-model and unknown engines cleanly', async () => {
  const dir = path.join(cfg.devRoot, 'anemo')
  assert.throws(
    () => startJob(cfg, { prompt: 'hello', dir, engine: 'antigravity', subagentModel: 'haiku' }),
    (err) => err instanceof BridgeError && err.message === '--subagent-model is only supported for Claude Code',
  )
  await assert.rejects(
    main(['start', '--project', 'anemo', '--prompt', 'hello', '--engine', 'antigravity', '--subagent-model', 'sonnet'], cfg, () => {}),
    /--subagent-model is only supported for Claude Code/,
  )
  assert.throws(() => startJob(cfg, { prompt: 'hello', dir, engine: 'unknown' }), BridgeError)
  assert.throws(() => runCommand(cfg, { name: 'usage', engine: 'unknown' }), BridgeError)
})

test('antigravity start works through CLI main() with --engine antigravity', async () => {
  const lines = []
  await main(['start', '--project', 'my-shop', '--prompt', 'via cli', '--engine', 'antigravity'], cfg, (l) => lines.push(l))
  const m = /started job (\S+)/.exec(lines[0])
  assert.ok(m)
  const jobDir = path.join(cfg.jobsDir, m[1])
  assert.equal(readMeta(jobDir).engine, 'antigravity')
  await until(() => jobState(jobDir).state === 'done')
})

test('antigravity commands: usage and models work, reject --id, reject disallowed commands, and report failures', async () => {
  const usageLines = []
  await main(['command', '--engine', 'antigravity', '--name', 'usage'], cfg, (l) => usageLines.push(l))
  const usage = JSON.parse(usageLines[0])
  assert.equal(usage.command.data.groups[0].id, 'gemini')
  assert.equal(usage.command.data.groups[0].buckets[0].remaining_fraction, 0.8)

  const modelsLines = []
  await main(['command', '--engine', 'antigravity', '--name', 'models'], cfg, (l) => modelsLines.push(l))
  assert.equal(modelsLines[0], 'gemini-4-neon-high             Gemini 4 Neon (High)')

  assert.throws(() => runCommand(cfg, { name: 'usage', engine: 'antigravity', jobId: '20261124-101500-ab12' }), BridgeError)
  assert.throws(() => runCommand(cfg, { name: 'models', engine: 'antigravity', jobId: '20261124-101500-ab12' }), BridgeError)
  await assert.rejects(main(['command', '--engine', 'antigravity', '--name', 'context'], cfg, () => {}), /Unknown command 'context'/)

  process.env.FAKE_AGY_CMD_FAIL = '1'
  try {
    assert.throws(() => runCommand(cfg, { name: 'usage', engine: 'antigravity' }), /usage failed: usage unavailable/)
    assert.throws(() => runCommand(cfg, { name: 'models', engine: 'antigravity' }), /models failed: models unavailable/)
  } finally {
    delete process.env.FAKE_AGY_CMD_FAIL
  }
})

test('jobState extracts conversation_id from step_update or result and handles both result formats', () => {
  const dir = path.join(root, 'synthetic-job')
  fs.mkdirSync(dir, { recursive: true })
  const meta = { id: '20261203-100000-aa11', pid: 0, dir: '/tmp', started: localIso(), prompt_preview: 'hi', engine: 'antigravity' }

  const fromStep = jobState(dir, meta, [
    { event: 'step_update', step_update: { conversation_id: 'conv-step', step_type: 'agent_response', text_delta: 'hi' } },
    { event: 'result', result: { status: 'SUCCESS', response: 'hi' } },
  ])
  assert.equal(fromStep.state, 'done')
  assert.equal(fromStep.session_id, 'conv-step')

  const fromResult = jobState(dir, meta, [
    { event: 'result', result: { conversation_id: 'conv-res', status: 'ERROR', error: 'boom' } },
  ])
  assert.equal(fromResult.state, 'failed')
  assert.equal(fromResult.session_id, 'conv-res')

  const claudeFailed = jobState(dir, { ...meta, engine: 'claude' }, [
    { type: 'result', subtype: 'error_max_turns', is_error: false, session_id: 'sess-err' },
  ])
  assert.equal(claudeFailed.state, 'failed')
  assert.equal(claudeFailed.session_id, 'sess-err')
})

test('formatEvent formats Antigravity init, step_update (agent_response and tool), and result events', () => {
  assert.deepEqual(
    formatEvent({ event: 'init', conversation_id: 'c-1', init: { model: 'gemini-4-neon-high', cwd: '/proj' } }),
    ['INIT (c-1, model gemini-4-neon-high, in /proj)'],
  )
  assert.deepEqual(
    formatEvent({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'Working on it' } }),
    ['AI: Working on it'],
  )
  assert.deepEqual(
    formatEvent({
      event: 'step_update',
      step_update: { step_type: 'tool', tool_name: 'run_command', parameters: { cmd: 'ls' }, output: 'README.md' },
    }),
    ['TOOL run_command: {"cmd":"ls"}', 'TOOL OUTPUT run_command: README.md'],
  )
  assert.deepEqual(
    formatEvent({
      event: 'step_update',
      step_update: { step_type: 'tool', tool_name: 'edit_file', error: 'permission denied' },
    }),
    ['TOOL ERROR edit_file: permission denied'],
  )
  assert.deepEqual(
    formatEvent({
      event: 'result',
      result: { status: 'SUCCESS', duration_seconds: 1.6, num_turns: 2, usage: { total_tokens: 340 } },
    }),
    ['RESULT (SUCCESS, 2s, 2 turns, 340 tokens)'],
  )
  assert.deepEqual(
    formatEvent({
      event: 'result',
      result: { status: 'ERROR', duration_seconds: 0.4, num_turns: 1, error: 'rate limit' },
    }),
    ['RESULT (ERROR, 0s, 1 turns): rate limit'],
  )
})

test('OpenCode engine runs jobs, models command, parses sessionID, and formats events', async () => {
  const fakeOpenCode = fileURLToPath(new URL('./fixtures/fake-opencode.mjs', import.meta.url))
  const cfg = {
    devRoot: path.join(root, 'oc-dev'),
    jobsDir: path.join(root, 'oc-jobs'),
    owner: null,
    claude: null,
    agy: null,
    opencode: fakeOpenCode,
    home: root,
  }
  const project = path.join(cfg.devRoot, 'app')
  fs.mkdirSync(project, { recursive: true })

  // openCodeArgs handles v2 (#variant) and v1 (--variant)
  const { openCodeArgs } = await import('./cc.mjs')
  assert.deepEqual(openCodeArgs({ resume: 'ses_abc_1', model: 'ollama/qwen3-coder:30b', effort: 'high', majorVersion: 2 }), [
    'run', '--standalone', '--format', 'json', '--auto', '--thinking', '--session', 'ses_abc_1', '--model', 'ollama/qwen3-coder:30b#high',
  ])
  assert.deepEqual(openCodeArgs({ resume: 'ses_abc_1', model: 'openai/o3#medium', majorVersion: 1 }), [
    'run', '--format', 'json', '--thinking', '--session', 'ses_abc_1', '--model', 'openai/o3', '--variant', 'medium',
  ])

  // Models command
  const modelLines = []
  await main(['command', '--engine', 'opencode', '--name', 'models'], cfg, (l) => modelLines.push(l))
  assert.equal(modelLines[0], 'ollama/qwen3-coder:30b\nopenai/gpt-5.2')
  assert.throws(() => runCommand(cfg, { name: 'usage', engine: 'opencode' }), BridgeError)

  // Start OpenCode job and wait for completion
  const started = startJob(cfg, {
    prompt: 'Fix parser',
    dir: project,
    engine: 'opencode',
    model: 'ollama/qwen3-coder:30b',
    effort: 'medium',
  })
  let state
  for (let i = 0; i < 60; i++) {
    state = jobState(started.jobDir)
    if (state.state !== 'running') break
    await new Promise((r) => setTimeout(r, 50))
  }
  assert.equal(state.engine, 'opencode')
  assert.equal(state.state, 'done')
  assert.equal(state.session_id, 'ses_oc_fake1')

  // Reject subagentModel on OpenCode
  assert.throws(
    () => startJob(cfg, { prompt: 'x', dir: project, engine: 'opencode', subagentModel: 'haiku' }),
    BridgeError,
  )

  // Synthetic OpenCode v2 text-only exit -> done, error -> failed
  const synDir = path.join(root, 'oc-syn')
  fs.mkdirSync(synDir, { recursive: true })
  const meta = { id: '20261207-100000-oc01', pid: 0, dir: project, started: localIso(), prompt_preview: 'hi', engine: 'opencode' }
  assert.equal(jobState(synDir, meta, [{ type: 'text', sessionID: 'ses_2', part: { text: 'ok' } }]).state, 'done')
  assert.equal(jobState(synDir, meta, [{ type: 'error', sessionID: 'ses_3', error: { name: 'APIError', data: { message: 'boom' } } }]).state, 'failed')
  assert.equal(jobState(synDir, meta, [{ type: 'step_start', sessionID: 'ses_4' }]).state, 'exited_without_result')

  // formatEvent covers OpenCode event types
  assert.deepEqual(formatEvent({ type: 'text', part: { text: 'Hello' } }), ['AI: Hello'])
  assert.deepEqual(
    formatEvent({ type: 'tool_use', part: { tool: 'bash', state: { status: 'completed', input: { command: 'ls' }, output: 'a.txt' } } }),
    ['TOOL bash: {"command":"ls"}', 'TOOL OUTPUT bash: a.txt'],
  )
  assert.deepEqual(
    formatEvent({ type: 'error', error: { name: 'APIError', data: { message: '429' } } }),
    ['ERROR: 429'],
  )
})

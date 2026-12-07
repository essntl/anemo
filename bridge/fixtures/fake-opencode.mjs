// A stand-in for the OpenCode CLI (`opencode`): handles `--version`, `models`, and `run --format json`.
// FAKE_OPENCODE_VERSION sets the version string (default "2.0.21").
// FAKE_OPENCODE_FAIL=1 makes a job emit an `error` event.
// FAKE_OPENCODE_CMD_FAIL=1 makes `models` exit non-zero.
import fs from 'node:fs'

const argv = process.argv.slice(2)

if (argv[0] === '--version') {
  process.stdout.write((process.env.FAKE_OPENCODE_VERSION || '2.0.21') + '\n')
  process.exit(0)
}

if (argv[0] === 'models') {
  if (process.env.FAKE_OPENCODE_CMD_FAIL === '1') {
    process.stderr.write('models unavailable\n')
    process.exit(1)
  }
  process.stdout.write('ollama/qwen3-coder:30b\nopenai/gpt-5.2\n')
  process.exit(0)
}

const prompt = fs.readFileSync(0, 'utf8').trim()
const write = (event) => process.stdout.write(JSON.stringify(event) + '\n')

write({
  type: 'step_start',
  timestamp: Date.now(),
  sessionID: 'ses_oc_fake1',
  part: { argv, cwd: process.cwd(), prompt },
})

if (process.env.FAKE_OPENCODE_FAIL === '1') {
  write({
    type: 'error',
    timestamp: Date.now(),
    sessionID: 'ses_oc_fake1',
    error: { name: 'APIError', data: { message: 'simulated failure', statusCode: 500 } },
  })
  process.exit(1)
}

write({
  type: 'tool_use',
  timestamp: Date.now(),
  sessionID: 'ses_oc_fake1',
  part: {
    callID: 'call_1',
    tool: 'bash',
    state: { status: 'completed', input: { command: 'echo ok' }, output: 'ok\n' },
  },
})

write({
  type: 'text',
  timestamp: Date.now(),
  sessionID: 'ses_oc_fake1',
  part: { text: `handled: ${prompt}` },
})

write({
  type: 'step_finish',
  timestamp: Date.now(),
  sessionID: 'ses_oc_fake1',
  part: {
    reason: 'stop',
    cost: 0.002,
    tokens: { input: 120, output: 30, reasoning: 0, cache: { read: 40, write: 0 } },
  },
})

// A stand-in for the Antigravity CLI (`agy`): handles `usage`, `models`, and stream-json jobs.
// FAKE_AGY_FAIL=1 makes a job end with result status "ERROR".
// FAKE_AGY_CMD_FAIL=1 makes `usage` / `models` exit non-zero.
import fs from 'node:fs'

const argv = process.argv.slice(2)

if (argv[0] === 'usage') {
  if (process.env.FAKE_AGY_CMD_FAIL === '1') {
    process.stderr.write('usage unavailable\n')
    process.exit(1)
  }
  process.stdout.write(JSON.stringify({
    command: {
      data: {
        groups: [
          {
            id: 'gemini',
            name: 'Gemini',
            buckets: [
              {
                id: 'gemini-5h',
                name: '5-hour',
                window: '5h',
                remaining_fraction: 0.8,
                reset_time: '2026-12-03T18:00:00Z',
              },
            ],
          },
        ],
      },
    },
  }) + '\n')
  process.exit(0)
}

if (argv[0] === 'models') {
  if (process.env.FAKE_AGY_CMD_FAIL === '1') {
    process.stderr.write('models unavailable\n')
    process.exit(1)
  }
  process.stdout.write('gemini-4-neon-high             Gemini 4 Neon (High)\n')
  process.exit(0)
}

const raw = fs.readFileSync(0, 'utf8')
const firstLine = raw.split(/\r?\n/).find((l) => l.trim()) || ''
const stdinEvent = firstLine ? JSON.parse(firstLine) : null
const modelIndex = argv.indexOf('--model')
const model = modelIndex >= 0 ? argv[modelIndex + 1] : null
const write = (event) => process.stdout.write(JSON.stringify(event) + '\n')

write({
  event: 'init',
  conversation_id: 'agy-conv-1',
  init: {
    cwd: process.cwd(),
    model,
    argv,
    disable_auto_update: process.env.AGY_CLI_DISABLE_AUTO_UPDATE ?? null,
    prompt_event: stdinEvent,
  },
})

write({
  event: 'step_update',
  step_update: {
    conversation_id: 'agy-conv-1',
    step_index: 1,
    state: 'DONE',
    step_type: 'agent_response',
    text_delta: 'done',
  },
})

const failed = process.env.FAKE_AGY_FAIL === '1'
write({
  event: 'result',
  result: {
    conversation_id: 'agy-conv-1',
    status: failed ? 'ERROR' : 'SUCCESS',
    response: failed ? '' : 'done',
    ...(failed ? { error: 'simulated failure' } : {}),
    duration_seconds: 0.2,
    num_turns: 1,
    usage: {
      input_tokens: 100,
      output_tokens: 20,
      thinking_tokens: 5,
      cache_read_tokens: 50,
      total_tokens: 120,
    },
  },
})

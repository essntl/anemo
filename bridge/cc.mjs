#!/usr/bin/env node
// Anemo <-> Claude Code / Antigravity bridge, for Windows, macOS and Linux (Node 18 or later, no packages).
// It does what C:\anemo-bridge\cc.ps1 does, in the same job-folder format, so a job started
// here shows on Anemo's Code page like one Anemo Desktop starts (docs/device-contracts.md §7,
// docs/specs/09-desktop-macos.md D6). Anemo agents call it over computer_shell.
//
//   node cc.mjs projects [--remote]          local projects (branch, changes, last commit, remote);
//                                            --remote adds GitHub repositories not cloned yet
//   node cc.mjs resolve --project <name> [--new]
//   node cc.mjs start   --project <name> --prompt "..." [--prompt-file f] [--new] [--dir d]
//                       [--engine claude|antigravity]
//                       [--resume <session>] [--model <m>] [--max-turns N]
//                       [--effort low|medium|high|xhigh|max] [--subagent-model haiku|sonnet|opus]
//   node cc.mjs command --name usage|context|mcp|models [--id <job>] [--engine claude|antigravity]
//                       a read-only engine command that makes no model call and changes nothing
//                       (docs/specs/45-code-commands.md); claude: usage|context|mcp (--id for /context),
//                       antigravity: usage|models
//   node cc.mjs status  --id <job>
//   node cc.mjs log     --id <job> [--tail 30]
//   node cc.mjs list
//   node cc.mjs cancel  --id <job>
//
// Folders: ANEMO_DEV_ROOT and ANEMO_JOBS_DIR, else C:\dev and C:\anemo-bridge\jobs on Windows,
// ~/dev and ~/anemo-bridge/jobs elsewhere. GitHub owner: ANEMO_GITHUB_OWNER, else the account
// gh is signed in as. Claude Code: ANEMO_CLAUDE, else `claude` on PATH (and ~/.local/bin).
// Antigravity: ANEMO_AGY, else `agy` on PATH (and ~/.local/bin).
//
// How --project is found (case, spaces, - _ . ignored), as in cc.ps1:
//   1. a folder in the projects folder with that name, or whose git remote has that name
//   2. otherwise one unique partial match among local folders
//   3. otherwise the owner's GitHub repository of that name (or one unique partial match),
//      cloned into the projects folder
//   4. otherwise, only with --new: an empty folder with git init
// Several matches: an error listing them. --dir <path> skips all this.

import { spawn, spawnSync } from 'node:child_process'
import { randomInt } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const IS_WINDOWS = process.platform === 'win32'
export const JOB_ID = /^\d{8}-\d{6}-[A-Za-z0-9]{4}$/
const SESSION = /^[A-Za-z0-9_-]{1,100}$/
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/#[\]-]{0,199}$/
/** Supported coding CLI engines; defaults to 'claude' everywhere for backwards compatibility. */
export const ENGINES = ['claude', 'antigravity', 'opencode']
/** Claude Code's `--effort` levels; none given: Claude Code's own default. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
/** The sub-agent models a job can force (CLAUDE_CODE_SUBAGENT_MODEL); none: the computer's own settings. */
export const SUBAGENT_MODELS = ['haiku', 'sonnet', 'opus']
/**
 * The commands Anemo may run (spec 45): they answer at once, with no model call, and change
 * nothing (checked with Claude Code 2.1.330: duration_api_ms 0, no turns). Only these names
 * ever reach the command line, never text from elsewhere. /cost prints what /usage does;
 * /status, /skills and /release-notes aren't available in -p; /agents only says its wizard
 * is gone; /doctor doesn't answer within the time.
 */
export const COMMANDS = ['usage', 'context', 'mcp']
/** The read-only commands Anemo may run against the Antigravity CLI (`agy`). */
export const AGY_COMMANDS = ['usage', 'models']
/** The read-only commands Anemo may run against the OpenCode CLI (`opencode`). */
export const OPENCODE_COMMANDS = ['models']
/** How long a command may take. */
export const COMMAND_TIMEOUT_MS = 30_000
const PREVIEW_CHARS = 200
// A process that started later than this after the job did is another program with the same pid.
const PID_REUSE_SLACK_MS = 60_000
const _openCodeMajorCache = new Map()

/** The folders and names this run uses, from the environment (tests set their own). */
export function config(env = process.env) {
  const home = os.homedir()
  return {
    devRoot: env.ANEMO_DEV_ROOT || (IS_WINDOWS ? 'C:\\dev' : path.join(home, 'dev')),
    jobsDir: env.ANEMO_JOBS_DIR || (IS_WINDOWS ? 'C:\\anemo-bridge\\jobs' : path.join(home, 'anemo-bridge', 'jobs')),
    owner: env.ANEMO_GITHUB_OWNER || null,
    claude: env.ANEMO_CLAUDE || null,
    agy: env.ANEMO_AGY || null,
    opencode: env.ANEMO_OPENCODE || null,
    home,
  }
}

export class BridgeError extends Error {}

// -- small helpers -------------------------------------------------------------------------

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
const short = (text, n) => String(text ?? '').trim().replace(/\s+/g, ' ').slice(0, n)
const pad = (n, width = 2) => String(n).padStart(width, '0')

/** A command's output, or '' when it failed or isn't installed. Never through a shell. */
function run(program, args, cwd) {
  const result = spawnSync(program, args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' },
  })
  return result.status === 0 ? result.stdout.trim() : ''
}

/** The full path of a program on PATH (with PATHEXT on Windows), or null. Relative PATH entries are skipped. */
export function findOnPath(program, env = process.env, extraDirs = []) {
  const dirs = [...(env.PATH || env.Path || '').split(path.delimiter), ...extraDirs]
  const exts = IS_WINDOWS ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';') : ['']
  for (const dir of dirs) {
    if (!dir || !path.isAbsolute(dir)) continue
    for (const ext of exts) {
      const candidate = path.join(dir, program + ext.toLowerCase())
      try {
        if (fs.statSync(candidate).isFile()) return candidate
      } catch {
        // not there
      }
    }
  }
  return null
}

/** Claude Code's full path: ANEMO_CLAUDE, else where its installers put it, else PATH. */
export function findClaude(cfg) {
  if (cfg.claude) return cfg.claude
  const local = path.join(cfg.home, '.local', 'bin', IS_WINDOWS ? 'claude.exe' : 'claude')
  if (fs.existsSync(local)) return local
  const found = findOnPath('claude', process.env, IS_WINDOWS ? [] : [path.join(cfg.home, '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin'])
  if (!found) throw new BridgeError("Claude Code (claude) isn't on PATH; set ANEMO_CLAUDE to its full path")
  return found
}

/** Antigravity CLI's full path: ANEMO_AGY, else default install dirs, else PATH. */
export function findAgy(cfg) {
  if (cfg.agy) return cfg.agy
  const candidates = []
  if (IS_WINDOWS && process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe'))
  }
  candidates.push(path.join(cfg.home, '.local', 'bin', IS_WINDOWS ? 'agy.exe' : 'agy'))
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }
  const found = findOnPath('agy', process.env, IS_WINDOWS ? [] : ['/opt/homebrew/bin', '/usr/local/bin'])
  if (!found) throw new BridgeError("Antigravity CLI (agy) isn't on PATH; set ANEMO_AGY to its full path")
  return found
}

/** OpenCode CLI's full path: ANEMO_OPENCODE, else ~/.opencode/bin, ~/.local/bin, else PATH. */
export function findOpenCode(cfg) {
  if (cfg.opencode) return cfg.opencode
  const bin = IS_WINDOWS ? 'opencode.exe' : 'opencode'
  for (const candidate of [
    path.join(cfg.home, '.opencode', 'bin', bin),
    path.join(cfg.home, '.local', 'bin', bin),
  ]) {
    if (fs.existsSync(candidate)) return candidate
  }
  const found = findOnPath(
    'opencode',
    process.env,
    IS_WINDOWS ? [] : [path.join(cfg.home, '.opencode', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'],
  )
  if (!found) throw new BridgeError("OpenCode CLI (opencode) isn't on PATH; set ANEMO_OPENCODE to its full path")
  return found
}

/** A new job id: local time and 4 random lowercase letters or digits (20261124-101500-ab12). */
export function newJobId(now = new Date()) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  const suffix = Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join('')
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `${date}-${time}-${suffix}`
}

/** ISO 8601 with the local offset, as meta.json's `started` (2026-11-24T10:15:00.123+01:00). */
export function localIso(now = new Date()) {
  const offset = -now.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const abs = Math.abs(offset)
  const base = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`
  return `${base}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
}

function writeJsonAtomic(file, value) {
  const temp = file + '.tmp'
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), 'utf8')
  fs.renameSync(temp, file)
}

// -- projects ------------------------------------------------------------------------------

export function localProjects(cfg) {
  if (!fs.existsSync(cfg.devRoot)) return []
  return fs
    .readdirSync(cfg.devRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const dir = path.join(cfg.devRoot, d.name)
      const remote = run('git', ['-C', dir, 'remote', 'get-url', 'origin'])
      const repo = remote ? remote.replace(/\.git$/, '').split(/[/:]/).pop() : ''
      return { name: d.name, path: dir, remote, repo }
    })
}

function owner(cfg) {
  return cfg.owner || run('gh', ['api', 'user', '--jq', '.login']) || null
}

function githubRepos(cfg) {
  const who = owner(cfg)
  if (!who) return []
  const out = run('gh', ['repo', 'list', who, '--limit', '300', '--json', 'name,isPrivate,description'])
  try {
    return out ? JSON.parse(out) : []
  } catch {
    return []
  }
}

/** The folder a project name stands for (cloning or making it when needed); throws with the reason. */
export function resolveProject(cfg, name, allowNew, repos = () => githubRepos(cfg)) {
  const n = norm(name || '')
  if (!n) throw new BridgeError('The project name is empty')
  const local = localProjects(cfg)
  const matches = (p, test) => test(norm(p.name)) || (p.repo && test(norm(p.repo)))
  const exact = local.filter((p) => matches(p, (x) => x === n))
  if (exact.length === 1) return exact[0].path
  if (exact.length > 1) throw new BridgeError(`Several local projects match '${name}': ${exact.map((p) => p.name).join(', ')}`)
  const part = local.filter((p) => matches(p, (x) => x.includes(n)))
  if (part.length === 1) return part[0].path
  if (part.length > 1) throw new BridgeError(`Several local projects match '${name}': ${part.map((p) => p.name).join(', ')}. Use the exact name.`)

  const remote = repos()
  let hit = remote.filter((r) => norm(r.name) === n)
  if (hit.length === 0) hit = remote.filter((r) => norm(r.name).includes(n))
  if (hit.length > 1) throw new BridgeError(`Several GitHub repos match '${name}': ${hit.map((r) => r.name).join(', ')}. Use the exact name.`)
  if (hit.length === 1) {
    const who = owner(cfg)
    const dest = path.join(cfg.devRoot, hit[0].name)
    fs.mkdirSync(cfg.devRoot, { recursive: true })
    const cloned = spawnSync('gh', ['repo', 'clone', `${who}/${hit[0].name}`, dest], { stdio: 'ignore', windowsHide: true })
    if (cloned.status !== 0) throw new BridgeError(`Cloning ${who}/${hit[0].name} failed`)
    console.log(`cloned ${who}/${hit[0].name} -> ${dest}`)
    return dest
  }
  if (allowNew) {
    const folder = name.trim().replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, '-')
    if (!/^[A-Za-z0-9._-]+$/.test(folder) || /^\.+$/.test(folder)) throw new BridgeError(`'${name}' can't be a folder name`)
    const dest = path.join(cfg.devRoot, folder)
    fs.mkdirSync(dest, { recursive: true })
    spawnSync('git', ['-C', dest, 'init', '-q'], { stdio: 'ignore', windowsHide: true })
    console.log(`created new project ${dest} (git init, no remote yet)`)
    return dest
  }
  throw new BridgeError(`No project matches '${name}'. Local: ${local.map((p) => p.name).join(', ')}. Pass --new to create it.`)
}

// -- starting a job ------------------------------------------------------------------------

/** Claude Code's arguments for a job (the prompt goes on stdin, never here). */
export function claudeArgs({ resume, model, maxTurns, effort }) {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'bypassPermissions']
  if (resume) {
    if (!SESSION.test(resume)) throw new BridgeError('--resume must be a Claude Code session id')
    args.push('--resume', resume)
  }
  if (model) {
    if (!MODEL.test(model)) throw new BridgeError('--model must be a model name (letters, digits, . _ - [ ])')
    args.push('--model', model)
  }
  if (maxTurns) {
    if (!Number.isInteger(maxTurns) || maxTurns < 1 || maxTurns > 500) throw new BridgeError('--max-turns must be 1 to 500')
    args.push('--max-turns', String(maxTurns))
  }
  if (effort) {
    if (!EFFORTS.includes(effort)) throw new BridgeError(`--effort must be one of ${EFFORTS.join(', ')}`)
    args.push('--effort', effort)
  }
  return args
}

/** Antigravity CLI's arguments for a job (the prompt goes as stream-json on stdin, never here). */
export function agyArgs({ resume, model, effort } = {}) {
  const args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--dangerously-skip-permissions']
  if (resume) {
    if (!SESSION.test(resume)) throw new BridgeError('--resume must be an Antigravity conversation id')
    args.push('--conversation', resume)
  }
  if (model) {
    if (!MODEL.test(model)) throw new BridgeError('--model must be a model name (letters, digits, . _ - [ ])')
    args.push('--model', model)
  }
  if (effort) {
    if (!EFFORTS.includes(effort)) throw new BridgeError(`--effort must be one of ${EFFORTS.join(', ')}`)
    args.push('--effort', effort)
  }
  return args
}

/** OpenCode CLI's arguments for a job (the prompt goes on stdin, never here). */
export function openCodeArgs({ resume, model, effort, majorVersion = 2 } = {}) {
  const args = ['run']
  if (majorVersion >= 2) {
    args.push('--standalone', '--format', 'json', '--auto', '--thinking')
  } else {
    args.push('--format', 'json', '--thinking')
  }
  if (resume) {
    if (!SESSION.test(resume)) throw new BridgeError('--resume must be an OpenCode session id')
    args.push('--session', resume)
  }
  if (effort && !EFFORTS.includes(effort)) {
    throw new BridgeError(`--effort must be one of ${EFFORTS.join(', ')}`)
  }
  if (model && !MODEL.test(model)) {
    throw new BridgeError('--model must be a model name (e.g. ollama/qwen3-coder:30b)')
  }
  if (majorVersion >= 2) {
    if (model) {
      const full = effort && !model.includes('#') ? `${model}#${effort}` : model
      args.push('--model', full)
    }
  } else {
    let variant = effort || null
    if (model) {
      const hash = model.indexOf('#')
      const base = hash >= 0 ? model.slice(0, hash) : model
      if (!variant && hash >= 0 && hash + 1 < model.length) variant = model.slice(hash + 1)
      args.push('--model', base)
    }
    if (variant) args.push('--variant', variant)
  }
  return args
}

/**
 * What a job's process gets in its environment for a sub-agent model: the model, forced
 * (Claude Code otherwise lets a sub-agent's own definition pick). None: nothing is set, and
 * the computer's own settings apply.
 */
export function subagentEnv(subagentModel) {
  if (!subagentModel) return {}
  if (!SUBAGENT_MODELS.includes(subagentModel)) throw new BridgeError(`--subagent-model must be one of ${SUBAGENT_MODELS.join(', ')}`)
  return { CLAUDE_CODE_SUBAGENT_MODEL: subagentModel, CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1' }
}

/**
 * Claude Code's arguments for a command: `-p /<name>`, JSON out, nothing saved as a session
 * (--no-session-persistence). With a session (/context of a job): resumed as a fork, so the
 * job's own transcript gets nothing appended (checked: without --fork-session, /context adds
 * its lines to it), and the fork isn't saved either. Never --permission-mode: it runs no tools.
 */
export function commandArgs(name, { session = null } = {}) {
  if (!COMMANDS.includes(name)) throw new BridgeError(`Unknown command '${name}': ${COMMANDS.join(', ')}`)
  const args = ['-p', `/${name}`, '--output-format', 'json', '--no-session-persistence']
  if (session) {
    if (name !== 'context') throw new BridgeError('Only /context runs against a job')
    if (!SESSION.test(session)) throw new BridgeError('The session must be a Claude Code session id')
    args.push('--resume', session, '--fork-session')
  }
  return args
}

/**
 * Antigravity CLI's arguments for a read-only command (AGY_COMMANDS).
 * Never passes --dangerously-skip-permissions.
 */
export function agyCommandArgs(name) {
  if (!AGY_COMMANDS.includes(name)) throw new BridgeError(`Unknown command '${name}': ${AGY_COMMANDS.join(', ')}`)
  if (name === 'usage') return ['usage', '--output-format', 'json']
  return ['models']
}

/** OpenCode CLI's arguments for a read-only command (OPENCODE_COMMANDS). */
export function openCodeCommandArgs(name) {
  if (!OPENCODE_COMMANDS.includes(name)) throw new BridgeError(`Unknown command '${name}': ${OPENCODE_COMMANDS.join(', ')}`)
  return ['models']
}

function detectOpenCodeMajor(binary) {
  if (_openCodeMajorCache.has(binary)) return _openCodeMajorCache.get(binary)
  let major = 2
  try {
    const command = commandFor(binary, ['--version'])
    const res = spawnSync(command.file, command.args, {
      encoding: 'utf8',
      timeout: 5_000,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: command.verbatim,
      env: { ...process.env, NoDefaultCurrentDirectoryInExePath: '1' },
    })
    const out = (res.stdout || res.stderr || '').trim()
    const m = /\b(\d+)\.\d+/.exec(out)
    if (res.status === 0 && m && Number(m[1]) >= 1) major = Number(m[1])
  } catch {
    // default to 2
  }
  _openCodeMajorCache.set(binary, major)
  return major
}

/**
 * The program and arguments that run the CLI: a JavaScript file through this Node, a
 * .cmd on Windows through cmd.exe (Node refuses to start one directly), else itself.
 */
function commandFor(program, args) {
  if (/\.(mjs|cjs|js)$/i.test(program)) return { file: process.execPath, args: [program, ...args], verbatim: false }
  if (IS_WINDOWS && /\.(cmd|bat)$/i.test(program)) {
    if (/["%\r\n]/.test(program)) throw new BridgeError("CLI path has a \" or % in it, which cmd.exe can't carry")
    // The arguments are validated tokens without spaces or quotes (claudeArgs / agyArgs / openCodeArgs).
    return { file: 'cmd.exe', args: ['/d', '/v:off', '/s', '/c', `""${program}" ${args.join(' ')}"`], verbatim: true }
  }
  return { file: program, args, verbatim: false }
}

/**
 * Starts a job: a new folder with prompt.txt (and prompt.jsonl for Antigravity), the CLI started
 * detached in `dir` with prompt.txt (or prompt.jsonl) as stdin and out.jsonl / err.txt as
 * stdout / stderr, then meta.json with its pid.
 * Detached means its own session and process group on macOS and Linux (setsid), and its own
 * hidden process on Windows: it outlives this script, and cancel ends its whole tree.
 */
export function startJob(cfg, { prompt, dir, resume = null, model = null, maxTurns = 0, effort = null, subagentModel = null, engine = 'claude', now = new Date() }) {
  if (!prompt) throw new BridgeError('Give --prompt or --prompt-file')
  if (!ENGINES.includes(engine)) throw new BridgeError(`Unknown engine '${engine}': ${ENGINES.join(', ')}`)
  const isAgy = engine === 'antigravity'
  const isOpenCode = engine === 'opencode'
  if ((isAgy || isOpenCode) && subagentModel) throw new BridgeError('--subagent-model is only supported for Claude Code')
  const binary = isOpenCode ? findOpenCode(cfg) : isAgy ? findAgy(cfg) : findClaude(cfg)
  const majorVersion = isOpenCode ? detectOpenCodeMajor(binary) : 2
  const args = isOpenCode
    ? openCodeArgs({ resume, model, effort, majorVersion })
    : isAgy
      ? agyArgs({ resume, model, effort })
      : claudeArgs({ resume, model, maxTurns, effort })
  const extraEnv = isAgy ? { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' } : isOpenCode ? {} : subagentEnv(subagentModel)
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  fs.mkdirSync(cfg.jobsDir, { recursive: true })
  let id
  let jobDir
  for (let attempt = 0; ; attempt++) {
    id = newJobId(now)
    jobDir = path.join(cfg.jobsDir, id)
    try {
      fs.mkdirSync(jobDir)
      break
    } catch (e) {
      if (e.code !== 'EEXIST' || attempt > 50) throw e
    }
  }
  const promptFile = path.join(jobDir, 'prompt.txt')
  fs.writeFileSync(promptFile, prompt, 'utf8')
  let stdinFile = promptFile
  if (isAgy) {
    stdinFile = path.join(jobDir, 'prompt.jsonl')
    fs.writeFileSync(stdinFile, JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n', 'utf8')
  }
  const stdin = fs.openSync(stdinFile, 'r')
  const stdout = fs.openSync(path.join(jobDir, 'out.jsonl'), 'w')
  const stderr = fs.openSync(path.join(jobDir, 'err.txt'), 'w')
  const started = localIso(new Date())
  let child
  try {
    const command = commandFor(binary, args)
    child = spawn(command.file, command.args, {
      cwd: dir,
      detached: true,
      stdio: [stdin, stdout, stderr],
      windowsHide: true,
      windowsVerbatimArguments: command.verbatim,
      env: { ...process.env, NoDefaultCurrentDirectoryInExePath: '1', ...extraEnv },
    })
  } finally {
    fs.closeSync(stdin)
    fs.closeSync(stdout)
    fs.closeSync(stderr)
  }
  if (!child.pid) throw new BridgeError(isOpenCode ? 'OpenCode CLI did not start' : isAgy ? 'Antigravity CLI did not start' : 'Claude Code did not start')
  child.unref()
  writeJsonAtomic(path.join(jobDir, 'meta.json'), {
    id,
    pid: child.pid,
    dir,
    resume,
    started,
    prompt_preview: short(prompt, PREVIEW_CHARS),
    model,
    // Only when chosen, as Anemo Desktop writes them (device-contracts.md §7, 1.11.0).
    ...(effort ? { effort } : {}),
    ...(subagentModel ? { subagent_model: subagentModel } : {}),
    ...(engine !== 'claude' ? { engine } : {}),
  })
  return { id, pid: child.pid, dir, jobDir }
}

// -- commands ------------------------------------------------------------------------------

/**
 * Runs an allowed command (COMMANDS for claude, AGY_COMMANDS for antigravity, OPENCODE_COMMANDS
 * for opencode) and returns its text. With a job id (claude only): /context of that job's session,
 * in its folder. Otherwise in the projects folder (or the home folder). Stdin is closed.
 */
export function runCommand(cfg, { name, jobId = null, engine = 'claude', timeoutMs = COMMAND_TIMEOUT_MS }) {
  if (!ENGINES.includes(engine)) throw new BridgeError(`Unknown engine '${engine}': ${ENGINES.join(', ')}`)
  let cwd = fs.existsSync(cfg.devRoot) ? cfg.devRoot : cfg.home
  if (engine === 'antigravity' || engine === 'opencode') {
    const isOpenCode = engine === 'opencode'
    const args = isOpenCode ? openCodeCommandArgs(name) : agyCommandArgs(name)
    if (jobId) throw new BridgeError(`${isOpenCode ? 'OpenCode' : 'Antigravity'} '${name}' command does not take a job id`)
    const command = commandFor(isOpenCode ? findOpenCode(cfg) : findAgy(cfg), args)
    const result = spawnSync(command.file, command.args, {
      cwd,
      encoding: 'utf8',
      timeout: timeoutMs,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: command.verbatim,
      env: {
        ...process.env,
        NoDefaultCurrentDirectoryInExePath: '1',
        ...(isOpenCode ? {} : { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }),
      },
    })
    if (result.error?.code === 'ETIMEDOUT') throw new BridgeError(`${name} didn't answer within ${Math.round(timeoutMs / 1000)} s`)
    if (result.error) throw new BridgeError(`${name} failed: ${result.error.message}`)
    if (result.status !== 0) {
      throw new BridgeError(`${name} failed: ${short(result.stderr || result.stdout, 300) || `exit ${result.status}`}`)
    }
    return (result.stdout || '').trim()
  }
  let session = null
  if (jobId) {
    const s = jobState(jobDirOf(cfg, jobId))
    if (!s.session_id) throw new BridgeError(`Job ${jobId} has no Claude Code session yet`)
    session = s.session_id
    if (s.dir && fs.existsSync(s.dir)) cwd = s.dir
  }
  const args = commandArgs(name, { session })
  const command = commandFor(findClaude(cfg), args)
  const result = spawnSync(command.file, command.args, {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    windowsVerbatimArguments: command.verbatim,
    env: { ...process.env, NoDefaultCurrentDirectoryInExePath: '1' },
  })
  if (result.error?.code === 'ETIMEDOUT') throw new BridgeError(`/${name} didn't answer within ${Math.round(timeoutMs / 1000)} s`)
  let parsed
  try {
    parsed = JSON.parse((result.stdout || '').trim())
  } catch {
    throw new BridgeError(`/${name} failed: ${short(result.stderr || result.stdout, 300) || `exit ${result.status}`}`)
  }
  if (parsed.is_error) throw new BridgeError(`/${name} failed: ${short(parsed.result, 300)}`)
  return String(parsed.result ?? '')
}

// -- reading a job -------------------------------------------------------------------------

export function readMeta(jobDir) {
  const text = fs.readFileSync(path.join(jobDir, 'meta.json'), 'utf8').replace(/^\uFEFF/, '')
  return JSON.parse(text)
}

export function readEvents(jobDir) {
  const file = path.join(jobDir, 'out.jsonl')
  if (!fs.existsSync(file)) return []
  const events = []
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const event = JSON.parse(line)
      if (event && typeof event === 'object') events.push(event)
    } catch {
      // not JSON: CLI wrote a plain line
    }
  }
  return events
}

/** Whether the process lives (signal 0 checks without sending anything). */
export function isAlive(pid) {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM' // it exists, as another user's
  }
}

/** When the process started (macOS/Linux, from ps), or null when that can't be read. */
function processStart(pid) {
  if (IS_WINDOWS) return null
  const out = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } })
  const when = Date.parse((out.stdout || '').trim())
  return Number.isNaN(when) ? null : when
}

/** The job's process, if it still runs and is the job's (not another program that got the pid). */
function jobProcessAlive(meta) {
  if (!isAlive(meta.pid)) return false
  const startedAt = processStart(meta.pid)
  const jobStarted = Date.parse(meta.started)
  return startedAt === null || Number.isNaN(jobStarted) || startedAt <= jobStarted + PID_REUSE_SLACK_MS
}

function isResultEvent(e) {
  return e.type === 'result' || (e.event === 'result' && Boolean(e.result))
}

function isResultFailed(result) {
  if (result.type === 'result') {
    return Boolean(result.is_error || (result.subtype && result.subtype !== 'success'))
  }
  if (result.event === 'result' && result.result) {
    return result.result.status !== 'SUCCESS'
  }
  return false
}

function openCodeOutcome(events) {
  let failed = null
  for (const e of events) {
    if (e.type === 'error') failed = true
    else if (e.type === 'step_finish') failed = e.part?.reason === 'error'
    else if (e.type === 'text') failed = false
  }
  return failed
}

function eventSessionId(e) {
  return (
    e.session_id ||
    e.sessionID ||
    e.part?.sessionID ||
    e.conversation_id ||
    e.init?.conversation_id ||
    e.result?.conversation_id ||
    e.step_update?.conversation_id ||
    null
  )
}

/** The state, by the rules of device-contracts.md §7.2. */
export function jobState(jobDir, meta, events) {
  meta = meta ?? readMeta(jobDir)
  events = events ?? readEvents(jobDir)
  const engine = meta.engine || 'claude'
  const result = events.filter(isResultEvent).pop() || null
  let session = null
  for (const e of events) {
    const id = eventSessionId(e)
    if (id) {
      session = id
      break
    }
  }
  let state
  if (fs.existsSync(path.join(jobDir, 'cancelled'))) state = 'cancelled'
  else if (engine === 'opencode') {
    if (jobProcessAlive(meta)) state = 'running'
    else {
      const outcome = openCodeOutcome(events)
      state = outcome === null ? 'exited_without_result' : outcome ? 'failed' : 'done'
    }
  } else if (result) state = isResultFailed(result) ? 'failed' : 'done'
  else if (jobProcessAlive(meta)) state = 'running'
  else state = 'exited_without_result'
  return {
    id: meta.id,
    engine,
    state,
    dir: meta.dir,
    started: meta.started,
    pid: meta.pid,
    session_id: session,
    prompt: meta.prompt_preview,
    result,
    events,
  }
}

export function formatEvent(e) {
  const lines = []
  if (e.type === 'assistant') {
    for (const c of e.message?.content || []) {
      if (c.type === 'text' && c.text?.trim()) lines.push('AI: ' + short(c.text, 300))
      else if (c.type === 'tool_use') lines.push(`TOOL ${c.name}: ` + short(JSON.stringify(c.input), 200))
    }
  } else if (e.type === 'user') {
    for (const c of e.message?.content || []) {
      if (c.type === 'tool_result' && c.is_error) lines.push('TOOL ERROR: ' + short(typeof c.content === 'string' ? c.content : JSON.stringify(c.content), 200))
    }
  } else if (e.type === 'result') {
    lines.push(`RESULT (${e.subtype}, ${Math.round((e.duration_ms || 0) / 1000)}s, ${e.num_turns} turns, cost ${e.total_cost_usd} USD)`)
  } else if (e.type === 'text' && e.part?.text?.trim()) {
    lines.push('AI: ' + short(e.part.text, 300))
  } else if (e.type === 'tool_use' && e.part) {
    const name = e.part.tool || 'tool'
    const st = e.part.state || {}
    if (st.input && Object.keys(st.input).length) lines.push(`TOOL ${name}: ` + short(JSON.stringify(st.input), 200))
    else lines.push(`TOOL ${name}`)
    if (st.status === 'error' && st.output) lines.push(`TOOL ERROR ${name}: ` + short(st.output, 200))
    else if (st.output) lines.push(`TOOL OUTPUT ${name}: ` + short(st.output, 200))
  } else if (e.type === 'step_finish' && e.part) {
    const t = e.part.tokens || {}
    const total = (t.input || 0) + (t.output || 0)
    const cost = e.part.cost != null ? `, cost ${e.part.cost} USD` : ''
    lines.push(`STEP (${e.part.reason || 'done'}${total ? `, ${total} tokens` : ''}${cost})`)
  } else if (e.type === 'error') {
    const msg = e.error?.data?.message || e.error?.message || e.error?.name || 'error'
    lines.push(`ERROR: ${short(msg, 200)}`)
  } else if (e.event === 'init') {
    const info = e.init || {}
    const parts = [
      e.conversation_id || info.conversation_id,
      info.model ? `model ${info.model}` : '',
      info.cwd ? `in ${info.cwd}` : '',
    ].filter(Boolean)
    lines.push('INIT' + (parts.length ? ` (${parts.join(', ')})` : ''))
  } else if (e.event === 'step_update' && e.step_update) {
    const su = e.step_update
    if (su.step_type === 'agent_response') {
      const text = su.text_delta ?? su.text
      if (text && String(text).trim()) lines.push('AI: ' + short(text, 300))
    } else if (su.step_type === 'tool') {
      const toText = (v) => (typeof v === 'string' ? v : JSON.stringify(v))
      const name = su.tool_name || su.name || 'tool'
      const hasParams = su.parameters !== undefined && su.parameters !== null && (typeof su.parameters !== 'string' || su.parameters.trim() !== '')
      const hasOutput = su.output !== undefined && su.output !== null && (typeof su.output !== 'string' || su.output.trim() !== '')
      const hasError = su.error !== undefined && su.error !== null && (typeof su.error !== 'string' || su.error.trim() !== '')
      if (hasParams) lines.push(`TOOL ${name}: ` + short(toText(su.parameters), 200))
      else if (!hasOutput && !hasError) lines.push(`TOOL ${name}`)
      if (hasOutput) lines.push(`TOOL OUTPUT ${name}: ` + short(toText(su.output), 200))
      if (hasError) lines.push(`TOOL ERROR ${name}: ` + short(toText(su.error), 200))
    }
  } else if (e.event === 'result' && e.result) {
    const r = e.result
    const status = r.status || 'unknown'
    const dur = `${Math.round(r.duration_seconds || 0)}s`
    const turns = r.num_turns != null ? `, ${r.num_turns} turns` : ''
    const tokens = r.usage?.total_tokens != null ? `, ${r.usage.total_tokens} tokens` : ''
    const err = r.error ? `: ${short(r.error, 200)}` : ''
    lines.push(`RESULT (${status}, ${dur}${turns}${tokens})${err}`)
  }
  return lines
}

function jobDirOf(cfg, id) {
  if (!JOB_ID.test(id || '')) throw new BridgeError(`'${id}' is not a job id like 20261124-101500-ab12`)
  const dir = path.join(cfg.jobsDir, id)
  if (!fs.existsSync(dir)) throw new BridgeError(`There is no job ${id}`)
  return dir
}

// -- cancelling ----------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Ends the process and everything it started: taskkill /T on Windows, its process group elsewhere. */
export async function killTree(pid) {
  if (IS_WINDOWS) {
    spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    return
  }
  const signal = (sig) => {
    try {
      process.kill(-pid, sig) // the whole group: the job leads it (setsid)
      return true
    } catch {
      try {
        process.kill(pid, sig) // not a group leader (started by something else)
        return true
      } catch {
        return false
      }
    }
  }
  if (!signal('SIGTERM')) return
  for (let i = 0; i < 30; i++) {
    await sleep(100)
    if (!groupAlive(pid)) return
  }
  signal('SIGKILL')
}

function groupAlive(pid) {
  try {
    process.kill(-pid, 0)
    return true
  } catch {
    return isAlive(pid)
  }
}

/** Writes `cancelled` first (so the job never looks as if it ended by itself), then ends the tree. */
export async function cancelJob(cfg, id) {
  const jobDir = jobDirOf(cfg, id)
  const before = jobState(jobDir)
  if (before.state !== 'running') return before.state
  fs.writeFileSync(path.join(jobDir, 'cancelled'), '')
  await killTree(before.pid)
  return 'cancelled'
}

// -- the command line ----------------------------------------------------------------------

export function parseArgs(argv) {
  const [command = 'list', ...rest] = argv
  const options = {}
  for (let i = 0; i < rest.length; i++) {
    const m = /^--?([a-z][a-z-]*)$/i.exec(rest[i])
    if (!m) throw new BridgeError(`Unexpected '${rest[i]}'`)
    const key = m[1].toLowerCase().replace(/-([a-z])/g, (_, c) => c.toUpperCase())
    if (['new', 'remote'].includes(key)) options[key] = true
    else if (i + 1 < rest.length) options[key] = rest[++i]
    else throw new BridgeError(`--${m[1]} needs a value`)
  }
  return { command, options }
}

export async function main(argv, cfg = config(), out = (line) => console.log(line)) {
  const { command, options } = parseArgs(argv)
  switch (command) {
    case 'projects': {
      const local = localProjects(cfg)
      for (const p of local) {
        const branch = run('git', ['-C', p.path, 'branch', '--show-current'])
        const dirty = run('git', ['-C', p.path, 'status', '--porcelain']) !== ''
        const last = run('git', ['-C', p.path, 'log', '-1', '--format=%cs %s'])
        out(`${p.name.padEnd(26)} ${branch.padEnd(16)} ${(dirty ? 'dirty' : '').padEnd(5)} ${last}`)
        out(`${''.padEnd(26)} ${p.remote || '(no remote)'}`)
      }
      if (options.remote) {
        const have = new Set(local.flatMap((p) => [norm(p.repo), norm(p.name)]))
        out(`\n--- on GitHub (${owner(cfg) || 'no owner'}), not cloned ---`)
        for (const r of githubRepos(cfg).filter((r) => !have.has(norm(r.name)))) {
          out(`${r.name.padEnd(26)} ${(r.isPrivate ? 'private' : 'public').padEnd(8)} ${r.description || ''}`)
        }
      }
      return
    }
    case 'resolve':
      out(resolveProject(cfg, options.project, Boolean(options.new)))
      return
    case 'start': {
      const prompt = options.promptFile ? fs.readFileSync(options.promptFile, 'utf8') : options.prompt
      let dir = options.dir
      if (!dir) {
        if (!options.project) throw new BridgeError('Give --project <name> (or --dir <path>)')
        dir = resolveProject(cfg, options.project, Boolean(options.new))
      }
      const maxTurns = options.maxTurns ? Number(options.maxTurns) : 0
      const job = startJob(cfg, {
        prompt,
        dir,
        resume: options.resume || null,
        model: options.model || null,
        maxTurns,
        effort: options.effort || null,
        subagentModel: options.subagentModel || null,
        engine: options.engine || 'claude',
      })
      out(`started job ${job.id} (pid ${job.pid}) in ${job.dir}`)
      return
    }
    case 'status': {
      const jobDir = jobDirOf(cfg, options.id)
      const s = jobState(jobDir)
      const engineLine = s.engine && s.engine !== 'claude' ? `\nengine: ${s.engine}` : ''
      out(`job: ${s.id}${engineLine}\nstate: ${s.state}\ndir: ${s.dir}\nstarted: ${s.started}\nsession_id: ${s.session_id || ''}\nevents: ${s.events.length}`)
      if (s.result) {
        if (s.result.event === 'result' && s.result.result) {
          const r = s.result.result
          const tokens = r.usage?.total_tokens != null ? `  tokens: ${r.usage.total_tokens}` : ''
          const body = r.response || r.error || ''
          out(`turns: ${r.num_turns ?? 0}  duration: ${Math.round(r.duration_seconds || 0)}s${tokens}\n--- result ---\n${body}`)
        } else {
          out(`turns: ${s.result.num_turns}  duration: ${Math.round((s.result.duration_ms || 0) / 1000)}s  cost: ${s.result.total_cost_usd} USD\n--- result ---\n${s.result.result ?? ''}`)
        }
      } else {
        out('--- recent ---')
        for (const line of s.events.flatMap(formatEvent).slice(-8)) out(line)
      }
      const err = path.join(jobDir, 'err.txt')
      const errText = fs.existsSync(err) ? fs.readFileSync(err, 'utf8').split(/\r?\n/).filter((l) => l.trim()) : []
      if (errText.length) {
        out('--- stderr ---')
        for (const line of errText.slice(-15)) out(line)
      }
      return
    }
    case 'log': {
      const tail = options.tail ? Number(options.tail) : 30
      for (const line of readEvents(jobDirOf(cfg, options.id)).flatMap(formatEvent).slice(-tail)) out(line)
      return
    }
    case 'list': {
      if (!fs.existsSync(cfg.jobsDir)) return
      const ids = fs.readdirSync(cfg.jobsDir).filter((n) => JOB_ID.test(n)).sort().reverse()
      for (const id of ids) {
        try {
          const s = jobState(path.join(cfg.jobsDir, id))
          out(`${s.id}  ${s.state.padEnd(22)} ${path.basename(String(s.dir || '')).padEnd(22)} ${s.prompt || ''}`)
        } catch {
          out(`${id}  (no readable meta.json)`)
        }
      }
      return
    }
    case 'command': {
      // The name without its slash: Git Bash would turn "/usage" into a Windows path.
      const name = String(options.name || '').replace(/^\//, '')
      out(runCommand(cfg, { name, jobId: options.id || null, engine: options.engine || 'claude' }))
      return
    }
    case 'cancel': {
      const state = await cancelJob(cfg, options.id)
      out(state === 'cancelled' ? `cancelled ${options.id}` : `${options.id} had already ended (${state})`)
      return
    }
    default:
      throw new BridgeError(`Unknown command '${command}': projects, resolve, start, status, log, list, command or cancel`)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e instanceof BridgeError ? e.message : e.stack || String(e))
    process.exit(1)
  })
}

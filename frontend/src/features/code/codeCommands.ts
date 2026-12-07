/**
 * Claude Code commands from Anemo (docs/specs/45-code-commands.md §1): only those that make
 * no model call and change nothing (the server and the computer check the same list), and
 * the prompt-cache numbers (§2). Pure: no React, no IO.
 */
import { msg, t } from '@/lib/i18n'
import type { CodeCommandName, CodeEngine } from './api'

export interface CodeCommandSpec {
  name: CodeCommandName
  /** What it shows (a msg(), shown with t()). */
  hint: string
}

export const ENGINE_LABELS: Record<CodeEngine, string> = {
  claude: 'Claude Code',
  antigravity: 'Antigravity',
  opencode: 'OpenCode',
}

export const CODE_COMMANDS: readonly CodeCommandSpec[] = [
  { name: 'usage', hint: msg('Your Claude subscription’s usage and what adds to it') },
  { name: 'context', hint: msg('What fills the context window') },
  { name: 'mcp', hint: msg('The MCP servers Claude Code has') },
]

export const AGY_COMMANDS: readonly CodeCommandSpec[] = [
  { name: 'usage', hint: msg('Your Google AI subscription’s Antigravity quota') },
  { name: 'models', hint: msg('The models available in Antigravity on this computer') },
]

export const OPENCODE_COMMANDS: readonly CodeCommandSpec[] = [
  { name: 'models', hint: msg('The models available in OpenCode on this computer') },
]

export const CODE_COMMANDS_BY_ENGINE: Record<CodeEngine, readonly CodeCommandSpec[]> = {
  claude: CODE_COMMANDS,
  antigravity: AGY_COMMANDS,
  opencode: OPENCODE_COMMANDS,
}

/**
 * The commands a box offers for what was typed: "/" and a name being typed (no space
 * yet), so text that only starts with a slash ("/path/to/file and more") is a prompt.
 */
export function slashMatches(text: string, engine: CodeEngine = 'claude'): CodeCommandSpec[] {
  const match = /^\/([a-z]*)$/i.exec(text.trim())
  if (!match) return []
  const q = match[1].toLowerCase()
  return CODE_COMMANDS_BY_ENGINE[engine].filter((c) => c.name.startsWith(q))
}

/** The command a whole text is ("/usage", "/usage " typed and sent), else null. */
export function slashCommand(text: string, engine: CodeEngine = 'claude'): CodeCommandName | null {
  const match = /^\/([a-z]+)$/i.exec(text.trim())
  const name = match?.[1].toLowerCase()
  return CODE_COMMANDS_BY_ENGINE[engine].find((c) => c.name === name)?.name ?? null
}

export interface CacheCounts {
  input?: number | null
  cache_read?: number | null
  cache_creation?: number | null
}

/** cache_read ÷ (uncached input + cache_read + cache_creation); null without any input. */
export function hitRate(tokens: CacheCounts | null | undefined): number | null {
  if (!tokens) return null
  const read = tokens.cache_read ?? 0
  const total = (tokens.input ?? 0) + read + (tokens.cache_creation ?? 0)
  return total > 0 ? read / total : null
}

/** Below this, a hit rate is worth a look (the warning colour and a hint). */
export const LOW_HIT_RATE = 0.7

/** Whether a hit rate is low enough to warn about (and there was enough input to say). */
export const lowHitRate = (rate: number | null, tokens?: CacheCounts | null): boolean =>
  rate !== null && rate < LOW_HIT_RATE && ((tokens?.input ?? 0) + (tokens?.cache_read ?? 0) + (tokens?.cache_creation ?? 0)) >= 20_000

/** The one-line hint shown with a low hit rate. */
export const lowHitHint = (): string =>
  t('Few cache hits: a new session, a changed model or effort, or a pause longer than the cache keeps (5 minutes to 1 hour) sends the whole context again.')

/** "Effort: high", "Sub-agents: Haiku": a job's options, as the header and list say them. */
export const EFFORT_LABELS: Record<string, string> = {
  low: msg('Low'),
  medium: msg('Medium'),
  high: msg('High'),
  xhigh: msg('Extra high'),
  max: msg('Max'),
}

export const MODEL_LABELS: Record<string, string> = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' }

export const AGY_MODELS: readonly { slug: string; label: string }[] = [
  { slug: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
  { slug: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
  { slug: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)' },
  { slug: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
  { slug: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)' },
  { slug: 'gemini-pro-orchestrator-neon', label: 'Gemini Pro Orchestrator' },
]

export const AGY_MODEL_LABELS: Record<string, string> = Object.fromEntries(AGY_MODELS.map((m) => [m.slug, m.label]))

/** A short model name: "claude-opus-5-5" → "Opus 5.5"; "anemo/openai/gpt-5.2" → "gpt-5.2". */
export function shortModel(model: string | null | undefined): string | null {
  if (!model) return null
  const known = MODEL_LABELS[model] ?? AGY_MODEL_LABELS[model]
  if (known) return known
  const raw = model.startsWith('anemo/')
    ? model.split('/').slice(2).join('/') || model
    : model
  const match = /claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?!\d)/i.exec(raw)
  if (!match) return raw
  const family = match[1][0].toUpperCase() + match[1].slice(1).toLowerCase()
  return match[3] ? `${family} ${match[2]}.${match[3]}` : `${family} ${match[2]}`
}

/**
 * A command's text as Markdown: Claude Code prints lines meant to stay lines (/usage),
 * which Markdown would join into one paragraph, so each line ends with a hard break.
 * Its tables and headings (/context) read the same with one.
 */
export function asMarkdown(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  return lines
    .map((line, i) => {
      const next = lines[i + 1]
      const plain = line.trim() !== '' && next !== undefined && next.trim() !== ''
        && !/^\s*(#|\||```|[-*+]\s|\d+\.\s)/.test(line) && !/^\s*(\||```)/.test(next)
      return plain ? `${line.trimEnd()}  ` : line
    })
    .join('\n')
}

/** "Effort: High · Sub-agents: Haiku"; null when Anemo started it with neither. */
export function optionsLine(job: { effort?: string | null; subagent_model?: string | null }): string | null {
  const parts = [
    job.effort ? t('Effort: {level}', { level: t(EFFORT_LABELS[job.effort] ?? job.effort) }) : null,
    job.subagent_model ? t('Sub-agents: {model}', { model: MODEL_LABELS[job.subagent_model] ?? job.subagent_model }) : null,
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : null
}

/** Whether the follow-up box's choice (undefined: as before) changes anything. */
export const choiceGiven = (c: { model?: string; effort?: string; subagent_model?: string }): boolean =>
  c.model !== undefined || c.effort !== undefined || c.subagent_model !== undefined

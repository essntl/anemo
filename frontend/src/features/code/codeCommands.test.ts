import { describe, expect, it } from 'vitest'
import { asMarkdown, choiceGiven, hitRate, lowHitRate, optionsLine, shortModel, slashCommand, slashMatches } from './codeCommands'

describe('Claude Code commands in a box', () => {
  it('lists them while "/" and a name are typed, never for a prompt that starts with a slash', () => {
    expect(slashMatches('/').map((c) => c.name)).toEqual(['usage', 'context', 'mcp'])
    expect(slashMatches('/u').map((c) => c.name)).toEqual(['usage'])
    expect(slashMatches('/CON').map((c) => c.name)).toEqual(['context'])
    expect(slashMatches('/compact')).toEqual([])
    expect(slashMatches('/usage now')).toEqual([])
    expect(slashMatches('/src/app.ts is broken')).toEqual([])
    expect(slashMatches('fix /usage')).toEqual([])
  })

  it('takes a whole command only from the allowlist', () => {
    expect(slashCommand('/usage')).toBe('usage')
    expect(slashCommand('  /Context \n')).toBe('context')
    expect(slashCommand('/clear')).toBeNull()
    expect(slashCommand('/usage please')).toBeNull()
    expect(slashCommand('usage')).toBeNull()
    expect(slashMatches('/', 'opencode').map((c) => c.name)).toEqual(['models'])
    expect(slashCommand('/models', 'opencode')).toBe('models')
    expect(slashCommand('/usage', 'opencode')).toBeNull()
  })
})

describe('cache hit rates', () => {
  it('is cache reads over all input', () => {
    expect(hitRate({ input: 100, cache_read: 8_000, cache_creation: 1_900 })).toBe(0.8)
    expect(hitRate({ input: 0, cache_read: 0, cache_creation: 0 })).toBeNull()
    expect(hitRate(null)).toBeNull()
  })

  it('warns under 70 %, once there is enough input to say', () => {
    const many = { input: 40_000, cache_read: 50_000, cache_creation: 10_000 }
    expect(lowHitRate(hitRate(many), many)).toBe(true)
    const few = { input: 4_000, cache_read: 5_000, cache_creation: 1_000 }
    expect(lowHitRate(hitRate(few), few)).toBe(false)
    const good = { input: 1_000, cache_read: 90_000, cache_creation: 9_000 }
    expect(lowHitRate(hitRate(good), good)).toBe(false)
  })
})

describe('a command’s text as Markdown', () => {
  it('keeps /usage’s lines apart and leaves tables and headings as they are', () => {
    expect(asMarkdown('Current session: 25% used\nCurrent week: 72% used\n\nLast 24h\n  96%  Check')).toBe(
      'Current session: 25% used  \nCurrent week: 72% used\n\nLast 24h  \n  96%  Check',
    )
    const table = '## Context Usage\n| Category | Tokens |\n|---|---|\n| System | 3k |'
    expect(asMarkdown(table)).toBe(table)
  })
})

describe('a job’s model and options', () => {
  it('names models shortly', () => {
    expect(shortModel('claude-opus-5-5')).toBe('Opus 5.5')
    expect(shortModel('claude-opus-4-1-20250805')).toBe('Opus 4.1')
    expect(shortModel('claude-sonnet-4-20250514')).toBe('Sonnet 4')
    expect(shortModel('sonnet')).toBe('Sonnet')
    expect(shortModel('gpt-x')).toBe('gpt-x')
    expect(shortModel('anemo/openai/gpt-5.2')).toBe('gpt-5.2')
    expect(shortModel('anemo/anthropic/claude-sonnet-4-5')).toBe('Sonnet 4.5')
    expect(shortModel('ollama/qwen3-coder:30b')).toBe('ollama/qwen3-coder:30b')
    expect(shortModel(null)).toBeNull()
  })

  it('says effort and the sub-agents’ model when Anemo started it with them', () => {
    expect(optionsLine({ effort: 'xhigh', subagent_model: 'haiku' })).toBe('Effort: Extra high · Sub-agents: Haiku')
    expect(optionsLine({ effort: null, subagent_model: null })).toBeNull()
  })

  it('knows whether the follow-up box changes anything', () => {
    expect(choiceGiven({})).toBe(false)
    expect(choiceGiven({ effort: '' })).toBe(true)
  })
})

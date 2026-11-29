import { describe, expect, it } from 'vitest'
import type { Automation } from './api'
import { checksValid, parseArgs, runSettingsBody, runSettingsFrom } from './runSettings'

const existing = (over: Partial<Automation> = {}) =>
  ({
    tool_allowlist: null, max_tool_calls: null, max_runtime_s: null, chat_retention_days: null,
    contact_tools_allowed: [], change_check: null, run_anyway_hours: null, state_note: null, ...over,
  }) as Automation

describe('run settings', () => {
  it('starts new automations with the limits new ones get, and keeps an existing one as it was', () => {
    expect(runSettingsBody(runSettingsFrom(null))).toEqual({
      tool_allowlist: null, max_tool_calls: 30, max_runtime_s: 300, max_tokens: null, max_cost_usd: null,
      chat_retention_days: null, contact_tools_allowed: [], change_check: null, run_anyway_hours: null,
    })
    // No settings of its own: none are added by opening and saving it.
    expect(runSettingsBody(runSettingsFrom(existing()))).toMatchObject({ max_tool_calls: null, max_runtime_s: null })
  })

  it('reads the settings back into the same form', () => {
    const a = existing({
      tool_allowlist: ['list_events', 'mcp__artemk__open_requests'], max_tool_calls: 12, max_runtime_s: 600,
      chat_retention_days: 7, contact_tools_allowed: ['send_sms', 'send_mail'], run_anyway_hours: 6,
      change_check: [{ tool: 'list_events', args: { date: 'today' } }], state_note: 'reminded about #12',
    })
    const form = runSettingsFrom(a)
    expect(form).toMatchObject({ maxMinutes: '10', retentionDays: '7', contactsAllowed: 'send_sms, send_mail' })
    expect(runSettingsBody(form)).toEqual({
      tool_allowlist: a.tool_allowlist, max_tool_calls: 12, max_runtime_s: 600, max_tokens: null, max_cost_usd: null,
      chat_retention_days: 7, contact_tools_allowed: ['send_sms', 'send_mail'], change_check: a.change_check, run_anyway_hours: 6,
    })
  })

  it('reads and sends the token and cost caps', () => {
    const form = runSettingsFrom(existing({ max_tokens: 200_000, max_cost_usd: 0.5 }))
    expect(form).toMatchObject({ maxTokens: '200000', maxCost: '0.5' })
    expect(runSettingsBody(form)).toMatchObject({ max_tokens: 200_000, max_cost_usd: 0.5 })
    // Typed with separators, a comma or a dollar sign; empty or nonsense: no cap.
    expect(runSettingsBody({ ...form, maxTokens: '150,000', maxCost: '$0,25' })).toMatchObject({ max_tokens: 150_000, max_cost_usd: 0.25 })
    expect(runSettingsBody({ ...form, maxTokens: '', maxCost: 'a lot' })).toMatchObject({ max_tokens: null, max_cost_usd: null })
    expect(runSettingsBody({ ...form, maxCost: '0' }).max_cost_usd).toBeNull()
  })

  it('sends the state note only when the user changed it', () => {
    // A run may have replaced it while the dialog was open (or it may be an old, long one).
    const form = runSettingsFrom(existing({ state_note: 'x'.repeat(5000) }))
    expect(runSettingsBody(form)).not.toHaveProperty('state_note')
    expect(runSettingsBody({ ...form, stateNote: ' seen #12 ', stateNoteEdited: true }).state_note).toBe('seen #12')
    expect(runSettingsBody({ ...form, stateNote: '', stateNoteEdited: true }).state_note).toBeNull()
  })

  it('checks the arguments of the change check', () => {
    expect(parseArgs('')).toEqual({})
    expect(parseArgs('{"date": "today"}')).toEqual({ date: 'today' })
    expect(parseArgs('[1]')).toBeNull()
    expect(parseArgs('{date')).toBeNull()
    expect(checksValid([{ tool: 'list_events', args: '{}' }])).toBe(true)
    expect(checksValid([{ tool: '', args: '{}' }])).toBe(false)
    // Without checks, "run anyway" means nothing and is not sent.
    const form = { ...runSettingsFrom(null), runAnywayHours: '6' }
    expect(runSettingsBody(form).run_anyway_hours).toBeNull()
  })
})

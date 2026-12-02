import { describe, expect, it } from 'vitest'
import { toSchedule } from './scheduleForm'
import { TEMPLATES } from './templates'

// The built-in tools the recipes may name (backend/app/tools/builtin; checked when written).
const TOOLS = new Set([
  'get_focus_stats', 'list_tasks', 'create_task', 'update_tasks', 'list_events', 'send_notification',
  'read_document', 'code_status', 'read_web_page',
])

describe('recipes (spec 42)', () => {
  it('each says what it does and when, names real tools and estimates its tokens', () => {
    expect(TEMPLATES.length).toBeGreaterThanOrEqual(9)
    for (const r of TEMPLATES) {
      expect(r.description, r.name).toBeTruthy()
      expect(r.when, r.name).toBeTruthy()
      expect(r.tokens, r.name).toBeGreaterThan(0)
      expect(r.tools?.length, r.name).toBeGreaterThan(0)
      for (const tool of r.tools ?? []) expect(TOOLS.has(tool), `${r.name}: ${tool}`).toBe(true)
    }
  })

  it('their schedules are what they say', () => {
    const cron = (name: string) => toSchedule(TEMPLATES.find((r) => r.name === name)!.schedule, 'UTC')
    expect(cron('Weekly review reminder')).toMatchObject({ kind: 'cron', cron: '0 18 * * 0' })
    expect(cron('Stale-task sweep')).toMatchObject({ kind: 'cron', cron: '0 9 * * 1' })
    expect(cron('Daily journal prompt')).toMatchObject({ kind: 'cron', cron: '0 21 * * *' })
    expect(cron('Watch a web page')).toMatchObject({ kind: 'interval', every_minutes: 60 })
    expect(cron('Birthdays')).toMatchObject({ kind: 'manual' })
    expect(cron('Summary when a Code job ends')).toMatchObject({ kind: 'manual' })
  })

  it('a change check is a read-only call with JSON arguments', () => {
    const watch = TEMPLATES.find((r) => r.name === 'Watch a web page')!
    expect(watch.checks).toHaveLength(1)
    expect(JSON.parse(watch.checks![0].args)).toEqual({ url: 'https://example.com' })
  })
})

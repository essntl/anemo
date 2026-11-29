import { describe, expect, it } from 'vitest'
import type { Scope } from '@/app/projectStore'
import { projectOfRepo, repoInScope } from './projectScope'

const anemo = { id: 'p1', name: 'Anemo', slug: 'anemo' }
const tech = { id: 'p2', name: 'Tech Services', slug: 'tech-services' }
const old = { id: 'p3', name: 'Calc', slug: 'calc', archived: true }
const projects = [anemo, tech, old]
const project = (p: typeof anemo) => ({ kind: 'project', project: p }) as unknown as Scope

describe('a Code job under the shared project chip', () => {
  it('belongs to the project of its repository name or slug, any case', () => {
    expect(projectOfRepo('anemo', projects)).toBe(anemo)
    expect(projectOfRepo('ANEMO', projects)).toBe(anemo)
    expect(projectOfRepo('tech-services', projects)).toBe(tech)
    expect(projectOfRepo('Tech Services', projects)).toBe(tech)
    // An archived project holds nothing.
    expect(projectOfRepo('calc', projects)).toBeUndefined()
  })

  it('All shows every job, a project its own, Uncategorized those of no project', () => {
    expect(repoInScope('tinystream', { kind: 'all' }, projects)).toBe(true)
    expect(repoInScope('anemo', project(anemo), projects)).toBe(true)
    expect(repoInScope('tinystream', project(anemo), projects)).toBe(false)
    expect(repoInScope('tinystream', { kind: 'uncategorized' }, projects)).toBe(true)
    expect(repoInScope('anemo', { kind: 'uncategorized' }, projects)).toBe(false)
  })
})

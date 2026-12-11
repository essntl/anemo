import { msg } from '@/lib/i18n'
import type { PageId } from './navigation'

export interface SectionLink {
  to: string
  label: string
  /** Security-sensitive sections show a shield and require re-authentication to change. */
  sensitive?: boolean
  /** Not listed once all of these pages are turned off (Settings > Pages). */
  of?: PageId[]
}

export const SECTION_GROUPS: { title: string; links: SectionLink[] }[] = [
  { title: msg('Personalization'), links: [
    { to: 'general', label: msg('General') },
    { to: 'appearance', label: msg('Appearance') },
    { to: 'pages', label: msg('Pages') },
    { to: 'island', label: msg('Island') },
    { to: 'notifications', label: msg('Notifications') },
    { to: 'focus', label: msg('Focus & music'), of: ['focus', 'music'] },
    { to: 'daily-brief', label: msg('Daily Brief') },
  ] },
  { title: msg('AI & agents'), links: [
    { to: 'providers', label: msg('Providers & Models'), sensitive: true },
    { to: 'permissions', label: msg('Agent Permissions'), sensitive: true },
    { to: 'skills', label: msg('Skills') },
    { to: 'memory', label: msg('Memory') },
    { to: 'web', label: msg('Web & Search'), sensitive: true },
  ] },
  { title: msg('Connections'), links: [
    { to: 'devices', label: msg('Devices') },
    { to: 'voice', label: msg('Voice') },
    { to: 'dictation', label: msg('Dictation') },
    { to: 'mcp', label: msg('MCP'), sensitive: true },
    { to: 'plugins', label: msg('Plugins'), sensitive: true },
  ] },
  { title: msg('Workspace & access'), links: [
    { to: 'workspace', label: msg('Workspace'), sensitive: true },
    { to: 'properties', label: msg('Properties'), of: ['documents'] },
    { to: 'sharing', label: msg('Shared links') },
    { to: 'usage', label: msg('Usage') },
    { to: 'advanced', label: msg('Advanced') },
  ] },
]

export const SETTINGS_SECTIONS = SECTION_GROUPS.flatMap((group) => group.links)

/** The sections to list, given the pages that are turned off. */
export function visibleSections(off: readonly PageId[]): SectionLink[] {
  return SETTINGS_SECTIONS.filter((s) => !s.of || s.of.some((id) => !off.includes(id)))
}

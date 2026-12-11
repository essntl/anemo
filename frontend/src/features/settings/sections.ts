import { msg, t } from '@/lib/i18n'
import type { PageId } from './navigation'

export interface SectionLink {
  to: string
  label: string
  /** Security-sensitive sections show a shield and require re-authentication to change. */
  sensitive?: boolean
  /** Search the labels of controls inside the section, in either language. */
  topics?: string[]
  /** Not listed once all of these pages are turned off (Settings > Pages). */
  of?: PageId[]
}

export const SECTION_GROUPS: { title: string; links: SectionLink[] }[] = [
  { title: msg('Personalization'), links: [
    { to: 'general', label: msg('General'), topics: [msg('Language'), msg('Time zone'), msg('Start page'), msg('Default mode for new chats'), msg('Long chats'), msg('Active sessions'), msg('Keyboard shortcuts'),
      msg('Offline copy'), msg('Extension and device tokens'), msg('Carry unticked notes in the daily note over to the next day'),
      msg('Ask for confirmation before destructive actions in the UI')] },
    { to: 'appearance', label: msg('Appearance'), topics: [msg('Theme'), msg('Light'), msg('Dark mode'), msg('Density'), msg('Full width'), msg('Accent color'), msg('Fonts'), msg('Background'), msg('Frosted glass'), msg('Power use')] },
    { to: 'pages', label: msg('Pages'), topics: [msg('Rail'), msg('Phone tabs'), msg('All pages'), msg('Sidebar')] },
    { to: 'island', label: msg('Island') },
    { to: 'notifications', label: msg('Notifications'), topics: [msg('Push notifications'), msg('Reminders')] },
    { to: 'focus', label: msg('Focus & music'), topics: [msg('Pomodoro'), msg('Ambient sound')], of: ['focus', 'music'] },
    { to: 'daily-brief', label: msg('Daily Brief'), topics: [msg('Morning schedule')] },
  ] },
  { title: msg('AI & agents'), links: [
    { to: 'providers', label: msg('Providers & Models'), topics: [msg('API key'), msg('Default model')], sensitive: true },
    { to: 'permissions', label: msg('Agent Permissions'), sensitive: true },
    { to: 'skills', label: msg('Skills') },
    { to: 'memory', label: msg('Memory') },
    { to: 'web', label: msg('Web & Search'), sensitive: true },
  ] },
  { title: msg('Connections'), links: [
    { to: 'devices', label: msg('Devices'), topics: [msg('Anemo Desktop')] },
    { to: 'voice', label: msg('Voice'), topics: [msg('Text to speech')] },
    { to: 'dictation', label: msg('Dictation'), topics: [msg('Speech to text')] },
    { to: 'mcp', label: msg('MCP'), sensitive: true },
    { to: 'plugins', label: msg('Plugins'), sensitive: true },
  ] },
  { title: msg('Workspace & access'), links: [
    { to: 'workspace', label: msg('Workspace'), sensitive: true },
    { to: 'properties', label: msg('Properties'), of: ['documents'] },
    { to: 'sharing', label: msg('Shared links') },
    { to: 'usage', label: msg('Usage'), topics: [msg('Cost'), msg('Tokens')] },
    { to: 'advanced', label: msg('Advanced'), topics: [msg('System status'), msg('Security log')] },
  ] },
]

export const SETTINGS_SECTIONS = SECTION_GROUPS.flatMap((group) => group.links)

/** The sections to list, given the pages that are turned off. */
export function visibleSections(off: readonly PageId[]): SectionLink[] {
  return SETTINGS_SECTIONS.filter((s) => !s.of || s.of.some((id) => !off.includes(id)))
}

// Stable fragment IDs let either search open the matching card on a long page.
const anchors: Record<string, string> = {
  Language: 'language', 'Time zone': 'time-zone', 'Default mode for new chats': 'chat-mode', 'Start page': 'start-page',
  'Offline copy': 'offline-copy', 'Extension and device tokens': 'device-tokens',
  'Carry unticked notes in the daily note over to the next day': 'carry-over',
  'Ask for confirmation before destructive actions in the UI': 'confirm-actions',
  'Long chats': 'long-chats', 'Active sessions': 'sessions', 'Keyboard shortcuts': 'keyboard-shortcuts',
  Theme: 'theme', Light: 'theme', 'Dark mode': 'theme', Density: 'theme', 'Full width': 'theme',
  'Accent color': 'accent', Fonts: 'fonts', Background: 'background', 'Frosted glass': 'glass',
  Rail: 'rail', Sidebar: 'rail', 'All pages': 'all-pages',
  'Power use': 'power', 'Phone tabs': 'phone-tabs', 'System status': 'system-status', 'Security log': 'security-log',
}

/** Match words in any order, so "phone tabs" and "tabs phone" find the same section. */
export function sectionMatch(section: SectionLink, query: string, prefix = '') {
  const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean)
  const text = (label: string) => `${label} ${t(label)}`.toLocaleLowerCase()
  const name = `${prefix.toLocaleLowerCase()} ${text(section.label)}`
  const missing = words.filter((word) => !name.includes(word))
  if (!missing.length) return { hint: '', to: section.to }
  const topics = section.topics ?? []
  // Keep a phrase together. "Long chats" must not jump to "Default mode for new chats".
  const matching = topics.filter((topic) => missing.every((word) => text(topic).includes(word)))
  if (!matching.length) return null
  const id = anchors[matching[0]]
  return { to: id ? `${section.to}#${id}` : section.to, hint: matching.map((topic) => t(topic)).slice(0, 2).join(' · ') }
}

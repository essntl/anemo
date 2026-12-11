/**
 * Every keyboard shortcut of the app, in one list. The code that reacts to a key reads
 * its keys from here (useShortcut, or matchesShortcut in a component's own key
 * handler), and the shortcut sheet (press ?) lists the same entries, so the sheet
 * can't fall out of date: changing a key here changes both.
 *
 * Adding a shortcut: add an entry, then react to it with useShortcut(id, …) or
 * matchesShortcut(SHORTCUTS[id], e). guard.test.ts fails for a new keydown
 * listener on window/document that doesn't go through this list.
 */

import { msg } from '@/lib/i18n'

export interface KeyCombo {
  /** KeyboardEvent.key: one character (compared without case) or a name like 'Escape'. */
  key: string
  /** Ctrl, or ⌘ on a Mac (either is accepted on every system). */
  mod?: boolean
  /** true: Shift must be held, false: must not be; left out: either (e.g. ? or +). */
  shift?: boolean
  alt?: boolean
  /** Also reacts to this, but the sheet doesn't show it (= for +, Backspace for Delete). */
  quiet?: boolean
  /** A second key pressed after this one (G then T): a sequence, see useKeySequences. */
  then?: string
}

export interface Shortcut {
  /** Any one of these. */
  keys: KeyCombo[]
  description: string
  area: AreaId
  /** Words before the keys, e.g. "Hold" for a key you keep pressed. */
  prefix?: string
}

export type AreaId = 'everywhere' | 'goto' | 'dictation' | 'search' | 'chat' | 'home' | 'board' | 'documents' | 'focus' | 'music' | 'files' | 'diagram' | 'sketch'

export interface Area {
  id: AreaId
  title: string
  /** The pages this area belongs to: shown first in the sheet there. */
  pages?: (pathname: string) => boolean
}

export const AREAS: Area[] = [
  { id: 'everywhere', title: msg('Everywhere') },
  { id: 'goto', title: msg('Go to (G, then a letter)') },
  { id: 'dictation', title: msg('While dictating') },
  { id: 'search', title: msg('Search box'), pages: (p) => p === '/search' },
  { id: 'chat', title: msg('Chat'), pages: (p) => p === '/' || p.startsWith('/c/') || p === '/chats' },
  { id: 'home', title: msg('Home'), pages: (p) => p === '/home' },
  { id: 'board', title: msg('Boards'), pages: (p) => p === '/home' || p === '/tasks' || p.startsWith('/views/') },
  { id: 'documents', title: msg('Documents'), pages: (p) => p === '/documents' || p.startsWith('/documents/') },
  { id: 'focus', title: msg('Focus'), pages: (p) => p === '/focus' },
  { id: 'music', title: msg('Music'), pages: (p) => p === '/music' },
  { id: 'files', title: msg('Files'), pages: (p) => p === '/files' },
  { id: 'diagram', title: msg('Diagram or chart in full screen') },
  { id: 'sketch', title: msg('Drawing in a sketch') },
]

const ARROWS: KeyCombo[] = [{ key: 'ArrowUp' }, { key: 'ArrowDown' }, { key: 'ArrowLeft' }, { key: 'ArrowRight' }]

export const SHORTCUTS = {
  'app.search': { area: 'everywhere', keys: [{ key: 'k', mod: true }], description: msg('Search everything, open a page or run an action') },
  'app.sidebar': { area: 'everywhere', keys: [{ key: '\\', mod: true }], description: msg('Hide or show the side panel') },
  // Ctrl+1 … Ctrl+9: the places on the rail, in their order (AppLayout). The sheet shows the first and the last.
  'app.pinned': {
    area: 'everywhere',
    keys: ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((key) => ({ key, mod: true, quiet: key !== '1' && key !== '9' })),
    description: msg('Open a place on the rail by its position'),
  },
  'app.capture': { area: 'everywhere', keys: [{ key: 'n' }], description: msg('Capture a task, an event or a note') },
  'app.shortcuts': { area: 'everywhere', keys: [{ key: '?' }], description: msg('Show these keyboard shortcuts') },
  'app.close': { area: 'everywhere', keys: [{ key: 'Escape' }], description: msg('Close a dialog, a menu or the Island’s controls') },
  // Two presses within DOUBLE_PRESS_MS (useDoublePress); also while you type. Two presses leave Caps Lock as it was.
  'app.dictate': { area: 'everywhere', keys: [{ key: 'CapsLock' }], prefix: msg('Press twice'), description: msg('Dictate: start, and again to finish') },

  // G then a letter (useKeySequences in AppLayout): `goto.<page id>` opens that page.
  'goto.home': { area: 'goto', keys: [{ key: 'g', then: 'h' }], description: msg('Home') },
  'goto.notifications': { area: 'goto', keys: [{ key: 'g', then: 'i' }], description: msg('Inbox') },
  'goto.chats': { area: 'goto', keys: [{ key: 'g', then: 'm' }], description: msg('Chats') },
  'goto.tasks': { area: 'goto', keys: [{ key: 'g', then: 't' }], description: msg('Tasks') },
  'goto.calendar': { area: 'goto', keys: [{ key: 'g', then: 'c' }], description: msg('Calendar') },
  'goto.documents': { area: 'goto', keys: [{ key: 'g', then: 'd' }], description: msg('Documents') },
  'goto.files': { area: 'goto', keys: [{ key: 'g', then: 'f' }], description: msg('Files') },
  'goto.projects': { area: 'goto', keys: [{ key: 'g', then: 'p' }], description: msg('Projects') },
  'goto.code': { area: 'goto', keys: [{ key: 'g', then: 'k' }], description: msg('Code') },
  'goto.automations': { area: 'goto', keys: [{ key: 'g', then: 'a' }], description: msg('Automations') },
  'goto.runs': { area: 'goto', keys: [{ key: 'g', then: 'r' }], description: msg('Runs') },
  'goto.agents': { area: 'goto', keys: [{ key: 'g', then: 'l' }], description: msg('Profiles & Skills') },
  'goto.memory': { area: 'goto', keys: [{ key: 'g', then: 'y' }], description: msg('Memory') },
  'goto.activity': { area: 'goto', keys: [{ key: 'g', then: 'v' }], description: msg('Activity') },
  'goto.focus': { area: 'goto', keys: [{ key: 'g', then: 'o' }], description: msg('Focus') },
  'goto.music': { area: 'goto', keys: [{ key: 'g', then: 'u' }], description: msg('Music') },
  'goto.settings': { area: 'goto', keys: [{ key: 'g', then: 's' }], description: msg('Settings') },

  'dictation.cancel': { area: 'dictation', keys: [{ key: 'Escape' }], description: msg('Stop without using what was said') },

  'search.move': { area: 'search', keys: [{ key: 'ArrowUp' }, { key: 'ArrowDown' }], description: msg('Move through the results') },
  'search.open': { area: 'search', keys: [{ key: 'Enter' }], description: msg('Open the chosen result or run the action') },

  'chat.send': { area: 'chat', keys: [{ key: 'Enter', shift: false }, { key: 'Enter', shift: false, mod: true, quiet: true }], description: msg('Send the message') },
  'chat.newline': { area: 'chat', keys: [{ key: 'Enter', shift: true }], description: msg('Start a new line') },
  'chat.allow': { area: 'chat', keys: [{ key: 'Enter', mod: true, shift: true }], description: msg('Allow what the agent asks for, once') },
  'chat.deny': { area: 'chat', keys: [{ key: 'Backspace', mod: true, shift: true }], description: msg('Deny what the agent asks for') },
  'chat.skill': { area: 'chat', keys: [{ key: '/' }], description: msg('At the start of a message: pick a skill') },
  'chat.quickDelete': { area: 'chat', keys: [{ key: 'Shift' }], prefix: msg('Hold'), description: msg('Over the chat list in the sidebar: delete chats with one click') },

  'home.edit': { area: 'home', keys: [{ key: 'e' }], description: msg('Edit the layout, or stop editing') },
  'home.stopEditing': { area: 'home', keys: [{ key: 'Escape' }], description: msg('Stop editing the layout') },
  'home.undo': { area: 'home', keys: [{ key: 'z', mod: true, shift: false }], description: msg('Undo') },
  'home.move': { area: 'home', keys: ARROWS.map((k) => ({ ...k, shift: false })), description: msg('While editing: move the focused widget') },
  'home.resize': { area: 'home', keys: ARROWS.map((k) => ({ ...k, shift: true })), description: msg('While editing: make the focused widget wider, narrower, taller or shorter') },
  'home.hide': { area: 'home', keys: [{ key: 'Delete', shift: false }, { key: 'Backspace', shift: false, quiet: true }], description: msg('While editing: hide the focused widget') },

  'board.open': { area: 'board', keys: [{ key: 'Enter' }], description: msg('Open the focused card') },
  'board.pickUp': { area: 'board', keys: [{ key: ' ' }], description: msg('Pick up the focused card, or put it down where it is') },
  'board.move': { area: 'board', keys: ARROWS.map((k) => ({ ...k, shift: false })), description: msg('While a card is picked up: move it to another column or place') },
  'board.cancel': { area: 'board', keys: [{ key: 'Escape' }], description: msg('Put a picked-up card back where it was') },

  'documents.zen': {
    area: 'documents',
    keys: [{ key: 'z', alt: true }, { key: 'f', mod: true, shift: true, quiet: true }],
    description: msg('Toggle distraction-free Write Mode'),
  },

  'focus.toggle': { area: 'focus', keys: [{ key: ' ' }], description: msg('Start or pause the timer') },
  'focus.reset': { area: 'focus', keys: [{ key: 'r' }], description: msg('Reset the timer') },
  'focus.skip': { area: 'focus', keys: [{ key: 's' }], description: msg('Skip to the next phase') },
  'focus.addMinute': { area: 'focus', keys: [{ key: '+' }, { key: '=', quiet: true }], description: msg('Add a minute') },

  'music.toggle': { area: 'music', keys: [{ key: ' ' }], description: msg('Play or pause') },

  'files.save': { area: 'files', keys: [{ key: 's', mod: true }], description: msg('Save the file you are editing') },
  'files.paste': { area: 'files', keys: [{ key: 'v', mod: true }], description: msg('Paste what you cut or copied into the open folder') },
  'files.cancelPaste': { area: 'files', keys: [{ key: 'Escape' }], description: msg('Forget what you cut or copied') },
  'diagram.zoomIn': { area: 'diagram', keys: [{ key: '+' }, { key: '=', quiet: true }], description: msg('Zoom in') },
  'diagram.zoomOut': { area: 'diagram', keys: [{ key: '-' }], description: msg('Zoom out') },
  'diagram.fit': { area: 'diagram', keys: [{ key: '0' }], description: msg('Fit to the window') },

  // On the sketch canvas (features/sketch/canvas), while it has the focus.
  'sketch.undo': { area: 'sketch', keys: [{ key: 'z', mod: true, shift: false }], description: msg('Undo') },
  'sketch.redo': { area: 'sketch', keys: [{ key: 'z', mod: true, shift: true }, { key: 'y', mod: true }], description: msg('Redo') },
  'sketch.delete': { area: 'sketch', keys: [{ key: 'Delete' }, { key: 'Backspace', quiet: true }], description: msg('Delete what is selected') },
  'sketch.deselect': { area: 'sketch', keys: [{ key: 'Escape' }], description: msg('Clear the selection') },
  'sketch.pan': { area: 'sketch', keys: [{ key: ' ' }], prefix: msg('Hold'), description: msg('Drag to move around the sheet') },
  'sketch.zoomIn': { area: 'sketch', keys: [{ key: '+' }, { key: '=', quiet: true }], description: msg('Zoom in') },
  'sketch.zoomOut': { area: 'sketch', keys: [{ key: '-' }], description: msg('Zoom out') },
  'sketch.fit': { area: 'sketch', keys: [{ key: '0' }], description: msg('Fit the drawing to the window') },
  'sketch.pen': { area: 'sketch', keys: [{ key: 'p' }], description: msg('Pen') },
  'sketch.highlighter': { area: 'sketch', keys: [{ key: 'h' }], description: msg('Highlighter') },
  'sketch.eraser': { area: 'sketch', keys: [{ key: 'e' }], description: msg('Eraser') },
  'sketch.select': { area: 'sketch', keys: [{ key: 'v' }], description: msg('Select') },
  'sketch.text': { area: 'sketch', keys: [{ key: 't' }], description: msg('Text') },
  'sketch.line': { area: 'sketch', keys: [{ key: 'l' }], description: msg('Line') },
  'sketch.arrow': { area: 'sketch', keys: [{ key: 'a' }], description: msg('Arrow') },
  'sketch.rect': { area: 'sketch', keys: [{ key: 'r' }], description: msg('Rectangle') },
  'sketch.ellipse': { area: 'sketch', keys: [{ key: 'o' }], description: msg('Ellipse') },
} satisfies Record<string, Shortcut>

export type ShortcutId = keyof typeof SHORTCUTS

export function shortcut(id: ShortcutId): Shortcut {
  return SHORTCUTS[id]
}

/** A DOM or React key event: only these parts are read. */
export type KeyPress = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>

export function matchesCombo(combo: KeyCombo, e: KeyPress): boolean {
  // A sequence is two presses, never one (useKeySequences follows those).
  if (combo.then) return false
  if (Boolean(combo.mod) !== (e.ctrlKey || e.metaKey)) return false
  if (Boolean(combo.alt) !== e.altKey) return false
  if (combo.shift !== undefined && combo.shift !== e.shiftKey) return false
  return combo.key.length === 1 ? e.key.toLowerCase() === combo.key.toLowerCase() : e.key === combo.key
}

/** Whether this key press is one of the shortcut's keys. */
export function matchesShortcut(s: Shortcut, e: KeyPress): boolean {
  return s.keys.some((combo) => matchesCombo(combo, e))
}

/** Macs (and iPads/iPhones with a keyboard) show ⌘ and ⌥ instead of Ctrl and Alt. */
export function isApple(): boolean {
  if (typeof navigator === 'undefined') return false
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || ''
  return /mac|iphone|ipad|ipod/i.test(platform)
}

const KEY_NAMES: Record<string, string> = {
  ' ': 'Space',
  Escape: 'Esc',
  CapsLock: 'Caps Lock',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
}

/** The keys to press for one combination, in order, e.g. ['Ctrl', 'K'] or ['⌘', 'K']. */
export function comboLabels(combo: KeyCombo, apple: boolean): string[] {
  const parts: string[] = []
  if (combo.mod) parts.push(apple ? '⌘' : 'Ctrl')
  if (combo.alt) parts.push(apple ? '⌥' : 'Alt')
  if (combo.shift) parts.push(apple ? '⇧' : 'Shift')
  for (const key of [combo.key, combo.then]) if (key) parts.push(KEY_NAMES[key] ?? (key.length === 1 ? key.toUpperCase() : key))
  return parts
}

/** The combinations the sheet shows for a shortcut (without the quiet ones). */
export function shownCombos(s: Shortcut, apple: boolean): string[][] {
  return s.keys.filter((k) => !k.quiet).map((k) => comboLabels(k, apple))
}

/** One line of text for a shortcut's keys, for a tooltip: "Ctrl+K", "⌘K". */
export function shortcutText(id: ShortcutId, apple = isApple()): string {
  const [first] = shownCombos(SHORTCUTS[id], apple)
  // A sequence is pressed one key after the other: "G T".
  if ((SHORTCUTS[id] as Shortcut).keys.some((k) => k.then)) return first.join(' ')
  return apple ? first.join('') : first.join('+')
}

/** The sheet's sections: the areas of the page you are on first, then Everywhere, then the rest. */
export function sheetSections(pathname: string): { area: Area; shortcuts: { id: ShortcutId; shortcut: Shortcut }[] }[] {
  const entries = Object.entries(SHORTCUTS) as [ShortcutId, Shortcut][]
  const here = AREAS.filter((a) => a.pages?.(pathname))
  const ordered = [...here, ...AREAS.filter((a) => !here.includes(a))]
  return ordered
    .map((area) => ({ area, shortcuts: entries.filter(([, s]) => s.area === area.id).map(([id, s]) => ({ id, shortcut: s })) }))
    .filter((section) => section.shortcuts.length > 0)
}

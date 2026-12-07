/**
 * The Claude Code commands a Code box offers when "/" is typed (docs/specs/45-code-commands.md
 * §1): a short list over the box, picked with a click, or the arrow keys and Enter or Tab
 * (Escape hides it). Picking one runs it in the command panel and empties the box; no job
 * starts. A box sends a whole command ("/usage") the same way.
 */
import { type KeyboardEvent, type ReactNode, useId, useState } from 'react'
import { Terminal } from 'lucide-react'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'
import type { CodeCommandName, CodeEngine } from './api'
import { slashMatches } from './codeCommands'

export interface SlashMenu {
  /** The list (null while nothing matches). */
  menu: ReactNode
  /** The box's key handler first: true when the menu took the key. */
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean
  /** For the box: aria-controls / aria-activedescendant while the list shows. */
  aria: { 'aria-controls'?: string; 'aria-activedescendant'?: string; 'aria-autocomplete': 'list' }
}

export function useSlashMenu(
  text: string,
  onRun: (command: CodeCommandName) => void,
  enabled = true,
  engine: CodeEngine = 'claude',
): SlashMenu {
  const id = useId()
  const [active, setActive] = useState(0)
  const [hiddenFor, setHiddenFor] = useState<string | null>(null)
  const matches = enabled && hiddenFor !== text ? slashMatches(text, engine) : []
  const current = Math.min(active, Math.max(matches.length - 1, 0))
  const pick = (name: CodeCommandName) => {
    setActive(0)
    onRun(name)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!matches.length || e.nativeEvent.isComposing) return false
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const step = e.key === 'ArrowDown' ? 1 : -1
      setActive((current + step + matches.length) % matches.length)
      return true
    }
    if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
      e.preventDefault()
      pick(matches[current].name)
      return true
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setHiddenFor(text)
      return true
    }
    return false
  }

  const menu = matches.length ? (
    <div id={id} role="listbox" aria-label={engine === 'opencode' ? t('OpenCode commands') : engine === 'antigravity' ? t('Antigravity commands') : t('Claude Code commands')} data-testid="code-slash-menu"
      className="pop mb-1.5 max-h-56 overflow-y-auto rounded-card border border-border bg-card p-1 shadow-float">
      {matches.map((c, i) => (
        <div key={c.name} id={`${id}-${c.name}`} role="option" aria-selected={i === current}
          // Not onClick: the box would lose focus (and an on-screen keyboard close) first.
          onMouseDown={(e) => { e.preventDefault(); pick(c.name) }} onMouseEnter={() => setActive(i)}
          className={cn('flex min-w-0 cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 text-sm pointer-coarse:py-2.5',
            i === current ? 'bg-accent-soft text-text' : 'text-muted')}>
          <Terminal aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          <span className="shrink-0 font-mono font-medium text-text">/{c.name}</span>
          <span className="min-w-0 truncate text-xs">{t(c.hint)}</span>
        </div>
      ))}
      <p className="px-2 pb-0.5 pt-1 text-xs text-subtle">{t('Runs on the computer at once: no job starts, no model is called.')}</p>
    </div>
  ) : null

  return {
    menu,
    onKeyDown,
    aria: matches.length
      ? { 'aria-controls': id, 'aria-activedescendant': `${id}-${matches[current].name}`, 'aria-autocomplete': 'list' }
      : { 'aria-autocomplete': 'list' },
  }
}

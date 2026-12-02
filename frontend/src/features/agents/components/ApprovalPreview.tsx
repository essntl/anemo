/**
 * Exactly what an approval would do (spec 33 §5.5), from the call's own arguments: the diff
 * of a document or file edit, the full text that would be written, the shell command, and
 * for any other tool its longer texts in full (a message to someone, a page to post). The
 * list of a bulk change is BatchItems. Nothing here is fetched: the arguments are the call's.
 */
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'
import type { ToolCallView } from '../api'
import { lineDiff } from '../lineDiff'

const EDITS = new Set(['edit_document', 'edit_file'])
const WRITES = new Set(['write_document', 'write_file'])
const block = 'max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-surface p-2 font-mono text-xs'

function Diff({ before, after }: { before: string; after: string }) {
  return (
    <div className={block} data-testid="approval-diff">
      {lineDiff(before, after).map((line, i) => (
        <div key={i} className={cn(line.kind === 'removed' && 'bg-error/10 text-error line-through decoration-error/40',
          line.kind === 'added' && 'bg-success/10 text-success')}>
          <span aria-hidden className="mr-2 select-none text-subtle">{line.kind === 'removed' ? '−' : line.kind === 'added' ? '+' : ' '}</span>
          {line.text || ' '}
          <span className="sr-only">{line.kind === 'removed' ? t('(removed)') : line.kind === 'added' ? t('(added)') : ''}</span>
        </div>
      ))}
    </div>
  )
}

/** Which arguments of an unknown tool are texts worth showing in full. */
export function longTexts(args: Record<string, unknown>): [string, string][] {
  return Object.entries(args).filter((e): e is [string, string] => typeof e[1] === 'string' && (e[1].length > 60 || e[1].includes('\n')))
}

export function ApprovalPreview({ call }: { call: ToolCallView }) {
  const args = call.args as Record<string, unknown>
  const path = typeof args.path === 'string' ? args.path : null
  if (EDITS.has(call.tool_name) && typeof args.old_text === 'string' && typeof args.new_text === 'string') {
    return (
      <div className="mt-2 flex flex-col gap-1">
        {path && <span className="font-mono text-xs text-muted">{path}</span>}
        <Diff before={args.old_text} after={args.new_text} />
      </div>
    )
  }
  if (WRITES.has(call.tool_name) && typeof args.content === 'string') {
    return (
      <div className="mt-2 flex flex-col gap-1">
        {path && <span className="font-mono text-xs text-muted">{t('The whole text of {path}', { path })}</span>}
        <pre className={block} data-testid="approval-text">{args.content}</pre>
      </div>
    )
  }
  if (call.tool_name === 'run_shell' && typeof args.command === 'string') {
    return (
      <div className="mt-2 flex flex-col gap-1">
        <pre className={block} data-testid="approval-command">{args.command}</pre>
        {typeof args.cwd === 'string' && args.cwd !== '.' && <span className="text-xs text-muted">{t('In {folder}', { folder: args.cwd })}</span>}
      </div>
    )
  }
  const texts = longTexts(args)
  if (texts.length === 0) return null
  return (
    <div className="mt-2 flex flex-col gap-2">
      {texts.map(([name, text]) => (
        <div key={name} className="flex flex-col gap-1">
          <span className="font-mono text-xs text-muted">{name}</span>
          <pre className={block} data-testid="approval-text">{text}</pre>
        </div>
      ))}
    </div>
  )
}

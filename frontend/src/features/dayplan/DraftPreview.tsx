/**
 * The "Plan your day" form's draft without Anemo (docs/specs/36-planning.md): the blocks the
 * scheduler made from the free time, the deadlines, the priorities and the estimates. Nothing
 * has changed yet: Apply makes it today's plan, "Plan with Anemo" lets the agent start from it.
 */
import { formatDuration } from '@/lib/format'
import { plural, t } from '@/lib/i18n'
import type { Draft } from './api'

export function DraftPreview({ draft }: { draft: Draft }) {
  return (
    <div className="flex flex-col gap-4" data-testid="day-plan-draft">
      <p className="text-sm text-muted">
        {t('{planned} planned of {free} free.', {
          planned: formatDuration(draft.planned_minutes * 60),
          free: formatDuration(draft.free_minutes * 60),
        })}
      </p>
      {draft.items.length === 0 ? (
        <p className="text-sm">{t('Nothing fits in the free time left today.')}</p>
      ) : (
        <ol className="flex flex-col gap-1.5">
          {draft.items.map((item) => (
            <li key={item.task_id} className="flex items-baseline gap-3 rounded-control border border-border px-3 py-2">
              <span className="shrink-0 text-sm tabular-nums text-muted">{item.start}–{item.end}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{item.title}</span>
                {(!item.estimated || item.rest_minutes > 0) && (
                  <span className="block text-xs text-muted">
                    {!item.estimated && t('No estimate: 30 minutes assumed.')}
                    {!item.estimated && item.rest_minutes > 0 && ' '}
                    {item.rest_minutes > 0 && t('{rest} left for another day.', { rest: formatDuration(item.rest_minutes * 60) })}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
      {draft.left_out.length > 0 && (
        <div className="text-sm">
          <p className="font-medium">{plural(draft.left_out.length, 'No room for {n} task', 'No room for {n} tasks')}</p>
          <p className="text-muted">{draft.left_out.map((w) => w.title).join(', ')}</p>
        </div>
      )}
    </div>
  )
}

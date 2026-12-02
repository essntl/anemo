/**
 * Hand a task to Anemo (docs/specs/40-handoff.md), on the task: the button, then the run's
 * state as it goes (working, waiting for you, finished: review it) with a link to its chat,
 * where its steps, approvals and results are.
 */
import { Link } from 'react-router'
import { Bot, CheckCircle2, Loader2, MessageCircleQuestion, TriangleAlert } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { toast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'
import { type Handoff, isWorking, useHandOver, useHandoff } from './api'

function State({ h }: { h: Handoff }) {
  const working = isWorking(h)
  const failed = h.status === 'failed' || h.status === 'cancelled'
  const icon = h.waiting_for_you ? <MessageCircleQuestion /> : working ? <Loader2 className="animate-spin" /> : failed ? <TriangleAlert /> : <CheckCircle2 />
  const text = h.waiting_for_you ? t('Anemo is waiting for you')
    : working ? t('Anemo is working on it')
      : failed ? t('Anemo stopped') : t('Anemo finished: review it')
  return (
    <div className="flex flex-col gap-1">
      <div className={cn('flex items-center gap-2 text-sm font-medium [&>svg]:h-4 [&>svg]:w-4',
        h.waiting_for_you ? 'text-warning' : failed ? 'text-error' : working ? 'text-accent' : 'text-success')} data-testid="handoff-state">
        {icon}<span>{text}</span>
      </div>
      {h.outcome && !working && <p className="text-sm text-muted">{h.outcome}</p>}
      {h.conversation_id && (
        <Link to={`/c/${h.conversation_id}`} className="self-start text-sm font-medium text-accent hover:underline">
          {h.waiting_for_you ? t('Answer in the chat') : t('Open the chat')}
        </Link>
      )}
    </div>
  )
}

export function HandoffPanel({ taskId, open }: { taskId: string; open: boolean }) {
  const handoff = useHandoff(taskId)
  const hand = useHandOver(taskId)
  const h = handoff.data
  const working = isWorking(h)
  return (
    <section aria-label={t('Anemo')} className="flex flex-col gap-2">
      {h && <State h={h} />}
      {open && !working && (
        <Button size="sm" variant={h ? 'secondary' : 'primary'} className="self-start" icon={<Bot className="h-3.5 w-3.5" />} loading={hand.isPending}
          onClick={() => hand.mutate(undefined, { onError: (err) => toast({ message: errorMessage(err), level: 'error' }) })}>
          {h ? t('Hand to Anemo again') : t('Hand to Anemo')}
        </Button>
      )}
    </section>
  )
}

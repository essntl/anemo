import { useCallback, useRef, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Info } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { useCloseOnScroll } from '@/hooks/useCloseOnScroll'
import { msg, t } from '@/lib/i18n'

const CAPABILITY_LABELS: Record<string, string> = {
  tools: msg('Tools'),
  vision: msg('Vision'),
  reasoning: msg('Reasoning'),
  pdf: 'PDF',
  structured_output: 'JSON',
  embeddings: msg('Embeddings'),
  transcription: msg('Speech to text'),
  image_generation: msg('Image generation'),
}

export function CapabilityChips({ capabilities }: { capabilities: Record<string, boolean> }) {
  const on = Object.keys(CAPABILITY_LABELS).filter((k) => capabilities[k])
  if (on.length === 0) return <span className="text-xs text-subtle">{t('Chat only')}</span>
  return (
    <div className="flex flex-wrap gap-1">
      {on.map((k) => (
        <Badge key={k} tone={k === 'reasoning' ? 'accent' : 'neutral'}>{t(CAPABILITY_LABELS[k])}</Badge>
      ))}
    </div>
  )
}

/**
 * The same tags behind one small button, for places where they would crowd out the
 * model's name (lists on a phone). Press it to see them.
 */
export function CapabilityInfo({ name, capabilities }: { name: string; capabilities: Record<string, boolean> }) {
  const [open, setOpen] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)
  useCloseOnScroll(open, useCallback(() => setOpen(false), []), contentRef)
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        aria-label={t('What {name} can do', { name })}
        className="press flex h-10 w-10 shrink-0 items-center justify-center rounded-control text-muted hover:bg-surface-hover hover:text-text"
      >
        <Info className="h-4 w-4" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content ref={contentRef} align="end" sideOffset={4} collisionPadding={12}
          className="pop z-50 max-w-[16rem] rounded-card border border-border bg-card p-3 shadow-float">
          <CapabilityChips capabilities={capabilities} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

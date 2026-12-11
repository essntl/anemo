import { useRef } from 'react'
import { Search, X } from 'lucide-react'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'

/** A local filter. Enter may open the sole match, Escape clears the filter. */
export function FilterField({ label, value, onChange, onSubmit, className }: {
  label: string
  value: string
  onChange: (value: string) => void
  onSubmit?: () => void
  className?: string
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className={cn('flex items-center gap-2 rounded-control border border-border-strong bg-card px-3 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent-soft', className)}>
      <Search className="size-4 shrink-0 text-muted" aria-hidden />
      <input ref={input} role="searchbox" aria-label={label} placeholder={label}
        className="h-10 min-w-0 flex-1 bg-transparent text-base text-text placeholder:text-muted focus:outline-none"
        value={value} onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape' && value) {
            e.preventDefault()
            e.stopPropagation()
            onChange('')
          }
          if (e.key === 'Enter' && value.trim()) onSubmit?.()
        }} />
      {value && (
        <button type="button" aria-label={t('Clear the search')}
          className="press relative -mr-2 flex size-8 items-center justify-center rounded-full text-muted hover:bg-surface-hover hover:text-text touch-target"
          onClick={() => { onChange(''); input.current?.focus() }}>
          <X className="size-4" aria-hidden />
        </button>
      )}
    </div>
  )
}

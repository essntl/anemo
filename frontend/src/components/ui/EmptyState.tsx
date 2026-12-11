import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

/**
 * What a list shows while it has nothing in it. `compact`: a smaller block inside a
 * card, for a page where it sits under a header and tabs (Automations); extra
 * content (templates to start from) goes in `children`, under the action.
 */
export function EmptyState({
  icon,
  title,
  description,
  action,
  compact = false,
  children,
}: {
  icon?: ReactNode
  title: string
  description?: string
  action?: ReactNode
  compact?: boolean
  children?: ReactNode
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center text-center',
      compact ? 'rounded-card border border-border bg-card px-5 py-8 shadow-soft' : 'px-5 py-12 md:py-16')}>
      {icon && (
        <div className={cn('empty-symbol relative isolate flex items-center justify-center rounded-2xl', compact ? 'mb-4 size-12' : 'mb-6 size-16 [&>svg]:size-7')}>
          {icon}
        </div>
      )}
      <h3 className="text-xl font-semibold tracking-tight">{title}</h3>
      {description && <p className="mt-2 max-w-sm text-base text-muted">{description}</p>}
      {action && <div className={compact ? 'mt-4' : 'mt-5'}>{action}</div>}
      {children}
    </div>
  )
}

import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { usePageColumn } from './topBarSlots'

/**
 * A page's content column: centred, at most 960 px (`max-w-content`) or, for the chat
 * column, 760 px (`max-w-chat`), with the page's padding around it. `wide` is 960 px and,
 * in windows from 1536 px, 1320 px (`max-w-content-wide`): for a page laid out side by side
 * (Profile), never stretched further on an ultrawide. `full` (the page's Full width,
 * Settings > Appearance) lets it use the whole window instead.
 *
 * The padding is outside the width (`box-content`), so the text itself is 960 px wide at
 * most, and the top bar lines the page's title and buttons up with the same column.
 * Wide content inside it (tables, code, boards) may be wider than the column inside its
 * own box (`overflow-x-auto` on that box), never by making the page scroll sideways.
 */
export function PageBody({ width = 'content', full = false, className, children }: {
  width?: 'content' | 'wide' | 'chat'
  full?: boolean
  className?: string
  children?: ReactNode
}) {
  usePageColumn(full ? null : width)
  return (
    <div data-page-body={full ? 'full' : width}
      className={cn('mx-auto box-content px-4 pb-4 pt-1 md:px-8 md:pb-8 md:pt-2', full ? 'max-w-none' : width === 'chat' ? 'max-w-chat' : width === 'wide' ? 'max-w-content 2xl:max-w-content-wide' : 'max-w-content', className)}>
      {children}
    </div>
  )
}

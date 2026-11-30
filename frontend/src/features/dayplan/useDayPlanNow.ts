/** Day plan in the Dynamic Island: what is going on now (docs/specs/31-day-plan.md §3). */
import { useEffect, useRef } from 'react'
import { useNow } from '@/hooks/useNow'
import { t } from '@/lib/i18n'
import { islandAlert } from '@/features/island/alerts'
import { useSettings } from '@/features/settings/api'
import { useDayPlan } from './api'
import { minutesNow, type Now, nowIn } from './timeline'

/** Where now is in today's plan, or null (not planned, nothing timed left, Day plan off). */
export function useDayPlanNow(): Now {
  const settings = useSettings()
  const plan = useDayPlan(!!settings.data?.day_plan?.enabled)
  const minutes = minutesNow(new Date(useNow()))
  const data = plan.data
  const now = data?.state === 'planned' ? nowIn(data.items, minutes) : null
  // The alert when the task going on changes to another one (not when the app opens).
  const before = useRef<string | null | undefined>(undefined)
  const current = now?.kind === 'current' ? now.item.task_id : null
  const loaded = !!data
  useEffect(() => {
    if (!loaded) return
    const was = before.current
    before.current = current
    if (was === undefined || current === null || was === current || now?.kind !== 'current') return
    islandAlert({
      title: t('Now: {title}', { title: now.item.title }),
      body: t('until {time}', { time: now.until }),
      icon: 'timer',
      key: 'day-plan',
      deferrable: true,
    })
  }, [loaded, current, now])
  return now
}

export function planSummary(now: NonNullable<Now>): string {
  return now.kind === 'current'
    ? t('{title} · until {time}', { title: now.item.title, time: now.until })
    : t('Next: {title} at {time}', { title: now.item.title, time: now.at })
}


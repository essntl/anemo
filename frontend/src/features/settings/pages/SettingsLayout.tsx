import { FilterField } from '@/components/ui/FilterField'
import { PageBody } from '@/components/ui/PageBody'
import { PageHeader } from '@/components/ui/PageHeader'
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation, useMatch, useNavigate } from 'react-router'
import { ChevronLeft, ChevronRight, ShieldCheck } from 'lucide-react'
import { useBackLink } from '@/hooks/historyTrail'
import { useDeviceClass } from '@/hooks/useDeviceClass'
import { cn } from '@/lib/cn'
import { useOffPages } from '../navigation'
import { SECTION_GROUPS, sectionMatch, visibleSections } from '../sections'
import { t } from '@/lib/i18n'

function SectionLink({ to, children, sensitive }: { to: string; children: ReactNode; sensitive?: boolean }) {
  return (
    <NavLink
      to={to}
      className={({ isActive }) =>
        cn(
          'flex min-h-9 items-center gap-2 rounded-control px-3 text-sm font-medium',
          // A list of its own (below 1024px): rows as tall as a phone's, with a chevron.
          'max-lg:min-h-12 max-lg:rounded-none max-lg:py-3 max-lg:text-lg max-lg:first:rounded-t-card max-lg:last:rounded-b-card',
          isActive ? 'bg-accent-soft font-semibold text-text ring-1 ring-inset ring-accent/60' : 'text-text press-row lg:text-muted hover:text-text',
        )
      }
    >
      <span className="flex-1">{children}</span>
      {sensitive && <ShieldCheck className="h-3.5 w-3.5 text-muted" aria-label={t('Security-sensitive')} />}
      <ChevronRight className="h-4 w-4 text-muted lg:hidden" />
    </NavLink>
  )
}

/** /settings itself: from 1024px it jumps to the first section; narrower, it is the section list. */
export function SettingsIndex() {
  const { wide } = useDeviceClass()
  return wide ? <Navigate to="general" replace /> : null
}

/**
 * From 1024px: the section list on the left, the section on the right.
 * Narrower (phones, a tablet upright; spec 28 §4): /settings is the list; each section is
 * its own page with a back link.
 */
export function SettingsLayout() {
  const isIndex = useMatch('/settings') !== null
  const { pathname, hash, key } = useLocation()
  const navigate = useNavigate()
  const back = useBackLink((address) => address.split(/[?#]/)[0] === '/settings')
  const { device, wide } = useDeviceClass()
  const content = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const column = content.current
    if (!hash || !column) return
    // A list above the destination (e.g. active sessions) can arrive after the
    // first paint. Keep the target in view until the user takes control.
    let target: HTMLElement | null = null
    const align = () => {
      const next = document.getElementById(hash.slice(1))
      if (!next || !column.contains(next)) return
      target = next
      target.dataset.settingTarget = ''
      target.scrollIntoView?.({ block: 'start' })
    }
    align()
    const observer = new ResizeObserver(align)
    observer.observe(column)
    const stop = () => observer.disconnect()
    const events = ['pointerdown', 'wheel', 'keydown', 'touchstart']
    for (const event of events) window.addEventListener(event, stop, { passive: true })
    return () => {
      stop()
      for (const event of events) window.removeEventListener(event, stop)
      if (target) delete target.dataset.settingTarget
    }
  }, [hash, key, device, wide])
  const sections = visibleSections(useOffPages())
  const [filter, setFilter] = useState('')
  const query = filter.trim().toLocaleLowerCase()
  const matches = new Map(sections.flatMap((section) => {
    const match = sectionMatch(section, query)
    return match ? [[section, match] as const] : []
  }))
  const onlyMatch = matches.size === 1 ? matches.values().next().value : null
  const section = useMatch('/settings/:section')?.params.section
  const current = sections.find((s) => s.to === section)
  // The section's name is the page's title. Below 1024px one section shows at a time, with
  // the way back to the list before its name.
  const phoneSection = !wide && !isIndex && current
  return (
    // The section list and the section share the content column.
    <PageBody className="flex gap-8">
      <PageHeader title={current && !isIndex ? t(current.label) : t('Settings')}
        before={phoneSection ? (
          <Link to="/settings" replace onClick={back} aria-label={t('Back to Settings')}
            className="-ml-2 flex h-10 w-8 items-center justify-center rounded-control text-muted hover:text-text pointer-coarse:h-11 pointer-coarse:w-11">
            <ChevronLeft className="h-5 w-5" />
          </Link>
        ) : undefined} />
      <div className={cn('w-full shrink-0 lg:sticky lg:top-2 lg:block lg:max-h-[calc(100dvh-5rem)] lg:w-56 lg:self-start lg:overflow-y-auto lg:overscroll-contain lg:rounded-card lg:border lg:border-border lg:bg-card lg:px-2 lg:pb-3', !isIndex && 'hidden')}>
        <nav aria-label={t('Settings')} className="flex flex-col gap-4">
          <FilterField label={t('Filter sections')} value={filter} onChange={setFilter}
            className="lg:sticky lg:top-2 lg:z-10 lg:mt-2 lg:shadow-[0_-8px_0_0_var(--card),0_6px_0_0_var(--card)]"
            onSubmit={onlyMatch ? () => void navigate(`/settings/${onlyMatch.to}`) : undefined} />
          {matches.size === 0 && <p role="status" className="px-3 text-sm text-muted">{t('No matching sections')}</p>}
          {SECTION_GROUPS.map((group) => {
            const links = group.links.filter((s) => matches.has(s))
            if (!links.length) return null
            return (
              <section key={group.title} className="flex flex-col">
                <h2 className="mb-2 px-1 text-sm font-bold text-text lg:mb-1 lg:px-3 lg:text-xs lg:uppercase lg:tracking-wider lg:text-muted">{t(group.title)}</h2>
                <div className="flex flex-col max-lg:divide-y max-lg:divide-border max-lg:rounded-card max-lg:border max-lg:border-border max-lg:bg-card max-lg:shadow-soft lg:gap-0.5">
                  {links.map((s) => (
                    <SectionLink key={s.to} to={matches.get(s)!.to} sensitive={s.sensitive}>
                      {t(s.label)}
                      {matches.get(s)?.hint && <span className="block text-sm font-normal text-muted">{matches.get(s)?.hint}</span>}
                    </SectionLink>
                  ))}
                </div>
              </section>
            )
          })}
        </nav>
      </div>
      {/* Another settings page fades in where the last one was; the list beside it stays. */}
      <div ref={content} key={pathname} className={cn('swap-in min-w-0 flex-1 [&_[id]]:scroll-mt-3 [&_[data-setting-target]]:outline-2 [&_[data-setting-target]]:outline-offset-2 [&_[data-setting-target]]:outline-accent', isIndex && 'hidden lg:block')}>
        <Outlet />
      </div>
    </PageBody>
  )
}

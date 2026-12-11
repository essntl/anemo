import { PageBody } from '@/components/ui/PageBody'
import { PageHeader } from '@/components/ui/PageHeader'
import { type ReactNode, useState } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation, useMatch } from 'react-router'
import { ChevronLeft, ChevronRight, Search, ShieldCheck } from 'lucide-react'
import { useDeviceClass } from '@/hooks/useDeviceClass'
import { cn } from '@/lib/cn'
import { useOffPages } from '../navigation'
import { SECTION_GROUPS, visibleSections } from '../sections'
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
          isActive ? 'bg-accent-soft text-accent' : 'text-text press-row lg:text-muted hover:text-text',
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
  const { pathname } = useLocation()
  const { wide } = useDeviceClass()
  const sections = visibleSections(useOffPages())
  const [filter, setFilter] = useState('')
  const query = filter.trim().toLocaleLowerCase()
  const matches = sections.filter((s) => t(s.label).toLocaleLowerCase().includes(query))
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
          <Link to="/settings" aria-label={t('Back to Settings')}
            className="-ml-2 flex h-10 w-8 items-center justify-center rounded-control text-muted hover:text-text pointer-coarse:h-11 pointer-coarse:w-11">
            <ChevronLeft className="h-5 w-5" />
          </Link>
        ) : undefined} />
      <div className={cn('w-full shrink-0 lg:block lg:w-52', !isIndex && 'hidden')}>
        <nav aria-label={t('Settings')} className="flex flex-col gap-4">
          <label className="flex items-center gap-2 rounded-control border border-border-strong bg-card px-3 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent-soft">
            <Search className="h-4 w-4 shrink-0 text-muted" />
            <input type="search" value={filter} onChange={(event) => setFilter(event.target.value)}
              aria-label={t('Filter sections')} placeholder={t('Filter sections')}
              className="h-10 w-full min-w-0 bg-transparent text-base text-text placeholder:text-muted outline-none lg:h-9" />
          </label>
          {matches.length === 0 && <p role="status" className="px-3 text-sm text-muted">{t('No matching sections')}</p>}
          {SECTION_GROUPS.map((group) => {
            const links = group.links.filter((s) => matches.includes(s))
            if (!links.length) return null
            return (
              <section key={group.title} className="flex flex-col">
                <h2 className="mb-2 px-1 text-sm font-bold text-text lg:mb-1 lg:px-3 lg:text-xs lg:uppercase lg:tracking-wider lg:text-muted">{t(group.title)}</h2>
                <div className="flex flex-col max-lg:divide-y max-lg:divide-border max-lg:rounded-card max-lg:border max-lg:border-border max-lg:bg-card max-lg:shadow-soft lg:gap-0.5">
                  {links.map((s) => (
                    <SectionLink key={s.to} to={s.to} sensitive={s.sensitive}>{t(s.label)}</SectionLink>
                  ))}
                </div>
              </section>
            )
          })}
        </nav>
      </div>
      {/* Another settings page fades in where the last one was; the list beside it stays. */}
      <div key={pathname} className={cn('swap-in min-w-0 flex-1', isIndex && 'hidden lg:block')}>
        <Outlet />
      </div>
    </PageBody>
  )
}

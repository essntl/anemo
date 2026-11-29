import { PageBody } from '@/components/ui/PageBody'
import { PageHeader } from '@/components/ui/PageHeader'
import type { ReactNode } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation, useMatch } from 'react-router'
import { ChevronLeft, ChevronRight, ShieldCheck } from 'lucide-react'
import { useDeviceClass } from '@/hooks/useDeviceClass'
import { cn } from '@/lib/cn'
import { useOffPages } from '../navigation'
import { visibleSections } from '../sections'
import { t } from '@/lib/i18n'

function SectionLink({ to, children, sensitive }: { to: string; children: ReactNode; sensitive?: boolean }) {
  return (
    <NavLink
      to={to}
      className={({ isActive }) =>
        cn(
          'flex h-9 items-center gap-2 rounded-control px-3 text-sm font-medium',
          // A list of its own (below 1024px): rows as tall as a phone's, with a chevron.
          'max-lg:h-12 max-lg:text-lg',
          isActive ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface-hover hover:text-text',
        )
      }
    >
      <span className="flex-1">{children}</span>
      {sensitive && <ShieldCheck className="h-3.5 w-3.5 opacity-60" aria-label={t('Security-sensitive')} />}
      <ChevronRight className="h-4 w-4 text-subtle lg:hidden" />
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
        <nav className="flex flex-col gap-0.5">
          {sections.map((s) => (
            <SectionLink key={s.to} to={s.to} sensitive={s.sensitive}>
              {t(s.label)}
            </SectionLink>
          ))}
        </nav>
      </div>
      {/* Another settings page fades in where the last one was; the list beside it stays. */}
      <div key={pathname} className={cn('swap-in min-w-0 flex-1', isIndex && 'hidden lg:block')}>
        <Outlet />
      </div>
    </PageBody>
  )
}

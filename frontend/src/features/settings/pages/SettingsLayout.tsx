import { FilterField } from '@/components/ui/FilterField'
import { PageBody } from '@/components/ui/PageBody'
import { PageHeader } from '@/components/ui/PageHeader'
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation, useMatch, useNavigate } from 'react-router'
import {
  Bell, Blocks, Brain, Cable, ChartColumn, ChevronLeft, ChevronRight, Database, FolderOpen,
  Globe, LayoutGrid, Link2, type LucideIcon, Mic, Monitor, Palette, PanelTop, Settings2,
  ShieldCheck, SlidersHorizontal, Sparkles, Sun, Timer, Volume2, WandSparkles,
} from 'lucide-react'
import { useDeviceClass } from '@/hooks/useDeviceClass'
import { cn } from '@/lib/cn'
import { useOffPages } from '../navigation'
import { SECTION_GROUPS, sectionMatch, visibleSections } from '../sections'
import { t } from '@/lib/i18n'

const SECTION_ICONS: Record<string, LucideIcon> = {
  general: SlidersHorizontal, appearance: Palette, pages: LayoutGrid, island: PanelTop,
  notifications: Bell, focus: Timer, 'daily-brief': Sun, providers: Sparkles,
  permissions: ShieldCheck, skills: WandSparkles, memory: Brain, web: Globe,
  devices: Monitor, voice: Volume2, dictation: Mic, mcp: Cable, plugins: Blocks,
  workspace: FolderOpen, properties: Database, sharing: Link2, usage: ChartColumn, advanced: Settings2,
}

function SectionLink({ to, children, sensitive }: { to: string; children: ReactNode; sensitive?: boolean }) {
  const Icon = SECTION_ICONS[to.split('#')[0]] ?? Settings2
  return (
    <NavLink
      to={to}
      className={({ isActive }) =>
        cn(
          'flex min-h-10 items-center gap-2.5 rounded-control px-2 text-base font-medium lg:text-sm',
          // A list of its own (below 1024px): rows as tall as a phone's, with a chevron.
          'max-lg:min-h-12 max-lg:rounded-none max-lg:px-3 max-lg:py-2.5 max-lg:text-lg max-lg:first:rounded-t-card max-lg:last:rounded-b-card',
          isActive ? 'bg-accent-soft font-semibold text-text' : 'text-text press-row lg:text-muted hover:text-text',
        )
      }
    >
      <span aria-hidden className="section-symbol flex size-8 shrink-0 items-center justify-center rounded-lg lg:size-7">
        <Icon className="size-4.5 lg:size-4" />
      </span>
      <span className="min-w-0 flex-1 break-words">{children}</span>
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
  const { device, wide } = useDeviceClass()
  const content = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!hash) return
    const target = document.getElementById(hash.slice(1))
    if (!target || !content.current?.contains(target)) return
    // The card changes position when moving between stacked and split layouts.
    target.scrollIntoView?.({ block: 'start' })
    target.dataset.settingTarget = ''
    return () => { delete target.dataset.settingTarget }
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
    <PageBody className="flex gap-5">
      <PageHeader title={current && !isIndex ? t(current.label) : t('Settings')}
        before={phoneSection ? (
          <Link to="/settings" aria-label={t('Back to Settings')}
            className="-ml-2 flex h-10 w-8 items-center justify-center rounded-control text-muted hover:text-text pointer-coarse:h-11 pointer-coarse:w-11">
            <ChevronLeft className="h-5 w-5" />
          </Link>
        ) : undefined} />
      <div className={cn('w-full shrink-0 lg:sticky lg:top-2 lg:block lg:max-h-[calc(100dvh-6.5rem)] lg:w-64 lg:self-start lg:overflow-y-auto lg:overscroll-contain lg:rounded-card lg:border lg:border-border lg:bg-card lg:px-2 lg:pb-3', !isIndex && 'hidden')}>
        <nav aria-label={t('Settings')} className="flex flex-col gap-4">
          <FilterField label={t('Filter sections')} value={filter} onChange={setFilter}
            className="lg:sticky lg:top-2 lg:z-10 lg:mt-2 lg:shadow-[0_-8px_0_0_var(--card),0_6px_0_0_var(--card)]"
            onSubmit={onlyMatch ? () => void navigate(`/settings/${onlyMatch.to}`) : undefined} />
          {matches.size === 0 && <p role="status" className="px-3 text-sm text-muted">{t('No matching sections')}</p>}
          {SECTION_GROUPS.map((group, index) => {
            const links = group.links.filter((s) => matches.has(s))
            if (!links.length) return null
            return (
              <section key={group.title} data-setting-tone={['sky', 'violet', 'teal', 'orange', 'rose'][index]} className="flex flex-col">
                <h2 className="mb-2 px-1 text-sm font-semibold text-muted lg:px-2 lg:text-xs lg:uppercase lg:tracking-wider">{t(group.title)}</h2>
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

/**
 * Home: a greeting and a grid of widgets (focus, music, today, daily note, tasks, the task board, …). The layout
 * is stored on the server, one for phones and one for wider screens; "Edit layout"
 * (or E) lets you move, resize, hide and add widgets. Every widget follows the
 * project switcher.
 *
 * From `md` up the page has no title in the top bar (the greeting is its heading) and
 * the layout button sits on the greeting's line. A phone has one compact header: the
 * greeting and the date are the title in the top bar ("Good morning · Sun, Nov 29"), the
 * project switcher hangs under it, and at the right the bell (the Inbox, with its count)
 * and your avatar (a menu: Edit layout, Profile, Settings), so the widgets start right
 * under the bar (spec 28 §3).
 */
import { confirmDialog } from '@/components/ui/dialogs'
import { PageBody } from '@/components/ui/PageBody'
import { PageChips, PageHeader } from '@/components/ui/PageHeader'
import { useNow } from '@/hooks/useNow'
import { Bell, Check, LayoutGrid, RotateCcw, Settings, UserRound } from 'lucide-react'
import { Link, useNavigate } from 'react-router'
import { ActionMenu } from '@/components/ui/ActionMenu'
import { PageActions } from '@/components/ui/PageHeader'
import { InboxBadge } from '@/features/notifications/InboxBadge'
import { Avatar } from '@/features/profile/Avatar'
import { Button } from '@/components/ui/Button'
import { useShortcut } from '@/hooks/useShortcut'
import { dateLocale, t } from '@/lib/i18n'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useFullWidth, useFullWidthAction } from '@/features/appearance/useFullWidth'
import { useOffPages } from '@/features/settings/navigation'
import { FreeGrid, type FreeGridActions } from './FreeGrid'
import { firstFree, moveTo, placesOf, toFullGrid, withPlaces } from './gridPlaces'
import { isPluginWidget, moveWidget, patchWidget, resetLayout, resizeWidget, STARTERS, starterLayout, spanLimits, widgetAvailable, type WidgetId, type WidgetLayout, widgetName } from './layout'
import { PluginHomeWidget } from '@/features/plugins/homeWidgets'
import { usePluginHomeWidgets } from '@/features/plugins/slotData'
import { useHomeLayout } from './useHomeLayout'
import { useNeedsYou } from './useNeedsYou'
import { type GridActions, WidgetGrid } from './WidgetGrid'
import { AskWidget } from './widgets/AskWidget'
import { BriefingWidget } from './widgets/BriefingWidget'
import { ContinueWidget } from './widgets/ContinueWidget'
import { DailyNoteWidget } from './widgets/DailyNoteWidget'
import { DocumentsWidget } from './widgets/DocumentsWidget'
import { FocusWidget } from './widgets/FocusWidget'
import { MusicWidget } from './widgets/MusicWidget'
import { NeedsYouWidget } from './widgets/NeedsYouWidget'
import { RunningWidget } from './widgets/RunningWidget'
import { TaskBoardWidget } from './widgets/TaskBoardWidget'
import { TasksWidget } from './widgets/TasksWidget'
import { TodayWidget } from './widgets/TodayWidget'
import { UpcomingWidget } from './widgets/UpcomingWidget'
import { WeekWidget } from './widgets/WeekWidget'
import { DailyBriefWidget } from '@/features/dailybrief/DailyBriefWidget'

/** A phone's Home header buttons: the bell (the Inbox and its count) and your avatar's menu. */
function PhoneHeaderButtons({ onEdit }: { onEdit: () => void }) {
  const navigate = useNavigate()
  return (
    <div className="flex items-center">
      <Link to="/notifications" aria-label={t('Inbox')} title={t('Inbox')}
        className="press relative flex h-11 w-11 items-center justify-center rounded-full text-muted hover:bg-surface-hover hover:text-text">
        <Bell className="h-5 w-5" />
        <span className="absolute right-0.5 top-0.5 scale-90 empty:hidden"><InboxBadge /></span>
      </Link>
      <ActionMenu label={t('Account')} icon={<Avatar size={30} />} className="h-11 w-11 rounded-full"
        actions={[
          { label: t('Edit layout'), icon: <LayoutGrid />, onSelect: onEdit },
          { label: t('Profile'), icon: <UserRound />, onSelect: () => void navigate('/profile') },
          { label: t('Settings'), icon: <Settings />, onSelect: () => void navigate('/settings') },
        ]} />
    </div>
  )
}

function greeting(hour: number): string {
  if (hour < 12) return t('Good morning')
  if (hour < 18) return t('Good afternoon')
  return t('Good evening')
}

export function HomePage() {
  // Plugins' widgets (enabled, approved plugins): in the tray like the built-in ones.
  const plugins = usePluginHomeWidgets()
  const { layout, update, ready, phone } = useHomeLayout(plugins.widgets)
  const nameOf = (id: WidgetId) => widgetName(id, plugins.widgets)
  // A plugin widget whose plugin is off (or still loading) keeps its place but isn't shown.
  const available = (w: WidgetLayout) => (isPluginWidget(w.id) ? plugins.uis.has(w.id) : widgetAvailable(w.id, offPages))
  const needs = useNeedsYou()
  const offPages = useOffPages()
  const [editing, setEditing] = useState(false)
  // "Edit home layout" from the search box opens /home?edit=1.
  const [params, setParams] = useSearchParams()
  const editParam = params.get('edit') === '1'
  if (editParam && !editing) setEditing(true)
  useEffect(() => {
    if (editParam) setParams({}, { replace: true })
  }, [editParam, setParams])
  useShortcut('home.edit', () => setEditing((x) => !x))
  useShortcut('home.stopEditing', () => setEditing(false), editing)
  const now = new Date(useNow())
  // Settings > Appearance > Full width (or this page's own button): the free grid.
  const fullWidth = useFullWidth('home')
  const fullWidthAction = useFullWidthAction('home')
  const off = (w: WidgetLayout) => !!w.hidden || !available(w)
  const todayShown = layout.some((w) => w.id === 'today' && !off(w))
  // "Needs you" hides itself while empty (unless pinned; a phone always hides it then).
  const showsNow = (item: WidgetLayout) => item.id !== 'needs' || (!phone && !!item.pinned) || (needs.ready && needs.rows.length > 0)
  const gridPlacesOf = (l: WidgetLayout[]) => placesOf(l, off, (w) => !showsNow(w))

  const actions: GridActions = {
    move: (id, to) => update((l) => moveWidget(l, id, to)),
    resize: (id, w, h) => update((l) => resizeWidget(l, id, w, h, plugins.widgets)),
    setHidden: (id, hidden) => update((l) => patchWidget(l, id, { hidden })),
  }

  // The free grid saves every widget's place on its first change, so the others stay
  // where they are shown (until then they follow the slots, gridPlaces.placesOf).
  const onGrid = (l: WidgetLayout[]) => l.filter((w) => !off(w)).map((w) => w.id)
  const gridActions: FreeGridActions = {
    place: (id, place, cols) => update((l) => withPlaces(l, moveTo(gridPlacesOf(l), onGrid(l), id, toFullGrid(place, cols)))),
    setHidden: (id, hidden) => update((l) => {
      const placed = withPlaces(l, gridPlacesOf(l))
      if (hidden) return patchWidget(placed, id, { hidden })
      // Back where it was (what is there now moves down), or the first free spot of its slot size.
      const places = gridPlacesOf(placed)
      const item = placed.find((w) => w.id === id)!
      const taken = [...places].filter(([other]) => other !== id).map(([, p]) => p)
      const place = item.grid ?? firstFree({ w: Math.min(item.w, 3) * 4, h: item.h * 2 }, taken)
      const shown = patchWidget(placed, id, { hidden: false })
      return withPlaces(shown, moveTo(places, onGrid(shown), id, place))
    }),
  }

  function render(item: WidgetLayout) {
    if (isPluginWidget(item.id)) {
      const ui = plugins.uis.get(item.id)
      return ui ? <PluginHomeWidget ui={ui} item={item} /> : null
    }
    switch (item.id) {
      case 'daily_brief': return <DailyBriefWidget item={item} />
      case 'focus': return <FocusWidget item={item} phone={phone} />
      case 'running': return <RunningWidget item={item} />
      case 'continue': return <ContinueWidget item={item} />
      case 'music': return <MusicWidget item={item} />
      case 'today': return <TodayWidget item={item} />
      case 'daily': return <DailyNoteWidget item={item} phone={phone} />
      case 'tasks': return <TasksWidget item={item} />
      case 'week': return <WeekWidget item={item} />
      case 'documents': return <DocumentsWidget item={item} />
      case 'ask': return <AskWidget />
      // Upcoming starts tomorrow while Today (which lists today) is shown; see upcoming.ts.
      case 'upcoming': return <UpcomingWidget item={item} afterToday={todayShown} />
      case 'needs': return <NeedsYouWidget item={item} phone={phone} onPin={(pinned) => update((l) => patchWidget(l, 'needs', { pinned }))} />
      case 'board': return <TaskBoardWidget item={item} onOptions={(options) => update((l) => patchWidget(l, 'board', { options }))} />
      case 'briefing':
        return <BriefingWidget item={item} onChoose={(id) => update((l) => patchWidget(l, 'briefing', { options: { ...item.options, automation_id: id } }))} />
    }
  }

  const tools = editing ? (
    <div className="flex items-center gap-1.5">
      <Button size="sm" variant="ghost" icon={<RotateCcw className="h-3.5 w-3.5" />} onClick={() => update(() => resetLayout(plugins.widgets, phone))}>{t('Reset layout')}</Button>
      <Button size="sm" variant="primary" icon={<Check className="h-4 w-4" />} onClick={() => setEditing(false)}>{t('Done')}</Button>
    </div>
  ) : phone ? (
    <PhoneHeaderButtons onEdit={() => setEditing(true)} />
  ) : (
    <div className="flex items-center gap-1">
      <Button size="sm" variant="secondary" icon={<LayoutGrid className="h-4 w-4" />} title={t('Edit layout (E)')} onClick={() => setEditing(true)}>
        {t('Edit layout')}
      </Button>
      {fullWidthAction && <PageActions actions={[fullWidthAction]} />}
    </div>
  )

  return (
    // The widgets are in the content column (two side by side from `md`, three from `lg`), or the free grid at full width.
    <PageBody full={fullWidth}>
      {phone ? (
        <PageHeader
          title={`${greeting(now.getHours())} · ${now.toLocaleDateString(dateLocale(), { weekday: 'short', month: 'short', day: 'numeric' })}`}
          chipsClassName="mb-2.5 flex items-center gap-2">
          {tools}
        </PageHeader>
      ) : (
        // Without a title in the top bar, the greeting is the page's main heading.
        <div className="mb-4 flex items-center gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h1 className="text-2xl font-bold leading-tight tracking-tight">
              {greeting(now.getHours())}<span className="text-accent">.</span>
            </h1>
            <span className="text-sm text-muted">
              {now.toLocaleDateString(dateLocale(), { weekday: 'long', month: 'long', day: 'numeric' })}
            </span>
          </div>
          <div className="shrink-0">{tools}</div>
        </div>
      )}
      {/* The project chip (a phone's <PageHeader> has it already). */}
      {!phone && <PageChips />}

      {editing && (
        <p className="mb-3 text-sm text-muted">
          {phone
            ? t('Drag a widget by its grip to move it. This is the phone layout: wider screens keep their own.')
            : fullWidth
              ? t('Drag a widget anywhere on the grid and its corner to resize it; widgets in the way move down. With the keyboard, focus a widget and use the arrow keys to move it by a cell, Shift and the arrows to resize it. Phones keep their own layout.')
              : t('Drag a widget to move it and its corner to resize it. With the keyboard, focus a widget and use the arrow keys to move it, Shift and the arrows to resize it. This is the layout for wider screens: phones keep their own.')}
        </p>
      )}

      {editing && ready && (
        <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label={t('Home layout')}>
          <span className="text-sm font-semibold">{t('Starter layouts')}</span>
          {STARTERS.map(({ name, widgets }) => (
            <Button size="sm" key={name} onClick={async () => {
              const apply = await confirmDialog({
                title: t('Use the {name} layout?', { name: t(name) }),
                message: t('This replaces the widget order and visibility for this screen size.'),
                confirmLabel: t('Apply'),
              })
              if (apply) update((current) => starterLayout(current, widgets))
            }}>{t(name)}</Button>
          ))}
        </div>
      )}

      {ready && fullWidth && (
        <FreeGrid layout={layout} places={gridPlacesOf(layout)} editing={editing} actions={gridActions} render={render}
          available={available} shown={showsNow} nameOf={nameOf} limits={(id) => spanLimits(id, plugins.widgets)} />
      )}
      {ready && !fullWidth && (
        <WidgetGrid layout={layout} editing={editing} phone={phone} actions={actions} render={render}
          available={available} nameOf={nameOf} shown={showsNow} />
      )}
    </PageBody>
  )
}

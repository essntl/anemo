import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { useNavigate } from 'react-router'
import { Maximize2, Pause, Play, Plus, SkipBack, SkipForward, StepForward } from 'lucide-react'
import { Equalizer } from '@/components/ui/Equalizer'
import { Ring } from '@/components/ui/Ring'
import { RollingText } from '@/components/ui/RollingText'
import { Slider } from '@/components/ui/Slider'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'
import { spring } from '@/lib/motion'
import { formatClock, PHASE_COLOR, PHASE_LABEL } from '@/features/focus/timer'
import { timerActions, useTimer } from '@/features/focus/timerStore'
import { Artwork } from '@/features/music/components/Artwork'
import { formatSeconds } from '@/features/music/format'
import { player, usePlayer } from '@/features/music/player/controller'
import { dismissIslandAlert, useIslandAlerts } from './alerts'
import { PluginFrame } from '@/features/plugins/host/PluginFrame'
import { type IslandActivity, usePluginIslandActivities } from '@/features/plugins/islandActivities'
import { framePlugin } from '@/features/plugins/slotData'
import { AlertBadge, IslandButton, PluginGlyph } from './IslandParts'
import { useIslandVisible } from './islandStore'
import { type AnchorBox, anchorBox, useIslandAnchor } from './islandAnchor'
import { useIslandPlace } from './useIslandSide'
import { PlanCompact } from '@/features/dayplan/island'
import { planSummary, useDayPlanNow } from '@/features/dayplan/useDayPlanNow'

/** How the content of each state appears: a quick blur and scale, or a fade with reduced motion. */
const content = {
  initial: { opacity: 0, scale: 0.92, filter: 'blur(6px)' },
  animate: { opacity: 1, scale: 1, filter: 'blur(0px)', transition: { ...spring.snappy, delay: 0.05 } },
  exit: { opacity: 0, scale: 0.92, filter: 'blur(6px)', transition: { duration: 0.12 } },
}

type Mode = 'hidden' | 'compact' | 'expanded' | 'alert'

/** How many pixels the room must grow before the Island tries again to show more. */
const ROOM_SLACK = 6
/** The compact pill's height from `md` up (h-10), to centre it on an anchor row. */
const PILL_H = 40

/**
 * The anchor row's box in the column (islandAnchor.ts), kept up to date as the row, its
 * buttons or the column change size; null on pages without one.
 */
function useAnchorBox(wrap: RefObject<HTMLDivElement | null>): AnchorBox | null {
  const row = useIslandAnchor()
  const [box, setBox] = useState<AnchorBox | null>(null)
  useLayoutEffect(() => {
    const column = wrap.current?.parentElement
    if (!row || !column) return
    const measure = () =>
      setBox((old) => {
        const next = anchorBox(row, column)
        return old && Object.keys(next).every((k) => old[k as keyof AnchorBox] === next[k as keyof AnchorBox]) ? old : next
      })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(row)
    observer.observe(column)
    const end = row.querySelector('[data-island-end]')
    if (end) observer.observe(end)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [row, wrap])
  // A box measured for a row that has gone is not used.
  return row ? box : null
}

/**
 * The Dynamic Island: a dark pill at the top centre of the page area. On a phone it sits
 * at the right end of the top bar when the page has no buttons there, and where it has
 * some, it stays in the middle and gives up what does not fit (see useIslandPlace). It is
 *  - hidden while no timer runs and nothing has played,
 *  - compact: the timer (ring, phase, clock) and/or music (cover, bars),
 *  - expanded (click it, or Enter): controls for both; Esc or a click outside closes it,
 *  - an alert for a moment: a finished phase, tracks added, an agent that finished or
 *    needs approval (a click on an approval opens that chat), or a plugin's alert;
 *  - a plugin's activity (spec 27 §2) when neither the timer nor music is there: its short
 *    state, drawn here in the Island's style (never the plugin's HTML). Opened, the Island
 *    lists every plugin activity below the controls and shows the chosen one's own view.
 *
 * Rendered once in AppLayout, inside the page column, so it is centred on the content
 * and not the window. While it shows, its width is published as --island-w on the
 * column, so page headers can keep their titles clear of it.
 */
export function Island() {
  const navigate = useNavigate()
  const timer = useTimer()
  const p = usePlayer()
  const alert = useIslandAlerts((s) => s.current)
  const [expanded, setExpanded] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const pill = useRef<HTMLDivElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const bar = useIslandPlace()
  // A chat's header row (inside its card) instead of the top bar: the Island sits on it,
  // centred, and gives up what does not fit before the row's buttons.
  const anchor = useAnchorBox(wrap)
  const place = anchor ? 'between' : bar.place
  const room = anchor ? anchor.room : bar.room
  const side = place === 'end' ? 'end' : 'center'

  // Activity already there when the app opens is just there; only new activity animates in.
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    const id = setTimeout(() => setSettled(true), 800)
    return () => clearTimeout(id)
  }, [])

  const showTimer = timer.active
  const showMusic = p.active
  const plugins = usePluginIslandActivities()
  // The timer and the music come first; then today's plan (the task going on or the next,
  // docs/specs/31-day-plan.md §3); a plugin's state shows when none of them is there.
  const planNow = useDayPlanNow()
  const showPlan = !showTimer && !showMusic ? planNow : null
  const showPlugin = !showTimer && !showMusic && !showPlan ? plugins[0] ?? null : null
  const hasActivity = showTimer || showMusic || !!showPlan || plugins.length > 0
  const mode: Mode = alert ? 'alert' : expanded && hasActivity ? 'expanded' : hasActivity ? 'compact' : 'hidden'
  const phaseColor = PHASE_COLOR[timer.phase]

  // Between a title and buttons on a phone the room is measured, and the Island gives up
  // what does not fit, a step at a time: first the track's title and the timer's numbers,
  // then (with timer and music together) the cover. The timer's circle and the music's
  // bars always stay, and whatever fits is shown: alone, the timer keeps its numbers
  // wherever there is room for them.
  const both = showTimer && showMusic
  const fitKey = `${place}|${showTimer}|${showMusic}|${p.track?.id ?? ''}`
  const [fit, setFit] = useState({ key: '', dropped: 0, room: 0 })
  // What was given up stays given up until there is clearly more room than when it went
  // (the measured room moves by a pixel with how the title is cut), or something else shows.
  const dropped = place === 'between' && fit.key === fitKey && room <= fit.room + ROOM_SLACK ? fit.dropped : 0
  useLayoutEffect(() => {
    const el = pill.current
    if (place !== 'between' || mode !== 'compact' || !el) return
    const most = both ? 2 : 1
    // Watched anew after every step and every change of the room: the first report says
    // how wide the pill is now.
    const observer = new ResizeObserver(() => {
      if (dropped < most && el.offsetWidth > room) setFit({ key: fitKey, dropped: dropped + 1, room })
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [place, mode, room, fitKey, dropped, both])

  // Nothing left to control: the next activity starts compact again.
  if (!hasActivity && expanded) setExpanded(false)
  useEffect(() => useIslandVisible.setState({ visible: mode !== 'hidden' }), [mode])
  // Opening the controls moves focus into them (Esc brings it back).
  useEffect(() => {
    if (mode !== 'expanded') return
    const id = requestAnimationFrame(() => pill.current?.querySelector<HTMLButtonElement>('button')?.focus())
    return () => cancelAnimationFrame(id)
  }, [mode])

  // Close the expanded Island on Esc or a click elsewhere.
  useEffect(() => {
    if (mode !== 'expanded') return
    const onDown = (e: PointerEvent) => {
      if (!pill.current?.contains(e.target as Node)) setExpanded(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setExpanded(false)
      requestAnimationFrame(() => toggleRef.current?.focus())
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [mode])

  // Publish the compact width on the page column (kept while expanded or alerting, so
  // headers don't jump), and 0 when hidden.
  useLayoutEffect(() => {
    const column = wrap.current?.parentElement
    if (!column) return
    column.dataset.island = mode === 'hidden' ? 'off' : 'on'
    column.dataset.islandSide = side
    if (mode === 'hidden') {
      column.style.setProperty('--island-w', '0px')
      return
    }
    if (mode !== 'compact' || !pill.current) return
    const el = pill.current
    // offsetWidth, not the drawn box: while the pill animates to a new size its drawn
    // width is still on the way there, and nothing reports when it has arrived.
    const publish = () => column.style.setProperty('--island-w', `${el.offsetWidth}px`)
    publish()
    const observer = new ResizeObserver(publish)
    observer.observe(el)
    return () => observer.disconnect()
  }, [mode, side])

  const open = (path: string) => {
    setExpanded(false)
    void navigate(path)
  }
  const cycle = Math.max(1, timer.prefs.roundsBeforeLongBreak)
  const roundOf = timer.phase === 'focus' ? timer.cycleIndex + 1 : timer.cycleIndex || cycle
  const summary = [
    showTimer
      ? timer.status === 'paused'
        ? t('{phase} paused at {time}', { phase: t(PHASE_LABEL[timer.phase]), time: formatClock(timer.remaining) })
        : `${t(PHASE_LABEL[timer.phase])}  ${formatClock(timer.remaining)}`
      : '',
    showMusic && p.track ? (p.playing ? t('Playing: {title}', { title: p.track.title }) : t('Paused: {title}', { title: p.track.title })) : '',
    showPlan ? planSummary(showPlan) : '',
    showPlugin ? `${showPlugin.ui.title ?? showPlugin.ui.plugin_name}: ${showPlugin.state.text}` : '',
  ].filter(Boolean).join(', ')

  return (
    // Compact and in the middle, the Island keeps clear of a phone's top-bar buttons
    // (px-12); opened or alerting it may use the whole width, as its content is sized to
    // the screen. At the right end it grows from there (the pill's layout animation
    // carries it from one place to the other).
    <div ref={wrap} className={cn('pointer-events-none absolute z-30 flex px-3', !anchor && 'inset-x-0 top-1.5 md:top-2',
      side === 'end' ? 'justify-end' : 'justify-center', mode === 'compact' && side === 'center' && !anchor && 'max-md:px-12')}
      data-anchored={anchor ? 'true' : undefined}
      style={anchor ? { top: anchor.top + Math.max(0, (anchor.height - PILL_H) / 2), left: anchor.left, right: anchor.right } : undefined}>
      {/* Alerts are read out; the timer's phase changes are announced by the timer itself. */}
      <div className="sr-only" role="status" aria-live="polite">{alert ? `${alert.title}. ${alert.body ?? ''}` : ''}</div>
      <AnimatePresence>
        {mode !== 'hidden' && (
          <m.div ref={pill} layout data-testid="island" data-mode={mode}
            // Opened, it counts as something to close (back on a phone closes it: app/overlays.ts).
            data-overlay={mode === 'expanded' ? 'open' : undefined}
            initial={settled ? { opacity: 0, scale: 0.6, y: -10 } : false}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.6, y: -10 }}
            transition={spring.island}
            // Between a title and buttons, closed, it is never wider than the room: what it
            // shows is cut short (the plan's text ends in "…") rather than the title squeezed.
            style={{ borderRadius: mode === 'expanded' ? 28 : 22, maxWidth: place === 'between' && mode === 'compact' && Number.isFinite(room) ? Math.max(room, PILL_H) : undefined }}
            className="pointer-events-auto max-w-full select-none overflow-hidden bg-island text-island-fg shadow-float ring-1 ring-island-ring">
            <AnimatePresence mode="popLayout" initial={false}>
              {mode === 'alert' && alert && (
                <m.button key={`alert-${alert.id}`} {...content} type="button"
                  aria-label={alert.link ? t('{title}. Open', { title: alert.title }) : t('{title}. Dismiss', { title: alert.title })}
                  onClick={() => {
                    dismissIslandAlert()
                    if (alert.link) void navigate(alert.link)
                  }}
                  className="flex min-w-[240px] max-w-[min(420px,calc(100vw-1.5rem))] items-center gap-3 py-2 pl-2 pr-5 text-left md:py-2.5">
                  <AlertBadge icon={alert.icon} image={alert.image} tone={alert.tone} plugin={alert.plugin} />
                  <span className="min-w-0">
                    <span className="block truncate text-base font-semibold leading-tight">{alert.title}</span>
                    {alert.body && <span className="block truncate text-xs leading-tight text-island-muted">{alert.body}</span>}
                  </span>
                </m.button>
              )}

              {mode === 'compact' && (
                <m.button key="compact" ref={toggleRef} {...content} type="button" aria-expanded={false}
                  aria-label={showPlan && !plugins.length ? t('{summary}. Open Home', { summary }) : t('{summary}. Show controls', { summary })}
                  // The plan alone has no controls: it opens Home, where its widget is.
                  onClick={() => (showPlan && !plugins.length ? open('/home') : setExpanded(true))}
                  className={cn('flex h-9 max-w-full min-w-0 items-center md:h-10', dropped ? 'gap-2 px-2.5' : 'gap-2.5 px-3')}>
                  {showTimer && (
                    <span className="flex items-center gap-2">
                      <Ring progress={timer.progress} size={20} stroke={3} color={phaseColor} track="var(--island-track)" />
                      <span className="hidden text-xs font-semibold text-island-muted sm:inline">
                        {timer.phase === 'focus' ? t('Focus') : t('Break')}
                      </span>
                      {/* Without the room for them, the circle alone tells how far the timer is. */}
                      {dropped < 1 && (
                        <RollingText value={formatClock(timer.remaining)}
                          className={cn('text-base font-semibold', timer.status === 'paused' && 'text-island-muted')} />
                      )}
                    </span>
                  )}
                  {both && dropped < 1 && <span className="h-4 w-px bg-island-track" />}
                  {showMusic && (
                    <span className="flex min-w-0 items-center gap-2">
                      {!(both && dropped >= 2) && <Artwork track={p.track} className="h-6 w-6 rounded-md md:h-7 md:w-7" />}
                      {!showTimer && dropped < 1 && <span className="max-w-[110px] truncate text-sm font-medium sm:max-w-[160px]">{p.track!.title}</span>}
                      <Equalizer playing={p.status === 'playing'} className="text-accent" />
                    </span>
                  )}
                  {showPlan && <PlanCompact now={showPlan} />}
                  {showPlugin && <PluginCompact activity={showPlugin} />}
                </m.button>
              )}

              {mode === 'expanded' && (
                <m.div key="expanded" {...content} role="group" aria-label={showTimer || showMusic ? t('Focus and music controls') : t('Plugin activity')}
                  className="flex w-[min(380px,calc(100vw-1.5rem))] flex-col gap-3 p-3.5">
                  {showTimer && (
                    <div className="flex items-center gap-3">
                      <Ring progress={timer.progress} size={46} stroke={4} color={phaseColor} track="var(--island-track)" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold uppercase tracking-wider text-island-muted">
                          {t(PHASE_LABEL[timer.phase])} · {roundOf}/{cycle}
                        </div>
                        <RollingText value={formatClock(timer.remaining)} className="text-2xl font-semibold leading-none" />
                      </div>
                      <div className="flex items-center gap-1.5">
                        <IslandButton label={t('Add a minute')} onClick={timerActions.addMinute}><Plus /></IslandButton>
                        <IslandButton label={t('Skip to the next phase')} onClick={timerActions.skip}><StepForward /></IslandButton>
                        <IslandButton big label={timer.running ? t('Pause timer') : t('Start timer')} onClick={timerActions.toggle}>
                          {timer.running ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
                        </IslandButton>
                      </div>
                    </div>
                  )}
                  {showTimer && showMusic && <div className="h-px bg-island-control" />}
                  {showMusic && p.track && (
                    <div className="flex flex-col gap-2">
                      <div className="flex items-center gap-3">
                        <Artwork track={p.track} className="h-11 w-11 rounded-xl" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-base font-semibold">{p.track.title}</div>
                          <div className="truncate text-xs text-island-muted">{p.track.artist || '—'}</div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <IslandButton label={t('Previous track')} onClick={player.prev}><SkipBack fill="currentColor" /></IslandButton>
                          <IslandButton big label={p.playing ? t('Pause music') : t('Play music')} onClick={player.toggle}>
                            {p.playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
                          </IslandButton>
                          <IslandButton label={t('Next track')} onClick={player.next}><SkipForward fill="currentColor" /></IslandButton>
                        </div>
                      </div>
                      {!p.track.live && p.duration > 0 && (
                        <div className="flex items-center gap-2 text-xs font-medium text-island-muted tabular-nums">
                          <span>{formatSeconds(p.position)}</span>
                          <Slider tone="island" label={t('Seek')} className="flex-1" commit="release" value={p.position} max={p.duration} step={1}
                            onChange={player.seek} valueText={(v) => t('{position} of {duration}', { position: formatSeconds(v), duration: formatSeconds(p.duration) })} />
                          <span>{formatSeconds(p.duration)}</span>
                        </div>
                      )}
                    </div>
                  )}
                  {plugins.length > 0 && (showTimer || showMusic) && <div className="h-px bg-island-control" />}
                  {plugins.length > 0 && <PluginActivities activities={plugins} />}
                  {(showTimer || showMusic) && <div className="flex gap-2 text-xs font-semibold">
                    {showTimer && (
                      <button type="button" onClick={() => open('/focus')}
                        className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-full bg-island-control hover:bg-island-control-hover pointer-coarse:h-10">
                        <Maximize2 className="h-3.5 w-3.5" /> {t('Open Focus')}
                      </button>
                    )}
                    {showMusic && (
                      <button type="button" onClick={() => open('/music')}
                        className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-full bg-island-control hover:bg-island-control-hover pointer-coarse:h-10">
                        <Maximize2 className="h-3.5 w-3.5" /> {t('Open Music')}
                      </button>
                    )}
                  </div>}
                </m.div>
              )}
            </AnimatePresence>
          </m.div>
        )}
      </AnimatePresence>
    </div>
  )
}

const TONE_TEXT: Record<IslandActivity['state']['tone'], string> = {
  accent: 'text-accent',
  success: 'text-success',
  info: 'text-info',
  warning: 'text-warning',
  error: 'text-error',
}

/** A plugin's state in the closed Island: its icon, its text, a progress ring and a badge. */
function PluginCompact({ activity }: { activity: IslandActivity }) {
  const { state, ui } = activity
  return (
    <span data-island-plugin={activity.plugin} className="flex min-w-0 items-center gap-2">
      <PluginGlyph icon={state.icon ?? ui.icon} iconUrl={ui.icon_url} className={cn('h-4 w-4 shrink-0', TONE_TEXT[state.tone])} />
      <span className="max-w-[180px] truncate text-sm font-medium sm:max-w-[260px]">{state.text}</span>
      {state.progress !== null && <Ring progress={state.progress} size={16} stroke={3} color="var(--accent)" track="var(--island-track)" />}
      {state.badge && <span className="rounded-full bg-island-control px-1.5 text-xs font-semibold tabular-nums">{state.badge}</span>}
    </span>
  )
}

/** The opened Island's plugin part: every activity, and the chosen one's own view (if it has one). */
function PluginActivities({ activities }: { activities: IslandActivity[] }) {
  const [chosen, setChosen] = useState<string | null>(null)
  const current = activities.find((a) => a.plugin === chosen) ?? activities[0]
  const state = current.state
  return (
    <div className="flex flex-col gap-2">
      {activities.map((a) => (
        <button key={a.plugin} type="button" aria-pressed={a === current} onClick={() => setChosen(a.plugin)}
          className={cn('flex items-center gap-2.5 rounded-xl px-2 py-1.5 text-left', a === current ? 'bg-island-control' : 'hover:bg-island-control')}>
          <PluginGlyph icon={a.state.icon ?? a.ui.icon} iconUrl={a.ui.icon_url} className={cn('h-4 w-4 shrink-0', TONE_TEXT[a.state.tone])} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-semibold uppercase tracking-wider text-island-muted">{a.ui.title ?? a.ui.plugin_name}</span>
            <span className="block truncate text-base font-medium">{a.state.text}</span>
          </span>
          {a.state.badge && <span className="rounded-full bg-island-control-hover px-1.5 text-xs font-semibold tabular-nums">{a.state.badge}</span>}
        </button>
      ))}
      {current.ui.entry && (
        <div className="overflow-hidden rounded-xl bg-surface">
          <PluginFrame key={current.plugin} plugin={framePlugin(current.ui)} ui={current.ui.id} slot="island" permissions={current.ui.permissions}
            context={{ island: { state: { icon: state.icon, text: state.text, badge: state.badge, progress: state.progress, tone: state.tone } } }}
            active height={current.ui.height ?? 120} title={current.ui.title ?? current.ui.plugin_name} />
        </div>
      )}
    </div>
  )
}

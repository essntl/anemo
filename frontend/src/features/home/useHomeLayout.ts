import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { DESKTOP, useMediaQuery } from '@/hooks/useMediaQuery'
import { type AllSettings, settingsKey, useSettings } from '@/features/settings/api'
import { layoutFor, type PluginWidget, type WidgetLayout } from './layout'

const NO_PLUGINS: readonly PluginWidget[] = []

/** A layout as the server keeps it (Settings section `home`). */
export const toSaved = (layout: WidgetLayout[]) =>
  layout.map((w) => ({ id: w.id, w: w.w, h: w.h, hidden: !!w.hidden, pinned: !!w.pinned, options: w.options ?? {}, grid: w.grid ?? null }))

/**
 * The Home layout from the server for this screen (phone or wider), and a way to
 * change it. Changes show at once; they are saved half a second after the last one,
 * so dragging a widget across the grid sends one request, not one per swap.
 */
export function useHomeLayout(plugins: readonly PluginWidget[] = NO_PLUGINS, editing = false) {
  const qc = useQueryClient()
  const settings = useSettings()
  const phone = !useMediaQuery(DESKTOP)
  const key = phone ? 'mobile_layout' : 'layout'
  // Remember the raw value, including an empty array (a phone still following
  // the desktop widgets). Never roll back the other screen's layout.
  type Step = { before: AllSettings['home'][typeof key]; gesture?: symbol }
  const [history, setHistory] = useState<Step[]>([])
  const scope = editing ? key : null
  const [historyScope, setHistoryScope] = useState(scope)
  if (scope !== historyScope) {
    setHistoryScope(scope)
    // Adding from an empty Home can start the editor and record its first step together.
    if (historyScope !== null) setHistory([])
  }
  const home = settings.data?.home
  const layout = useMemo(() => layoutFor(home, phone, plugins), [home, phone, plugins])
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // The section is saved whole, so both layouts go along (as they are by then).
  const flush = useCallback(() => {
    timer.current = null
    const current = qc.getQueryData<AllSettings>(settingsKey)?.home
    if (!current) return
    const body = { layout: current.layout ?? [], mobile_layout: current.mobile_layout ?? [] }
    void api
      .PUT('/api/settings/home', { body })
      .then(unwrap)
      .catch(() => void qc.invalidateQueries({ queryKey: settingsKey }))
  }, [qc])
  const save = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(flush, 500)
  }, [flush])
  // Leaving Home within the half second: save now rather than never.
  useEffect(() => () => {
    if (timer.current) {
      clearTimeout(timer.current)
      flush()
    }
  }, [flush])

  const update = useCallback(
    (change: (layout: WidgetLayout[]) => WidgetLayout[], gesture?: symbol | false) => {
      const old = qc.getQueryData<AllSettings>(settingsKey)
      if (!old) return
      const current = layoutFor(old.home, phone, plugins)
      const next = change(current)
      if (next === current) return
      // Intermediate positions in one drag/resize share a single undo step.
      // A pin change outside the editor explicitly opts out.
      if (gesture !== false) setHistory((previous) =>
        gesture && previous.at(-1)?.gesture === gesture ? previous : [...previous.slice(-29), { before: old.home[key], gesture }])
      qc.setQueryData<AllSettings>(settingsKey, {
        ...old,
        home: { ...old.home, [key]: toSaved(next) },
      })
      save()
    },
    [qc, save, phone, plugins, key],
  )
  const undo = () => {
    const old = qc.getQueryData<AllSettings>(settingsKey)
    if (!old || !history.length) return
    qc.setQueryData<AllSettings>(settingsKey, {
      ...old, home: { ...old.home, [key]: history[history.length - 1].before },
    })
    setHistory((previous) => previous.slice(0, -1))
    save()
  }
  return { layout, update, undo, canUndo: history.length > 0, ready: settings.isSuccess, phone }
}

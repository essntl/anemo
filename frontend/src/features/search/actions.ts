/**
 * Things the search box (Ctrl+K) can do, besides finding and opening: the focus timer,
 * the music player, a new document or sketch. Offered once something matching is typed ("focus", "pause",
 * "next", "music"…).
 */
import { CalendarPlus, CirclePlay, Eye, EyeOff, FilePlus, Keyboard, LayoutGrid, Link2, ListPlus, type LucideIcon, Pause, PenLine, SkipForward, Timer } from 'lucide-react'
import { promptDialog } from '@/components/ui/dialogs'
import { toast } from '@/components/ui/toast'
import { msg, t } from '@/lib/i18n'
import { openCapture } from '@/features/capture/captureStore'
import { timerActions, useTimerStore } from '@/features/focus/timerStore'
import { player } from '@/features/music/player/controller'
import { usePluginOverlays } from '@/features/plugins/overlayStore'
import { askPlaylistChoice } from '@/features/music/playlistChoice'
import type { PageId } from '@/features/settings/navigation'
import { hasKeyboard, useShortcutSheet } from '@/features/shortcuts/sheetStore'

export interface PaletteAction {
  label: string
  icon: LucideIcon
  keywords: string
  /** Runs after the box has closed; gets a way to open a page. */
  run: (navigate: (to: string) => void) => void
  /** The page it belongs to: not offered while that page is turned off (Settings > Pages). */
  of?: PageId
  /** Offered only when this says so (default: always). */
  available?: () => boolean
}

/**
 * Runs `fn` once the search box has finished closing. Needed for actions that open a
 * dialog: while the box is still fading out it would take the dialog's Esc for itself.
 */
function afterPaletteCloses(fn: () => void, deadline = performance.now() + 1000) {
  if (!document.querySelector('[data-command-palette]') || performance.now() > deadline) fn()
  else requestAnimationFrame(() => afterPaletteCloses(fn, deadline))
}

/** Open the capture sheet with `text` once the search box has closed (spec 34). */
export const openCaptureAfterClose = (text: string) => afterPaletteCloses(() => openCapture(text))

export const ACTIONS: PaletteAction[] = [
  // The capture sheet (spec 34): a task, an event or a line on today's note, read as typed.
  { label: msg('New task…'), icon: ListPlus, keywords: msg('new add task todo capture remember'), of: 'tasks', run: () => afterPaletteCloses(() => openCapture('', 'task')) },
  { label: msg('New event…'), icon: CalendarPlus, keywords: msg('new add event meeting appointment calendar capture'), of: 'calendar', run: () => afterPaletteCloses(() => openCapture('', 'event')) },
  { label: msg('Start focus'), icon: Timer, keywords: msg('focus timer pomodoro start session'), of: 'focus', run: () => timerActions.focusOn(useTimerStore.getState().timer.taskId) },
  { label: msg('Pause or resume the timer'), icon: Pause, keywords: msg('focus timer pause resume stop'), of: 'focus', run: () => timerActions.toggle() },
  { label: msg('Play or pause music'), icon: CirclePlay, keywords: msg('music play pause song track'), of: 'music', run: () => player.toggle() },
  { label: msg('Next track'), icon: SkipForward, keywords: msg('music next skip song track'), of: 'music', run: () => player.next() },
  {
    label: msg('Paste a music link…'),
    icon: Link2,
    keywords: msg('music add queue youtube soundcloud radio link url paste'),
    of: 'music',
    run: async () => {
      const link = await promptDialog({ title: t('Add music'), label: t('A YouTube, SoundCloud or audio link'), placeholder: 'https://', confirmLabel: t('Add') })
      if (!link?.trim()) return
      const choice = await askPlaylistChoice(link.trim())
      if (!choice) return
      player.add(link.trim(), { choice }).catch((err: Error) => toast({ message: err.message }))
    },
  },
  // Documents asks for the title (and puts it in the project chosen, as its own "New" does).
  { label: msg('New document'), icon: FilePlus, keywords: msg('new create document note write markdown'), of: 'documents', run: (navigate) => navigate('/documents?new=document') },
  { label: msg('New sketch'), icon: PenLine, keywords: msg('new create sketch drawing draw whiteboard handwriting'), of: 'documents', run: (navigate) => navigate('/documents?new=sketch') },
  { label: msg('Edit home layout'), icon: LayoutGrid, keywords: msg('home widgets layout dashboard edit arrange'), run: (navigate) => navigate('/home?edit=1') },
  {
    label: msg('Keyboard shortcuts'),
    icon: Keyboard,
    keywords: msg('keyboard shortcuts keys hotkeys help cheat sheet'),
    run: () => afterPaletteCloses(() => useShortcutSheet.getState().setOpen(true)),
    available: hasKeyboard,
  },
  // Plugins' overlays (a layer over the window): hidden and shown again on this device.
  {
    label: msg('Hide plugin overlays'),
    icon: EyeOff,
    keywords: msg('plugin overlay overlays hide layer'),
    run: () => usePluginOverlays.getState().setHidden(true),
    available: () => !usePluginOverlays.getState().hidden && usePluginOverlays.getState().count > 0,
  },
  {
    label: msg('Show plugin overlays'),
    icon: Eye,
    keywords: msg('plugin overlay overlays show layer'),
    run: () => usePluginOverlays.getState().setHidden(false),
    available: () => usePluginOverlays.getState().hidden,
  },
]

/** Actions whose name or keywords, in English or the current language, contain every word typed (none until something is typed). */
export function matchingActions(query: string, off: readonly PageId[] = []): PaletteAction[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  return ACTIONS.filter((a) => (a.available?.() ?? true) && !(a.of && off.includes(a.of)) && words.every((w) => `${a.label} ${a.keywords} ${t(a.label)} ${t(a.keywords)}`.toLowerCase().includes(w)))
}

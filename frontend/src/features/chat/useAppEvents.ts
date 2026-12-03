import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { api } from '@/api/client'
import { toast } from '@/components/ui/toast'
import { approvalsKey } from '@/features/agents/api'
import { automationsKey } from '@/features/automations/api'
import { codeKey, codeUsageKey } from '@/features/code/api'
import { dayPlanKey } from '@/features/dayplan/api'
import { attentionKey } from '@/features/attention/api'
import { devicesKey } from '@/features/devices/api'
import { handoffKey } from '@/features/handoff/api'
import { type CodeJobNotice, noticeCodeJob } from '@/features/code/codeJobNotices'
import { mcpKey } from '@/features/mcp/api'
import { antigravityStatusKey, claudeCodeStatusKey } from '@/features/providers/api'
import { notificationsKey } from '@/features/notifications/api'
import { type NotificationEvent, notificationToast } from '@/features/notifications/banner'
import { isQuiet } from '@/features/island/alerts'
import { type PluginIslandStateIn, setPluginIslandState } from '@/features/island/pluginActivityStore'
import { pluginIslandAlert } from '@/features/plugins/islandActivities'
import { deliverServerEvent } from '@/features/plugins/host/frames'
import { showDesktopNotification } from '@/features/notifications/desktop'
import { t } from '@/lib/i18n'
import { alertApproval, alertRunStatus, type RunStatusEvent } from './agentAlerts'
import { type FocusControl, type MusicControl, onFocusControl, onMusicControl } from './agentControl'
import { receive as receiveTimer, type TimerOut } from '@/features/focus/timerSync'
import { tabId, watchUse } from './tab'
import { conversationKey, conversationsKey, messagesKey } from './api'
import { TERMINAL } from './runStream'

/**
 * One app-wide event stream per tab. Keeps lists fresh when something changes
 * elsewhere (a run finishes in another tab, a title is generated, ...).
 */
export function useAppEvents() {
  const qc = useQueryClient()
  const navigate = useNavigate()
  useEffect(() => {
    const source = new EventSource(`/api/events?tab=${tabId()}`)
    // The stream dropped and came back (a server restart, the laptop waking): what changed
    // meanwhile was never heard, so refetch what is on screen (audit B3).
    let opened = false
    source.addEventListener('open', () => {
      if (opened) void qc.invalidateQueries({ refetchType: 'active' })
      opened = true
    })
    const stopWatching = watchUse()
    // An agent asked this tab to start the timer or queue music.
    source.addEventListener('focus.control', ((e: MessageEvent<string>) => void onFocusControl(JSON.parse(e.data) as FocusControl)) as EventListener)
    source.addEventListener('music.control', ((e: MessageEvent<string>) => void onMusicControl(JSON.parse(e.data) as MusicControl)) as EventListener)
    const refreshConversation = (e: MessageEvent<string>) => {
      const data = JSON.parse(e.data) as { conversation_id?: string | null; status?: string }
      void qc.invalidateQueries({ queryKey: conversationsKey })
      void qc.invalidateQueries({ queryKey: ['runs'] })
      void qc.invalidateQueries({ queryKey: ['runs-summary'] })
      if (!data.conversation_id) return
      void qc.invalidateQueries({ queryKey: conversationKey(data.conversation_id) })
      if (data.status && TERMINAL.includes(data.status)) {
        // A run finished: its final message is now in the database.
        void qc.invalidateQueries({ queryKey: messagesKey(data.conversation_id) })
      }
    }
    source.addEventListener('run.status', ((e: MessageEvent<string>) => {
      refreshConversation(e)
      alertRunStatus(qc, JSON.parse(e.data) as RunStatusEvent)
      // A task handed to Anemo shows its run's state (features/handoff).
      void qc.invalidateQueries({ queryKey: handoffKey })
    }) as EventListener)
    source.addEventListener('conversation.updated', refreshConversation as EventListener)
    source.addEventListener('approval.requested', ((e: MessageEvent<string>) => {
      void qc.invalidateQueries({ queryKey: approvalsKey })
      void qc.invalidateQueries({ queryKey: handoffKey }) // "waiting for you" on a handed task
      refreshConversation(e)
      alertApproval(qc, JSON.parse(e.data) as { conversation_id?: string | null })
    }) as EventListener)
    // Chats were deleted elsewhere (temporary chats whose time ran out). Leave one that
    // is open here, and say why.
    source.addEventListener('conversations.changed', ((e: MessageEvent<string>) => {
      const deleted = (JSON.parse(e.data) as { deleted?: string[] }).deleted ?? []
      void qc.invalidateQueries({ queryKey: conversationsKey })
      for (const id of deleted) {
        qc.removeQueries({ queryKey: conversationKey(id) })
        qc.removeQueries({ queryKey: messagesKey(id) })
        if (window.location.pathname === `/c/${id}`) {
          void navigate('/')
          toast({ message: t('The temporary chat was deleted.') })
        }
      }
    }) as EventListener)
    // A plugin's Island activity changed or it flashed an alert (spec 27 §2).
    source.addEventListener('plugin.island', ((e: MessageEvent<string>) => {
      const data = JSON.parse(e.data) as { plugin?: string; state?: PluginIslandStateIn | null }
      if (typeof data.plugin === 'string') setPluginIslandState(data.plugin, data.state ?? null)
    }) as EventListener)
    source.addEventListener('plugin.island.alert', ((e: MessageEvent<string>) => pluginIslandAlert(qc, JSON.parse(e.data) as Record<string, unknown>)) as EventListener)
    // A plugin's script or frame broadcast to its frames, or its script wrote its storage.
    source.addEventListener('plugin.event', ((e: MessageEvent<string>) => {
      const d = JSON.parse(e.data) as { plugin?: unknown; event?: unknown; data?: unknown }
      if (typeof d.plugin === 'string' && typeof d.event === 'string') deliverServerEvent(d.plugin, 'plugin.event', { event: d.event, data: d.data ?? null })
    }) as EventListener)
    source.addEventListener('plugin.storage', ((e: MessageEvent<string>) => {
      const d = JSON.parse(e.data) as { plugin?: unknown; key?: unknown }
      if (typeof d.plugin === 'string' && typeof d.key === 'string') deliverServerEvent(d.plugin, 'storage.changed', { key: d.key })
    }) as EventListener)
    // Memories changed (a tool saved one, or background extraction found some).
    source.addEventListener('memory.changed', () => void qc.invalidateQueries({ queryKey: ['memories'] }))
    // A document was saved (here, in another tab, or by an agent).
    source.addEventListener('document.changed', ((e: MessageEvent<string>) => {
      const data = JSON.parse(e.data) as { document_id?: string }
      void qc.invalidateQueries({ queryKey: ['documents'] })
      if (data.document_id) void qc.invalidateQueries({ queryKey: ['document', data.document_id] })
    }) as EventListener)
    // Tasks and calendar changed (another tab, or an agent).
    source.addEventListener('tasks.changed', () => {
      void qc.invalidateQueries({ queryKey: ['tasks'] })
      void qc.invalidateQueries({ queryKey: ['projects'] })
      // A plan's tasks (ticked off, moved) show in the Day plan widget.
      void qc.invalidateQueries({ queryKey: dayPlanKey })
      // Deadlines, follow-ups and stale tasks come from the tasks (Needs you).
      void qc.invalidateQueries({ queryKey: attentionKey })
    })
    // The attention feed changed (a signal snoozed or finished elsewhere).
    source.addEventListener('attention.changed', () => void qc.invalidateQueries({ queryKey: attentionKey }))
    // Day plan: a run planned or logged the day, a check-in went out (features/dayplan).
    source.addEventListener('day_plan.changed', () => void qc.invalidateQueries({ queryKey: dayPlanKey }))
    // Focus sessions were recorded (this or another device).
    source.addEventListener('focus.changed', () => {
      void qc.invalidateQueries({ queryKey: ['focus'] })
      void qc.invalidateQueries({ queryKey: ['stats'] })
    })
    // The focus timer was changed elsewhere (another tab or device, the browser extension).
    source.addEventListener('focus.timer', ((e: MessageEvent<string>) => receiveTimer(JSON.parse(e.data) as TimerOut)) as EventListener)
    // Playlists or the music library changed (this or another device).
    source.addEventListener('music.changed', () => void qc.invalidateQueries({ queryKey: ['music'] }))
    source.addEventListener('calendar.changed', () => {
      void qc.invalidateQueries({ queryKey: ['calendar'] })
      void qc.invalidateQueries({ queryKey: attentionKey }) // clashes
    })
    // An MCP server was checked, or its tools changed.
    source.addEventListener('mcp.changed', () => void qc.invalidateQueries({ queryKey: mcpKey }))
    // Instead of asking every 15 s (docs/perf/power.md).
    source.addEventListener('devices.changed', () => void qc.invalidateQueries({ queryKey: devicesKey }))
    source.addEventListener('claude_code.status', () => void qc.invalidateQueries({ queryKey: claudeCodeStatusKey }))
    source.addEventListener('antigravity.status', () => void qc.invalidateQueries({ queryKey: antigravityStatusKey }))
    source.addEventListener('automations.changed', () => void qc.invalidateQueries({ queryKey: automationsKey }))
    // A Claude Code job changed (throttled), or a computer that shares jobs went offline:
    // the lists and threads load again. A running job's events come by its own stream.
    // Plugin tabs on the Code page hear of their project's jobs from it (codeJobNotices.ts).
    source.addEventListener('code.job', ((e: MessageEvent<string>) => {
      void qc.invalidateQueries({ queryKey: codeKey })
      noticeCodeJob(JSON.parse(e.data) as CodeJobNotice)
    }) as EventListener)
    // A computer's Claude subscription usage changed (a job wrote a rate_limit_event).
    source.addEventListener('code.usage', () => void qc.invalidateQueries({ queryKey: codeUsageKey }))
    // A new notification (a reminder, an automation's result, ...): show it as a
    // desktop notification when the tab is in the background, else as a notice here.
    source.addEventListener('notification', ((e: MessageEvent<string>) => {
      const note = JSON.parse(e.data) as NotificationEvent
      void qc.invalidateQueries({ queryKey: notificationsKey })
      // The focus timer already chimed and told the user in this browser.
      if (note.kind === 'focus') return
      // Quiet while focusing: it waits in the Inbox, which was just refreshed.
      if (isQuiet()) return
      const open = () => void navigate(note.link ?? '/notifications')
      if (showDesktopNotification(note, open)) return
      // About what is on screen already (e.g. the agent's question in the open chat).
      if (note.link && window.location.pathname === note.link) return
      toast(notificationToast(note, () => {
        // Opened from the banner: it counts as read, as opening it in the Inbox does.
        void api.POST('/api/notifications/read', { body: { ids: [note.id] } }).then(() => qc.invalidateQueries({ queryKey: notificationsKey }))
        open()
      }))
    }) as EventListener)
    source.addEventListener('notifications.changed', () => void qc.invalidateQueries({ queryKey: notificationsKey }))
    return () => {
      stopWatching()
      source.close()
    }
  }, [qc, navigate])
}

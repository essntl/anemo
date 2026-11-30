/**
 * The alarm that wakes the worker every minute to reconnect. Only needed while the stream
 * is down and waiting to retry: Chrome may stop an idle worker, and its retry timer with
 * it. While connected, the WebSocket keeps the worker alive and Anemo pushes what happens,
 * so the alarm would only wake it for nothing all day (docs/perf/power.md).
 */
export const HEARTBEAT = 'anemo-heartbeat'

export async function heartbeat(on: boolean): Promise<void> {
  if (!chrome.alarms) return
  if (!on) {
    await chrome.alarms.clear(HEARTBEAT).catch(() => false)
    return
  }
  if (!(await chrome.alarms.get(HEARTBEAT))) await chrome.alarms.create(HEARTBEAT, { periodInMinutes: 1 })
}

/** Whether the stream state calls for the heartbeat: down and going to retry. */
export function needsHeartbeat(state: string): boolean {
  return state === 'connecting' || state === 'waiting'
}

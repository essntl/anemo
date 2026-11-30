import { create } from 'zustand'

/** Which of Day plan's boxes is open on Home: the "Plan your day" form, the re-plan box
 *  ("what changed?"), the note about today, or a one-off change of the planning times. The widget's buttons and the notification
 *  links (/home?plan=form, ?plan=replan, ?plan=note) open them. */
export type PlanBox = 'form' | 'replan' | 'note' | 'change'

/** `opened` counts the openings, so each one starts with an empty box. */
export const useDayPlanBox = create<{ open: PlanBox | null; opened: number }>(() => ({ open: null, opened: 0 }))

export const openPlanBox = (box: PlanBox | null) =>
  useDayPlanBox.setState((s) => (box ? { open: box, opened: s.opened + 1 } : { open: null }))

export function isPlanBox(value: string | null): value is PlanBox {
  return value === 'form' || value === 'replan' || value === 'note' || value === 'change'
}

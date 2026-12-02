/**
 * Recipes: ready-made automations explained in plain words (docs/specs/42-recipes.md). Picking
 * one only fills in the dialog: nothing runs until it is saved. The name, the description and
 * the prompt are shown (and filled in) in the user's language.
 *
 * Each says when it runs, which tools it may use (its tool list, so a run can't do more) and
 * about how many tokens a run takes; the cost range is that at a small and at a large model's
 * price. A change check (the web page watcher) runs before the model: the model only runs when
 * the page changed.
 */
import { msg } from '@/lib/i18n'
import type { CheckRow } from './runSettings'
import { defaultForm, type ScheduleForm } from './scheduleForm'

export interface AutomationTemplate {
  name: string
  /** What it does, in a sentence or two. */
  description?: string
  /** When it runs, in words (the schedule, or the event that starts it). */
  when?: string
  prompt: string
  schedule: ScheduleForm
  /** Only these tools (null or missing: the usual toolset). */
  tools?: string[]
  /** Calls the server makes first; the model runs only when their result changed. */
  checks?: CheckRow[]
  /** About how many tokens one run takes (input and output). */
  tokens?: number
  /** Something to do after saving it (an event trigger to add). */
  after?: string
}

const at = (frequency: ScheduleForm['frequency'], time: string, extra: Partial<ScheduleForm> = {}): ScheduleForm =>
  ({ ...defaultForm(), frequency, time, ...extra })

export const TEMPLATES: AutomationTemplate[] = [
  {
    name: msg('Daily summary'),
    description: msg('A few lines each evening: what you focused on, what you finished, what is due tomorrow.'),
    when: msg('Every day at 18:00'),
    prompt: msg('Summarise my day in a few short lines: how long I focused today and on which tasks (use get_focus_stats for today), which tasks I finished, and what is still open and due tomorrow. End with one suggestion for tomorrow. Keep it plain and short; skip any part that has nothing in it.'),
    schedule: { ...at('daily', '18:00'), cron: '0 18 * * *' },
    tools: ['get_focus_stats', 'list_tasks'],
    tokens: 6000,
  },
  {
    name: msg('Weekly review reminder'),
    description: msg('On Sunday evening, a nudge to look back at the week, with what is still open and what the next week holds.'),
    when: msg('Sundays at 18:00'),
    prompt: msg('It is time for my weekly review. List in short lines: the tasks I finished this week, the open ones that are overdue or due next week, and next week\'s events. Then send me one notification titled "Weekly review" with that list and the question: what are the three things that matter next week?'),
    schedule: at('weekly', '18:00', { weekday: 0 }),
    tools: ['list_tasks', 'list_events', 'send_notification'],
    tokens: 8000,
  },
  {
    name: msg('Stale-task sweep'),
    description: msg('Once a week, finds tasks nobody touched for a month and suggests what to do with each: do, schedule, delegate or drop. Changes only what you approve.'),
    when: msg('Mondays at 09:00'),
    prompt: msg('Find my open tasks that have not changed for 30 days or more (list_tasks). For each, suggest one of: do it this week (give it a due date), schedule it later, or drop it. Propose all the changes in one update_tasks call, so I approve them together. If there are none, say so in one line.'),
    schedule: at('weekly', '09:00', { weekday: 1 }),
    tools: ['list_tasks', 'update_tasks'],
    tokens: 12000,
  },
  {
    name: msg('Sort my captures'),
    description: msg('Each evening, gives the day\'s quick captures a project and a day where it is clear, and leaves the rest for you.'),
    when: msg('Every day at 20:00'),
    prompt: msg('Look at the tasks I added today without a project or a due date (list_tasks). For each where it is clear from the title, suggest a project and a day; propose them in one update_tasks call. Leave the unclear ones as they are and list them in one line.'),
    schedule: at('daily', '20:00'),
    tools: ['list_tasks', 'update_tasks'],
    tokens: 9000,
  },
  {
    name: msg('Birthdays'),
    description: msg('Set up once: turns a list of birthdays into yearly tasks a week ahead, so none is missed.'),
    when: msg('When you run it (once)'),
    prompt: msg('Read my document documents/birthdays.md (one line each: a name and a date). For each person, make a task "Birthday: (their name)" that repeats every year, due on the birthday, with a reminder a week before. Skip people who already have such a task. Say how many you made.'),
    schedule: { ...defaultForm(), frequency: 'manual' },
    tools: ['read_document', 'list_tasks', 'create_task'],
    tokens: 10000,
  },
  {
    name: msg('Summary when a Code job ends'),
    description: msg('When a Claude Code job finishes, a short note of what it did, what changed and whether a pull request waits.'),
    when: msg('When a Claude Code job ends'),
    prompt: msg('A Claude Code job just ended (see the event). Use code_status on it and send me one short notification: what it did, whether it succeeded, and the pull request if there is one.'),
    schedule: { ...defaultForm(), frequency: 'manual' },
    tools: ['code_status', 'send_notification'],
    tokens: 7000,
    after: msg('After saving it, add the trigger "Claude Code job ended" to it.'),
  },
  {
    name: msg('Watch a web page'),
    description: msg('Checks a page every hour without a model and tells you what changed when it does. Put the page\'s address in the change check.'),
    when: msg('Every hour, only when the page changed'),
    prompt: msg('The page I watch has changed (the change check shows it). Read it (read_web_page) and send me one short notification saying what is new.'),
    schedule: at('hours', '08:00', { every: 1 }),
    tools: ['read_web_page', 'send_notification'],
    checks: [{ tool: 'read_web_page', args: '{"url": "https://example.com"}' }],
    tokens: 9000,
  },
  {
    name: msg('Daily journal prompt'),
    description: msg('Each evening, three short questions about your day, from what you did, to answer in your daily note.'),
    when: msg('Every day at 21:00'),
    prompt: msg('Look at what I did today (list_tasks, get_focus_stats) and send me one notification titled "Journal" with three short, kind questions about my day to answer in my daily note. Nothing else.'),
    schedule: at('daily', '21:00'),
    tools: ['list_tasks', 'get_focus_stats', 'send_notification'],
    tokens: 6000,
  },
  {
    name: msg('Monthly bills'),
    description: msg('Set up once: makes a repeating monthly task for each bill you list, due a few days before it is due.'),
    when: msg('When you run it (once)'),
    prompt: msg('Make a repeating monthly task for each of my bills below, due three days before the bill, with a reminder that morning. Skip any that already exist (list_tasks). My bills (edit this list before running it): Rent on the 1st; Electricity on the 15th; Phone on the 20th.'),
    schedule: { ...defaultForm(), frequency: 'manual' },
    tools: ['list_tasks', 'create_task'],
    tokens: 8000,
  },
]

/** The price range per million tokens a cost estimate uses (a small and a large model). */
export const PRICE_PER_MILLION: [number, number] = [0.8, 15]

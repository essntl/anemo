/**
 * What names a Claude Code job wherever it is shown: the short title the background
 * model wrote from its prompt, else the prompt's first line (the backend's `title`, or
 * the prompt itself when that is empty). The backend's `titles.display_title` is the
 * same rule. The job view still shows the whole prompt.
 */
type Named = { short_title?: string | null; title?: string | null; prompt?: string | null }

export function jobTitle(job: Named): string {
  const short = job.short_title?.trim()
  if (short) return short
  const title = job.title?.trim()
  if (title) return title
  return (job.prompt ?? '').split('\n').map((line) => line.trim()).find(Boolean) ?? ''
}

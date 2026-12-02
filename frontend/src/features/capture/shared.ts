/** Turning what another app shared into one line for the capture sheet (CapturePage.tsx). */
/** What another app shared, as one line: its title, text and link, without repeats. */
export function sharedText(params: URLSearchParams): string {
  const parts = [params.get('title'), params.get('text'), params.get('url')]
    .map((p) => (p ?? '').trim())
    .filter(Boolean)
  // Apps often put the link inside the text too.
  return parts.filter((p, i) => !parts.some((q, j) => j !== i && q.length > p.length && q.includes(p))).join(' ')
}

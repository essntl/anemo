// The first-load budget (spec 33, phase 4), run after `vite build`: what a browser must
// download before the app starts (the entry script and every chunk index.html preloads),
// gzipped. It fails the build when that grows past BUDGET_KB, so a heavy import that
// lands in the entry (a chart library, an editor) is noticed: load it lazily instead.
// Measured on 1 Dec 2026: 448 kB on main.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'

export const BUDGET_KB = 480
export const MAX_FILES = 20

/** The scripts index.html loads at once: the entry and its modulepreloads. */
export function firstLoad(html) {
  const files = new Set()
  for (const m of html.matchAll(/<script[^>]+src="\/(assets\/[^"]+\.js)"/g)) files.add(m[1])
  for (const m of html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="\/(assets\/[^"]+\.js)"/g)) files.add(m[1])
  return [...files]
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dist = process.argv[2] ?? fileURLToPath(new URL('../dist', import.meta.url))
  const files = firstLoad(readFileSync(join(dist, 'index.html'), 'utf8'))
  const kb = files.reduce((sum, f) => sum + gzipSync(readFileSync(join(dist, f))).length, 0) / 1024
  const line = `bundle: first load ${kb.toFixed(0)} kB gzip in ${files.length} files (budget ${BUDGET_KB} kB, max ${MAX_FILES} files)`
  if (kb > BUDGET_KB) {
    console.error(`${line}: over size budget. Load the new heavy part lazily (React.lazy, import()) rather than raising the budget.`)
    process.exit(1)
  }
  if (files.length > MAX_FILES) {
    console.error(`${line}: too many first-load chunks. Group initial dependencies in vite.config.ts codeSplitting so cold loads do not flood modulepreload/SW fetches.`)
    process.exit(1)
  }
  console.log(line)
}

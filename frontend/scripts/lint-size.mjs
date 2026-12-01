// The size ratchet (spec 33, phase 3), run by `npm run lint`: no source file in src/ grows
// past MAX_LINES. The files that were already longer when this was added are in ALLOWED
// with their size then (a cap): they may shrink but not grow, and once under MAX_LINES
// they come off the list. A file that grows past the limit is split along its seams instead.
// Generated files (api/schema.d.ts) and translations (locales/) don't count.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

export const MAX_LINES = 600

/** path under src/ -> lines when the ratchet was added (1 Dec 2026). Only shrinks. */
export const ALLOWED = {
  // 817 here; the open motion and power PRs (#173, #174, #176) add to it, so it may reach
  // 900 until they are in. Then it is split by section (motion, view transitions, effort).
  'styles/app.css': 900,
}

const SKIP = [/^api\/schema\.d\.ts$/, /^locales\//]

/** What is wrong with these sizes: { path -> lines }. */
export function problems(sizes) {
  const out = []
  for (const [path, lines] of Object.entries(sizes)) {
    const allowed = ALLOWED[path] ?? MAX_LINES
    if (lines > allowed) out.push(`${path}: ${lines} lines, over ${allowed}. Split it along its seams instead of raising the limit.`)
  }
  for (const [path, allowed] of Object.entries(ALLOWED)) {
    const lines = sizes[path] ?? 0
    if (lines <= MAX_LINES) out.push(`${path}: now ${lines} lines: take it off ALLOWED in scripts/lint-size.mjs.`)
  }
  return out
}

function walk(dir, root, sizes) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, root, sizes)
    else if (/\.(tsx?|css|mjs)$/.test(name)) {
      const path = relative(root, full).split(/[\\/]/).join('/')
      if (SKIP.some((re) => re.test(path))) continue
      const text = readFileSync(full, 'utf8')
      // Lines as `wc -l` counts them (a last line without a newline still counts).
      sizes[path] = text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
    }
  }
  return sizes
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = fileURLToPath(new URL('../src', import.meta.url))
  const found = problems(walk(root, root, {}))
  if (found.length) {
    console.error(`size: ${found.length} problem(s)\n${found.join('\n')}`)
    process.exit(1)
  }
  console.log('size: ok')
}

// The type scale and spacing check (spec 28 §1), run by `npm run lint`.
//
// Rejects in src/: arbitrary Tailwind text sizes in px (`text-[13px]`; use text-xs … text-2xl),
// arbitrary padding/margin/gap in px that have a scale step (`p-[12px]` is `p-3`; odd values
// like `gap-[3px]` have none and pass), and px font sizes in CSS (use var(--t-…)).
// A line that really needs one says so with `scale-ok` in a comment on it.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const RULES = [
  { re: /\btext-\[\d+(?:\.\d+)?px\]/g, why: 'arbitrary text size: use text-xs, -sm, -base, -lg, -xl or -2xl' },
  {
    re: /\b-?(?:p|px|py|pt|pb|pl|pr|ps|pe|m|mx|my|mt|mb|ml|mr|ms|me|gap|gap-x|gap-y|space-x|space-y)-\[(\d+)px\]/g,
    why: 'arbitrary spacing with a scale step: use the step (px / 4)',
    keep: (m) => Number(m[1]) % 2 === 1,
  },
  { re: /font-size:\s*\d+(?:\.\d+)?px/g, why: 'px font size in CSS: use var(--t-xs … --t-2xl)' },
  // Motion (spec 30 §3): durations and easings come from the --motion-* / --ease-* tokens.
  { re: /\bduration-\d+\b|\bduration-\[[^\]]+\]|\bease-\[[^\]]+\]/g, why: 'one-off duration or easing: use duration-(--motion-…) and ease-out / ease-in' },
  { re: /\b(?:animation|transition)(?:-duration)?:[^;{}]*\b\d+ms\b/g, why: 'a duration in CSS: use var(--motion-…) (loops of a second or more are ambient and may stay)' },
]

/** The problems in one file's text: [{ line, text, why }]. */
export function findViolations(source) {
  const out = []
  source.split('\n').forEach((text, i) => {
    if (text.includes('scale-ok')) return
    for (const rule of RULES) {
      for (const m of text.matchAll(rule.re)) {
        if (rule.keep?.(m)) continue
        out.push({ line: i + 1, text: m[0], why: rule.why })
      }
    }
  })
  return out
}

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) yield* files(path)
    else if (/\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith('.d.ts')) yield path
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const src = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'src')
  let count = 0
  for (const path of files(src)) {
    for (const v of findViolations(readFileSync(path, 'utf8'))) {
      count++
      console.error(`${relative(process.cwd(), path)}:${v.line}  ${v.text}  (${v.why})`)
    }
  }
  if (count) {
    console.error(`\n${count} value(s) off the scale (spec 28). Add "scale-ok" in a comment only where a size really can't be on it.`)
    process.exit(1)
  }
  console.log('scale: ok')
}

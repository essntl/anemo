import { describe, expect, it } from 'vitest'
// The check `npm run lint` runs over src/ (scripts/lint-scale.mjs).
// @ts-expect-error -- a plain .mjs script without types
import { findViolations } from '../../scripts/lint-scale.mjs'

type Found = { line: number; text: string }
const found = (source: string) => (findViolations(source) as Found[]).map((v) => v.text)

describe('the type scale lint', () => {
  it('rejects arbitrary px text sizes', () => {
    expect(found('<p className="text-[13px] md:text-[12.5px]" />')).toEqual(['text-[13px]', 'text-[12.5px]'])
  })

  it('accepts the scale and non-px values', () => {
    expect(found('<p className="text-sm md:text-2xl text-[0.92em] text-muted" />')).toEqual([])
  })

  it('rejects px spacing that has a scale step, not odd values', () => {
    expect(found('<div className="p-[12px] -mt-[8px] gap-[3px] pl-[7px]" />')).toEqual(['p-[12px]', 'mt-[8px]'])
  })

  it('rejects px font sizes in CSS unless marked', () => {
    expect(found('.a { font-size: 13.5px; }\n.b { font-size: 16px; } /* scale-ok */\n.c { font-size: var(--t-sm); }')).toEqual(['font-size: 13.5px'])
  })

  it('rejects one-off durations and easings (spec 30 §3: motion from the tokens)', () => {
    expect(found('<div className="duration-300 ease-[cubic-bezier(1,0,0,1)] duration-(--motion-fast) ease-out" />')).toEqual([
      'duration-300',
      'ease-[cubic-bezier(1,0,0,1)]',
    ])
    expect(found('.a { transition: opacity 200ms ease; }\n.b { transition: opacity var(--motion-fast); }\n.c { animation: shimmer 2s infinite; }')).toEqual([
      'transition: opacity 200ms',
    ])
  })
})

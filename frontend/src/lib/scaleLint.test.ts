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
})

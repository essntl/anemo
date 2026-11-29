import { describe, expect, it } from 'vitest'
import { defaultView } from './defaultView'

describe('the view the calendar opens in', () => {
  it('is the agenda on a phone', () => {
    expect(defaultView({ desktop: false, portraitTablet: false })).toBe('agenda')
  })

  it('is the week on a tablet upright', () => {
    expect(defaultView({ desktop: true, portraitTablet: true })).toBe('week')
  })

  it('is the month on a tablet on its side and wider screens', () => {
    expect(defaultView({ desktop: true, portraitTablet: false })).toBe('month')
  })
})

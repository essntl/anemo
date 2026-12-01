import { describe, expect, it } from 'vitest'
import { sharedText } from './shared'

describe('sharedText', () => {
  it('joins the title, text and link another app shared, without repeating the link', () => {
    const p = new URLSearchParams({ title: 'A good read', text: 'Look at this https://example.org/a', url: 'https://example.org/a' })
    expect(sharedText(p)).toBe('A good read Look at this https://example.org/a')
    expect(sharedText(new URLSearchParams({ url: 'https://example.org' }))).toBe('https://example.org')
    expect(sharedText(new URLSearchParams())).toBe('')
  })
})

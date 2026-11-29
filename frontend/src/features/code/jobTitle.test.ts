import { describe, expect, it } from 'vitest'
import { jobTitle } from './jobTitle'

describe('jobTitle', () => {
  it('prefers the short title', () => {
    expect(jobTitle({ short_title: 'Login form fix', title: 'Fix the login bug', prompt: 'Fix the login bug\nmore' })).toBe('Login form fix')
  })

  it('falls back to the prompt\'s first line', () => {
    expect(jobTitle({ short_title: null, title: 'Fix the login bug', prompt: 'Fix the login bug\nmore' })).toBe('Fix the login bug')
    expect(jobTitle({ short_title: '  ', title: '', prompt: '\n  Fix the login bug  \nmore' })).toBe('Fix the login bug')
    expect(jobTitle({ title: '', prompt: '' })).toBe('')
  })
})

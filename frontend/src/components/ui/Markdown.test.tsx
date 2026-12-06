import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { Markdown } from './Markdown'

const ID = '0193a2b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b'
const show = (text: string) => render(<MemoryRouter><Markdown text={text} /></MemoryRouter>)

describe('a sketch embedded in Markdown', () => {
  it('shows the sketch’s image, as a link that opens the sketch', () => {
    const { container } = show(`Our plan:\n\n![Kitchen plan](/documents/${ID})`)
    const img = container.querySelector('img')
    expect(img?.getAttribute('src')).toBe(`/api/documents/${ID}/sketch/preview`)
    expect(img?.getAttribute('alt')).toBe('Kitchen plan')
    expect(img?.closest('a')?.getAttribute('href')).toBe(`/documents/${ID}`)
  })

  it('without an image yet, shows its name, still linking to it', () => {
    const { container } = show(`![Kitchen plan](/documents/${ID})`)
    fireEvent.error(container.querySelector('img')!)
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByRole('link', { name: /Kitchen plan/ })).toHaveAttribute('href', `/documents/${ID}`)
  })

  it('leaves an image from another site waiting for a click', () => {
    const { container } = show(`![Kitchen plan](https://example.com/documents/${ID})`)
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByRole('button', { name: /show image from example\.com/ })).toBeInTheDocument()
  })
})

describe('code highlighting', () => {
  it('highlights a fenced block once highlight.js has loaded (it loads on demand)', async () => {
    const { container } = show('Try:\n\n```python\ndef hello():\n    return 1\n```\n')
    expect(screen.getByText('python')).toBeInTheDocument() // the block shows at once
    await waitFor(() => expect(container.querySelector('.hljs-keyword')).not.toBeNull())
    expect(container.querySelector('.hljs-keyword')?.textContent).toBe('def')
  })
})

describe('a streaming answer drawn block by block (spec 30 §3, running-chat performance)', () => {
  const text = '# Plan\n\nFirst we **read**.\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nDone, see [the doc](https://example.com).'
  const html = (streaming: boolean) =>
    render(<MemoryRouter><Markdown text={text} streaming={streaming} /></MemoryRouter>).container.querySelector('.markdown')!.innerHTML

  it('looks the same as the whole text drawn at once', () => {
    // (Only the line breaks between top-level elements differ, which show as nothing.)
    const tags = (h: string) => h.replace(/>\s+</g, '><')
    expect(tags(html(true))).toBe(tags(html(false)))
  })

  it('a block already written is not drawn again when text is added after it', () => {
    const first = 'First paragraph.\n\nSecond'
    const { container, rerender } = render(<MemoryRouter><Markdown text={first} streaming /></MemoryRouter>)
    const paragraph = container.querySelector('p')!
    rerender(<MemoryRouter><Markdown text={`${first} paragraph, still coming`} streaming /></MemoryRouter>)
    // The same element: React kept the first block as it was.
    expect(container.querySelector('p')).toBe(paragraph)
    expect(container.querySelectorAll('p')[1].textContent).toBe('Second paragraph, still coming')
  })
})

describe('links in Markdown answers', () => {
  it('rewrites file:// document and file links into in-app chip links instead of stripping them to empty hrefs', () => {
    show(
      'Saved [purple-giraffe-plushie.png](file:///workspace/projects/nicole/purple-giraffe-plushie.png) and updated [things-she-wants.md](file:///workspace/documents/nicole/things-she-wants.md#L10-L20).',
    )
    const fileAnchor = screen.getByRole('link', { name: 'purple-giraffe-plushie.png' })
    expect(fileAnchor).toHaveAttribute('href', '/files?path=projects/nicole/purple-giraffe-plushie.png')
    expect(fileAnchor).not.toHaveAttribute('target')

    const docAnchor = screen.getByRole('link', { name: 'things-she-wants.md' })
    expect(docAnchor).toHaveAttribute('href', '/documents/nicole/things-she-wants.md')
    expect(docAnchor).not.toHaveAttribute('target')
  })

  it('renders stripped or disallowed URLs as plain text instead of an empty link that reopens the chat', () => {
    const { container } = show('Ignore [script](javascript:alert(1)) and [escape](file:///workspace/../../etc/passwd).')
    expect(container.querySelectorAll('a')).toHaveLength(0)
    expect(screen.getByText('script')).toBeInTheDocument()
    expect(screen.getByText('escape')).toBeInTheDocument()
  })

  it('keeps in-page #heading anchors in the same tab and external links in a new tab', () => {
    show('Jump to [Summary](#summary) or visit [Example](https://example.com).')
    const anchor = screen.getByRole('link', { name: 'Summary' })
    expect(anchor).toHaveAttribute('href', '#summary')
    expect(anchor).not.toHaveAttribute('target')

    const ext = screen.getByRole('link', { name: 'Example' })
    expect(ext).toHaveAttribute('href', 'https://example.com')
    expect(ext).toHaveAttribute('target', '_blank')
  })
})

import { describe, expect, it } from 'vitest'
import {
  chatLink,
  documentLink,
  embeddedSketchId,
  eventLink,
  isAppLink,
  normalizeAppHref,
  normalizeAppImageSrc,
  sketchIdOfPreview,
  sketchPreviewUrl,
  taskLink,
} from './appLinks'

describe('links inside the app', () => {
  it('point to the page of a document, task, event or chat', () => {
    expect(documentLink('abc')).toBe('/documents/abc')
    expect(taskLink('abc')).toBe('/tasks?task=abc')
    expect(eventLink('abc')).toBe('/calendar?event=abc')
    expect(chatLink('abc')).toBe('/c/abc')
  })

  it('are told apart from links to other sites', () => {
    expect(isAppLink('/documents/abc')).toBe(true)
    expect(isAppLink('?doc=2')).toBe(true)
    expect(isAppLink('/\\evil.example/path')).toBe(false) // a browser goes to another site
    expect(isAppLink('https://example.com/documents/abc')).toBe(false)
    expect(isAppLink('//example.com')).toBe(false)
    expect(isAppLink('mailto:someone@example.com')).toBe(false)
  })
})

describe('normalizing model-emitted file:// and workspace links', () => {
  const id = '0193a2b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b'

  it('rewrites file:// document links to /documents/... and strips code line ranges', () => {
    expect(normalizeAppHref(`file:///documents/${id}`)).toBe(`/documents/${id}`)
    expect(normalizeAppHref(`file:///documents/${id}#section`)).toBe(`/documents/${id}#section`)
    expect(normalizeAppHref('file:///workspace/documents/nicole/things-she-wants.md')).toBe('/documents/nicole/things-she-wants.md')
    expect(normalizeAppHref('file:///DATA/AppData/anemo/workspace/documents/nicole/things-she-wants.md#L12-L20')).toBe('/documents/nicole/things-she-wants.md')
    expect(normalizeAppHref('file:///tmp/agy-work/0123456789abcdef/documents/nicole/things-she-wants.md')).toBe('/documents/nicole/things-she-wants.md')
    expect(normalizeAppHref('file://documents/nicole/things-she-wants.md')).toBe('/documents/nicole/things-she-wants.md')
    expect(normalizeAppHref('/documents/nicole/things-she-wants.md#L5-L9')).toBe('/documents/nicole/things-she-wants.md')
  })

  it('rewrites file:// workspace file and app query links to /files?path=... or canonical routes', () => {
    expect(normalizeAppHref('file:///workspace/projects/nicole/purple-giraffe-plushie.png')).toBe('/files?path=projects/nicole/purple-giraffe-plushie.png')
    expect(normalizeAppHref('file:///projects/nicole/purple-giraffe-plushie.png')).toBe('/files?path=projects/nicole/purple-giraffe-plushie.png')
    expect(normalizeAppHref('file:///purple-giraffe-plushie.png')).toBe('/files?path=purple-giraffe-plushie.png')
    expect(normalizeAppHref('file:///files?path=projects/nicole/purple-giraffe-plushie.png')).toBe('/files?path=projects/nicole/purple-giraffe-plushie.png')
    expect(normalizeAppHref(`file:///tasks?task=${id}`)).toBe(`/tasks?task=${id}`)
    expect(normalizeAppHref(`file:///calendar?event=${id}`)).toBe(`/calendar?event=${id}`)
    expect(normalizeAppHref(`file:///c/${id}`)).toBe(`/c/${id}`)
  })

  it('rewrites bare and leading-slash workspace paths while leaving real SPA routes alone', () => {
    expect(normalizeAppHref('documents/nicole/things-she-wants.md')).toBe('/documents/nicole/things-she-wants.md')
    expect(normalizeAppHref('projects/nicole/purple-giraffe-plushie.png')).toBe('/files?path=projects/nicole/purple-giraffe-plushie.png')
    expect(normalizeAppHref('/projects/nicole/purple-giraffe-plushie.png')).toBe('/files?path=projects/nicole/purple-giraffe-plushie.png')
    expect(normalizeAppHref('/workspace/files/generated/fox.png')).toBe('/files?path=files/generated/fox.png')
    expect(normalizeAppHref('/projects')).toBeNull()
    expect(normalizeAppHref('/files')).toBeNull()
    expect(normalizeAppHref('/files?path=a.png')).toBeNull()
  })

  it('rewrites same-origin app URLs, leaves external URLs untouched, and rejects traversal', () => {
    expect(normalizeAppHref(`${window.location.origin}/documents/${id}`)).toBe(`/documents/${id}`)
    expect(normalizeAppHref(`https://example.com/documents/${id}`)).toBeNull()
    expect(normalizeAppHref('file:///workspace/../../etc/passwd')).toBeNull()
    expect(normalizeAppHref('javascript:alert(1)')).toBeNull()
  })

  it('rewrites file:// image sources to /api/files/download without bypassing external image checks', () => {
    expect(normalizeAppImageSrc('file:///workspace/projects/nicole/purple-giraffe-plushie.png')).toBe(
      '/api/files/download?path=projects%2Fnicole%2Fpurple-giraffe-plushie.png',
    )
    expect(normalizeAppImageSrc(`file:///documents/${id}`)).toBe(`/documents/${id}`)
    expect(normalizeAppImageSrc('file:///../../etc/passwd')).toBeNull()
    expect(normalizeAppImageSrc('https://example.com/pic.png')).toBeNull()
  })
})

describe('embedded sketches', () => {
  const id = '0193a2b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b'

  it('are images whose address is the sketch’s page', () => {
    expect(embeddedSketchId(`/documents/${id}`)).toBe(id)
    expect(embeddedSketchId('/documents/not-an-id')).toBeNull()
    expect(embeddedSketchId(`/documents/${id}/more`)).toBeNull()
    expect(embeddedSketchId(`https://evil.example/documents/${id}`)).toBeNull()
    expect(embeddedSketchId(undefined)).toBeNull()
  })

  it('show the image the app serves, and are told by it', () => {
    expect(sketchPreviewUrl(id)).toBe(`/api/documents/${id}/sketch/preview`)
    expect(sketchIdOfPreview(sketchPreviewUrl(id))).toBe(id)
    expect(sketchIdOfPreview('/api/files/download?path=a.png')).toBeNull()
  })
})

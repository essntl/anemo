import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cachedPalette, canReadArtwork, loadPalette, MAX_PALETTES, PALETTES_KEY, rememberPalette, resetPaletteCache, useArtworkPalette,
} from './artworkPalette'
import { stubPictures } from './testImages'
import { whiteRedBlack } from './testPictures'

const COVER = 'https://i.ytimg.com/vi/abc/mqdefault.jpg'
const grey = { dominant: '#808080', vibrant: null, second: '#404040' }

beforeEach(() => {
  localStorage.clear()
  resetPaletteCache()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('which covers are read', () => {
  it('reads YouTube’s and SoundCloud’s pictures over https', () => {
    for (const src of [COVER, 'https://i9.ytimg.com/vi/a/mqdefault.jpg', 'https://i1.sndcdn.com/artworks-1-t500x500.jpg']) {
      expect(canReadArtwork(src), src).toBe(true)
    }
  })

  it('asks no other server', () => {
    for (const src of [
      'https://example.com/cover.jpg', 'http://i.ytimg.com/vi/a/mqdefault.jpg', 'https://notytimg.com/a.jpg',
      'https://i.ytimg.com.evil.example/a.jpg', 'https://evil.example/?u=i1.sndcdn.com', 'data:image/png;base64,AAAA',
      '/api/files/cover.png', 'not a link', '',
    ]) {
      expect(canReadArtwork(src), src).toBe(false)
    }
  })

  it('does not load a picture from elsewhere', async () => {
    const pictures = stubPictures(whiteRedBlack)
    expect(await loadPalette('https://example.com/cover.jpg')).toBeNull()
    expect(pictures.requested).toHaveLength(0)
  })
})

describe('reading a cover', () => {
  it('loads it with CORS and no referrer, draws it small and keeps its palette', async () => {
    const pictures = stubPictures(whiteRedBlack, { width: 320, height: 180 })
    const palette = await loadPalette(COVER)
    expect(palette?.vibrant).toMatch(/^#c/)
    expect(pictures.requested).toEqual([{ src: COVER, crossOrigin: 'anonymous', referrerPolicy: 'no-referrer' }])
    expect(pictures.drawn).toEqual([[48, 27]])
    expect(cachedPalette(COVER)).toEqual(palette)
    expect(await loadPalette(COVER)).toEqual(palette)
    expect(pictures.requested).toHaveLength(1)
  })

  it('asks for a picture once when two places want it at the same time', async () => {
    const pictures = stubPictures(whiteRedBlack)
    const [a, b] = await Promise.all([loadPalette(COVER), loadPalette(COVER)])
    expect(a).toEqual(b)
    expect(pictures.requested).toHaveLength(1)
  })

  it.each(['error', 'tainted'] as const)('gives nothing when the picture fails (%s), and tries again later', async (failure) => {
    const pictures = stubPictures(whiteRedBlack, { failure })
    expect(await loadPalette(COVER)).toBeNull()
    expect(cachedPalette(COVER)).toBeUndefined()
    await loadPalette(COVER)
    expect(pictures.requested).toHaveLength(2)
  })

  it('gives up on a picture that never arrives', async () => {
    vi.useFakeTimers()
    stubPictures(whiteRedBlack, { failure: 'silence' })
    const result = loadPalette(COVER)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await result).toBeNull()
    vi.useRealTimers()
  })
})

describe('the cache', () => {
  it('is there again after a reload', () => {
    rememberPalette(COVER, grey)
    resetPaletteCache()
    expect(cachedPalette(COVER)).toEqual(grey)
  })

  it(`holds ${MAX_PALETTES} covers, dropping the one unused longest`, () => {
    for (let i = 0; i < MAX_PALETTES; i++) rememberPalette(`cover-${i}`, grey)
    rememberPalette('cover-0', grey) // used again
    rememberPalette('one-more', grey)
    resetPaletteCache()
    expect(cachedPalette('cover-0')).toEqual(grey)
    expect(cachedPalette('cover-1')).toBeUndefined()
    expect(cachedPalette('one-more')).toEqual(grey)
    expect(JSON.parse(localStorage.getItem(PALETTES_KEY)!).entries).toHaveLength(MAX_PALETTES)
  })

  it('ignores what it can’t trust in storage', () => {
    for (const stored of ['not json', 'null', '{"v":0,"entries":[]}', '{"v":1,"entries":"x"}']) {
      localStorage.setItem(PALETTES_KEY, stored)
      resetPaletteCache()
      expect(cachedPalette(COVER), stored).toBeUndefined()
    }
    localStorage.setItem(PALETTES_KEY, JSON.stringify({
      v: 1,
      entries: [null, ['bad', { dominant: 'url(https://evil.example)', vibrant: null, second: '#000000' }], ['empty', null], [COVER, grey]],
    }))
    resetPaletteCache()
    expect(cachedPalette('bad')).toBeUndefined()
    expect(cachedPalette(COVER)).toEqual(grey)
  })

  it('still works when storage refuses to be written', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full')
    })
    rememberPalette(COVER, grey)
    expect(cachedPalette(COVER)).toEqual(grey)
  })
})

describe('useArtworkPalette', () => {
  it('is undefined while reading, then the palette', async () => {
    stubPictures(whiteRedBlack)
    const { result } = renderHook(() => useArtworkPalette(COVER))
    expect(result.current).toBeUndefined()
    await waitFor(() => expect(result.current?.dominant).toBeDefined())
  })

  it('has a known cover at once, without loading it', () => {
    const pictures = stubPictures(whiteRedBlack)
    rememberPalette(COVER, grey)
    const { result } = renderHook(() => useArtworkPalette(COVER))
    expect(result.current).toEqual(grey)
    expect(pictures.requested).toHaveLength(0)
  })

  it('is null without a cover, for another server’s cover and after a failure', async () => {
    stubPictures(whiteRedBlack, { failure: 'error' })
    expect(renderHook(() => useArtworkPalette(null)).result.current).toBeNull()
    expect(renderHook(() => useArtworkPalette('https://example.com/a.jpg')).result.current).toBeNull()
    const { result } = renderHook(() => useArtworkPalette(COVER))
    await waitFor(() => expect(result.current).toBeNull())
  })
})

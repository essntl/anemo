import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockApi, renderWithProviders, stubMatchMedia } from '@/test/pluginFixtures'
import { resetPaletteCache } from '../artworkPalette'
import { paletteLook, PENDING_BACKGROUND, trackGradient } from '../look'
import { extractPalette } from '../palette'
import { usePlayerStore } from '../player/controller'
import type { Track } from '../player/types'
import { stubPictures } from '../testImages'
import { picture, whiteRedBlack } from '../testPictures'
import { NowPlayingCard } from './NowPlayingCard'

const track = (ref: string, extra: Partial<Track> = {}): Track => ({
  id: ref, source: 'youtube', ref, url: `https://www.youtube.com/watch?v=${ref}`, title: `Song ${ref}`, artist: 'Someone',
  artwork: `https://i.ytimg.com/vi/${ref}/mqdefault.jpg`, ...extra,
})

const blue = () => picture(48, 48, '#1d4f8c', ['#ff7a00', 0, 0, 12, 12])
const paint = (src: string) => (src.includes('/blue/') ? blue() : whiteRedBlack())
const lookOf = ({ data, width, height } = whiteRedBlack()) => paletteLook(extractPalette(data, width, height)!)

/** jsdom rewrites colours in styles (hex to rgb), so both sides go through it. */
function asStyle(background: string): string {
  const probe = document.createElement('div')
  probe.style.backgroundImage = background
  return probe.style.backgroundImage
}

const layers = () => screen.getAllByTestId('player-backdrop')
const shown = () => layers().at(-1)!.style.backgroundImage
const panel = () => screen.getByRole('region', { name: 'Now playing' })

function show(...queue: Track[]) {
  usePlayerStore.setState({ queue, index: 0, shuffle: true })
  return renderWithProviders(<NowPlayingCard onYouTubeCheck={() => {}} />)
}
const playSecond = () => act(() => usePlayerStore.setState({ index: 1 }))

beforeEach(() => {
  localStorage.clear()
  resetPaletteCache()
  stubMatchMedia()
  mockApi({})
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  usePlayerStore.setState({ queue: [], index: 0, shuffle: false })
})

describe('the colours of the now-playing panel', () => {
  it('come from the cover, for the gradient and the controls', async () => {
    stubPictures(paint)
    show(track('red'))
    // Neutral while the cover is read: no unrelated hue first.
    expect(shown()).toBe(asStyle(PENDING_BACKGROUND))
    await waitFor(() => expect(shown()).toBe(asStyle(lookOf().background)))
    expect(panel().style.getPropertyValue('--accent')).toBe(lookOf().accent)
    expect(screen.getByRole('button', { name: 'Shuffle on' })).toHaveClass('bg-accent')
    // The cover, blurred, on top.
    expect(layers().at(-1)!.querySelector('img')).toHaveAttribute('src', 'https://i.ytimg.com/vi/red/mqdefault.jpg')
  })

  it.each([
    ['there is no cover', { source: 'audio' as const, artwork: null }],
    ['the cover is on a server that is not read', { artwork: 'https://example.com/cover.jpg' }],
  ])('fall back to the track’s own gradient when %s', (_name, extra) => {
    const pictures = stubPictures(paint)
    const plain = track('plain', extra)
    show(plain)
    expect(shown()).toBe(asStyle(trackGradient(`${plain.source}:plain`)))
    expect(panel().style.getPropertyValue('--accent')).toBe('')
    expect(screen.getByRole('button', { name: 'Shuffle on' })).not.toHaveClass('bg-accent')
    expect(pictures.requested).toHaveLength(0)
  })

  it('fall back to the track’s own gradient when the cover fails to load', async () => {
    stubPictures(paint, { failure: 'error' })
    show(track('gone'))
    await waitFor(() => expect(shown()).toBe(asStyle(trackGradient('youtube:gone'))))
    expect(panel().style.getPropertyValue('--accent')).toBe('')
  })

  it('fade from one track’s colours to the next, keeping the old ones until the new are read', async () => {
    stubPictures(paint)
    show(track('red'), track('blue'))
    await waitFor(() => expect(shown()).toBe(asStyle(lookOf().background)))

    playSecond()
    expect(shown()).toBe(asStyle(lookOf().background))
    await waitFor(() => expect(shown()).toBe(asStyle(lookOf(blue()).background)))
    // The new layer lies over the old one and fades in (not with reduced motion).
    const [top, below] = [layers().at(-1)!, layers().at(-2)!]
    expect(top).toHaveClass('animate-[fade-in_500ms_ease-in-out]', 'motion-reduce:animate-none')
    expect(below.style.backgroundImage).toBe(asStyle(lookOf().background))
    expect(below).toHaveClass('motion-reduce:hidden')
    // Once it is opaque, the ones under it go. (jsdom has no AnimationEvent, so React
    // listens there for the prefixed name.)
    fireEvent(top, new Event('webkitAnimationEnd', { bubbles: true }))
    expect(layers()).toHaveLength(1)
  })

  it('give the LIVE marker a darker backing', () => {
    stubPictures(paint)
    show(track('radio', { source: 'audio', artwork: null, live: true }))
    const pill = screen.getByText('LIVE')
    expect(pill).toHaveClass('bg-black/55')
    expect(pill).not.toHaveClass('bg-live/12')
  })
})

import { act, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders, stubMatchMedia } from '@/test/pluginFixtures'
import { usePlayerStore } from '@/features/music/player/controller'
import type { Track } from '@/features/music/player/types'
import { normalizeLayout } from '../layout'
import { WidgetGrid } from '../WidgetGrid'
import { MusicWidget } from './MusicWidget'

const track: Track = { id: 'a', source: 'youtube', ref: 'a', url: 'https://www.youtube.com/watch?v=a', title: 'Song a', artist: 'Someone', artwork: '' }
const layout = normalizeLayout([{ id: 'music', w: 1, h: 1 }]).map((w) => (w.id === 'music' ? w : { ...w, hidden: true }))

function renderHome() {
  return renderWithProviders(
    <WidgetGrid layout={layout} editing={false} actions={{ move: vi.fn(), resize: vi.fn(), setHidden: vi.fn() }} shown={() => true}
      render={(w) => <MusicWidget item={w} />} />,
  )
}

beforeEach(() => {
  localStorage.clear()
  stubMatchMedia()
  usePlayerStore.setState({ queue: [], index: 0 })
})
afterEach(() => {
  vi.unstubAllGlobals()
  usePlayerStore.setState({ queue: [], index: 0 })
})

describe('Music on Home', () => {
  it('folds to one line on a phone while nothing is queued', () => {
    renderHome()
    const line = screen.getByTestId('folded-widget')
    expect(line).toHaveTextContent('MusicNothing queued')
    expect(line).toHaveAttribute('href', '/music')
  })

  it('shows the player once something is queued', () => {
    renderHome()
    act(() => usePlayerStore.setState({ queue: [track], index: 0 }))
    expect(screen.queryByTestId('folded-widget')).toBeNull()
    expect(screen.getByText('Song a')).toBeInTheDocument()
  })
})

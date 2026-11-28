import { useState } from 'react'
import { useArtworkPalette } from './artworkPalette'
import { paletteLook, PENDING_BACKGROUND, trackGradient, type PlayerLook } from './look'
import { artworkSrc } from './player/detect'
import type { Track } from './player/types'

export interface ShownLook extends PlayerLook {
  /** The same key: the same picture, nothing to fade to. */
  key: string
  /** The cover to blur over the gradient. */
  cover: Pick<Track, 'artwork' | 'source'> | null
}

const PENDING: ShownLook = { key: 'pending', background: PENDING_BACKGROUND, accent: null, cover: null }

/**
 * The look of the panel for a track: from its cover's colours, else from its hash. While a
 * new cover is being read, the look before it stays, so there is one change and not two.
 */
export function usePlayerLook(track: Pick<Track, 'source' | 'ref' | 'artwork'> | null): ShownLook {
  const palette = useArtworkPalette(artworkSrc(track?.artwork))
  const [held, setHeld] = useState(PENDING)

  if (palette === undefined) return held

  const { background, accent } = palette
    ? paletteLook(palette)
    : { background: trackGradient(track ? `${track.source}:${track.ref}` : null), accent: null }
  const cover = track?.artwork ? { artwork: track.artwork, source: track.source } : null
  const look: ShownLook = { key: `${background}|${cover?.artwork ?? ''}`, background, accent, cover }
  // Kept during render (not in an effect), so the very next render can already hold it.
  if (look.key !== held.key) setHeld(look)
  return look
}

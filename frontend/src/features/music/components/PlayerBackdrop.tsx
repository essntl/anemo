import { useState } from 'react'
import { cn } from '@/lib/cn'
import { GLOW } from '../look'
import type { ShownLook } from '../usePlayerLook'
import { Artwork } from './Artwork'

/**
 * What is behind the "now playing" panel: the gradient and, with `glow`, the cover blurred
 * over it. A browser can't animate between two gradients, so a new look is a new layer that
 * fades in over the one before; the covered ones go once it is opaque. With reduced motion
 * it simply replaces them.
 */
export function PlayerBackdrop({ look, glow }: { look: ShownLook; glow: boolean }) {
  const [layers, setLayers] = useState([{ id: 0, look }])
  const top = layers[layers.length - 1]
  // Two older layers at most: tracks skipped quickly don't pile up.
  if (top.look.key !== look.key) setLayers([...layers.slice(-2), { id: top.id + 1, look }])

  return layers.map((layer, i) => (
    <div key={layer.id} aria-hidden data-testid="player-backdrop" style={{ backgroundImage: layer.look.background }}
      onAnimationEnd={() => setLayers((now) => now.filter((l) => l.id >= layer.id))}
      className={cn('pointer-events-none absolute inset-0 overflow-hidden',
        layer.id > 0 && 'animate-[fade-in_500ms_ease-in-out] motion-reduce:animate-none',
        i < layers.length - 1 && 'motion-reduce:hidden')}>
      {glow && layer.look.cover && (
        <Artwork track={layer.look.cover} fill className="scale-125"
          style={{ opacity: GLOW.opacity, filter: `blur(64px) brightness(${GLOW.brightness})` }} />
      )}
    </div>
  ))
}

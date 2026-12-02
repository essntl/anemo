import { useState } from 'react'
import { assetUrl } from '@/features/appearance/api'
import { cn } from '@/lib/cn'
import { initials, useProfile } from './profile'

/**
 * Your avatar (set on the Profile page), or your initials on the accent colour when there is
 * none or it can't be loaded. Decorative: the name is always written next to it or in
 * the surrounding label, so it is hidden from screen readers.
 *
 * - `size`: its width and height in px, and which copy of the picture to load.
 * - `square`: a rounded square with the cards' corners (the Profile page) instead of a circle.
 * - `fill`: as big as its parent (which sets the size with classes and is an `@container`,
 *   so the initials grow with it); `size` then only picks the picture's copy.
 */
export function Avatar({ size = 28, square = false, fill = false, className }: {
  size?: number
  square?: boolean
  fill?: boolean
  className?: string
}) {
  const { name, avatarId } = useProfile()
  // The id whose image failed to load: then initials, until the avatar changes.
  const [failed, setFailed] = useState<string | null>(null)
  const box = fill ? undefined : { width: size, height: size }
  const shape = cn(square ? 'rounded-card' : 'rounded-full', fill && 'h-full w-full')
  if (avatarId && failed !== avatarId) {
    // The server keeps 64, 128 and 256 px copies; the browser picks one for the screen.
    const small = size <= 32 ? 64 : size <= 128 ? 128 : 256
    return (
      <img src={assetUrl(avatarId, { size: small })} srcSet={`${assetUrl(avatarId, { size: small })} 1x, ${assetUrl(avatarId, { size: 256 })} 2x`}
        alt="" aria-hidden width={size} height={size} onError={() => setFailed(avatarId)} data-testid="avatar-image"
        className={cn('shrink-0 object-cover', shape, className)} style={box} />
    )
  }
  return (
    <span aria-hidden data-testid="avatar-initials"
      // 40 % of its width: in px for a fixed size, of the container's width when it fills it.
      style={fill ? { fontSize: '40cqw' } : { ...box, fontSize: Math.max(10, Math.round(size * 0.4)) }}
      className={cn('flex shrink-0 select-none items-center justify-center bg-accent-soft font-semibold text-accent', shape, className)}>
      {initials(name)}
    </span>
  )
}

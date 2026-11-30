/**
 * What is behind the app (Settings > Appearance > Background): nothing, a built-in
 * animated gradient, or an uploaded picture or video, with blur and a dim layer.
 *
 * Power first (docs/perf/power.md): nothing here has a live CSS filter. The gradient is a
 * small canvas redrawn from a timer (GradientCanvas); a blurred picture is blurred once
 * into a canvas (BlurredStill). Anything that moves stands still:
 * - with reduced motion, on phones (unless "Animate on phones too"), and in power Saver;
 * - while the tab is hidden, the window has been unfocused for 30 s, or there has been no
 *   input for 2 min (motion.ts useAttended); it goes on from the same point after.
 * A playing animated picture or video isn't blurred (blurring it would cost every frame);
 * its still frame is. A video is muted, loops, plays inline and has no controls.
 *
 * This component also keeps html[data-power] and html[data-blur] up to date (power.ts).
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useThemeStore } from '@/features/settings/theme'
import { type AppearanceAsset, assetUrl, useAsset } from './api'
import type { Background } from './apply'
import { BlurredImage } from './BlurredStill'
import { GradientCanvas } from './GradientCanvas'
import { pageColor, sceneFor } from './gradientDraw'
import { useAttended, usePageVisible, useStill } from './motion'
import { usePowerAttributes } from './power'
import { paintBlurred } from './stillDraw'
import { useBackgroundTone } from './tone'

export function AppBackground() {
  const background = useThemeStore((s) => s.background)
  const accent = useThemeStore((s) => s.accent)
  const glass = useThemeStore((s) => s.glass)
  const glass_blur = useThemeStore((s) => s.glass_blur)
  const power_mode = useThemeStore((s) => s.power_mode)
  const power = usePowerAttributes({ glass, glass_blur, power_mode })
  const asset = useAsset(background.kind === 'upload' ? background.asset_id : null)
  // A still frame by choice (reduced motion, phones) or to save power.
  const still = useStill(background) || power === 'saver'
  const visible = usePageVisible()
  const attended = useAttended()
  const moving = !still && visible && attended
  // Light or dark: the text on the background follows it (tone.ts, html[data-bg-tone]).
  useBackgroundTone(background, asset)

  // CSS pauses what is left of the decoration through this attribute.
  useEffect(() => {
    const root = document.documentElement
    if (visible) delete root.dataset.pageHidden
    else root.dataset.pageHidden = ''
  }, [visible])

  if (background.kind === 'none') return null
  if (background.kind === 'upload' && !asset) return null

  const style = { '--bg-dim': String(background.dim / 100) } as CSSProperties

  return (
    <div className="app-background" aria-hidden data-still={still || undefined} data-testid="app-background" style={style}>
      {background.kind === 'gradient' ? (
        <Gradient background={background} accent={accent} moving={moving} still={still} />
      ) : (
        <Media asset={asset!} background={background} still={still} playing={moving} />
      )}
      <div className="app-background-dim" />
    </div>
  )
}

/** Changes when the theme changes the page colour (<html>'s data-theme or its variables). */
function usePageColor(): string {
  const [color, setColor] = useState(pageColor)
  useEffect(() => {
    const observer = new MutationObserver(() => setColor(pageColor()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] })
    return () => observer.disconnect()
  }, [])
  return color
}

function Gradient({ background, accent, moving, still }: { background: Background; accent: string; moving: boolean; still: boolean }) {
  const bg = usePageColor()
  const { gradient, custom_gradient } = background
  const scene = useMemo(() => sceneFor({ gradient, custom_gradient }, accent, bg), [gradient, custom_gradient, accent, bg])
  return <GradientCanvas scene={scene} moving={moving} still={still} blur={background.blur} className="app-background-media" testId="app-gradient" />
}

const FIT: Record<Background['fit'], Pick<CSSProperties, 'backgroundSize' | 'backgroundRepeat'>> = {
  cover: { backgroundSize: 'cover', backgroundRepeat: 'no-repeat' },
  contain: { backgroundSize: 'contain', backgroundRepeat: 'no-repeat' },
  tile: { backgroundSize: 'auto', backgroundRepeat: 'repeat' },
}

function Media({ asset, background, still, playing }: { asset: AppearanceAsset; background: Background; still: boolean; playing: boolean }) {
  const { fit, blur } = background
  if (asset.media === 'video') return <Video asset={asset} fit={fit} blur={blur} playing={playing} />
  // An animated picture shows its first frame (made by the server) while it stands still.
  const animated = asset.media === 'animated'
  const showPoster = animated && (still || !playing) && !!asset.poster_url
  const src = showPoster ? assetUrl(asset.id, { poster: true }) : assetUrl(asset.id)
  // Blurred once into a canvas: a still picture, or an animated one's still frame. A
  // playing animated picture stays sharp.
  if (blur > 0 && (!animated || showPoster)) return <BlurredImage src={src} fit={fit} blur={blur} testId="app-background-image" />
  return (
    <div
      className="app-background-media"
      data-testid="app-background-image"
      // Our own address (an id from the server), never one from a model or a page.
      style={{ backgroundImage: `url("${src}")`, backgroundPosition: 'center', ...FIT[fit] }}
    />
  )
}

function Video({ asset, fit, blur, playing }: { asset: AppearanceAsset; fit: Background['fit']; blur: number; playing: boolean }) {
  const ref = useRef<HTMLVideoElement>(null)
  const still = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const video = ref.current
    if (!video) return
    if (playing) video.play().catch(() => undefined) // autoplay refused: the first frame stays
    else video.pause()
  }, [playing])
  // Paused with a blur: the frame it stopped on, blurred once into a canvas over it.
  const blurStill = !playing && blur > 0
  useEffect(() => {
    const video = ref.current
    const canvas = still.current
    if (!blurStill || !video || !canvas) return
    const paint = () => {
      if (video.readyState >= 2) paintBlurred(canvas, video, video.videoWidth, video.videoHeight, fit === 'tile' ? 'cover' : fit, blur)
    }
    paint()
    video.addEventListener('loadeddata', paint)
    video.addEventListener('seeked', paint)
    return () => {
      video.removeEventListener('loadeddata', paint)
      video.removeEventListener('seeked', paint)
    }
  }, [blurStill, fit, blur])
  return (
    <>
      <video
        ref={ref}
        className="app-background-media"
        data-testid="app-background-video"
        // "#t=0.1": browsers then show a frame even before (or without) playing.
        src={`${assetUrl(asset.id)}#t=0.1`}
        muted
        loop
        playsInline
        autoPlay={playing}
        preload="auto"
        disablePictureInPicture
        disableRemotePlayback
        tabIndex={-1}
        // A video can't tile: "tile" fills like "cover".
        style={{ objectFit: fit === 'contain' ? 'contain' : 'cover' }}
      />
      {blurStill && <canvas ref={still} aria-hidden className="app-background-media h-full w-full" />}
    </>
  )
}

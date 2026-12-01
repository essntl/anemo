/**
 * /capture: where the PWA's share target and its "New task" / "Capture" shortcuts land
 * (public/manifest.webmanifest). It opens the capture sheet with what was shared (a
 * title, text and a link, as the sharing app sent them) and goes on to Home underneath.
 */
import { useEffect } from 'react'
import { Navigate, useSearchParams } from 'react-router'
import { type CaptureKind, openCapture } from './captureStore'
import { sharedText } from './shared'

export function CapturePage() {
  const [params] = useSearchParams()
  useEffect(() => {
    const kind = params.get('kind')
    openCapture(sharedText(params), kind === 'event' || kind === 'note' ? (kind as CaptureKind) : 'task')
  }, [params])
  return <Navigate to="/home" replace />
}

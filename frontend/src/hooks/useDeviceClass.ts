import { useMediaQuery } from './useMediaQuery'

/**
 * The three shells of the app (docs/specs/28-cross-platform-navigation.md, implementation notes):
 *  - phone, below `md` (768px): a top bar and the tab bar along the bottom;
 *  - tablet, 768–1279px: the rail; the context panel beside the page from `lg` (1024px),
 *    below that a list → detail layout with the panel as a drawer;
 *  - desktop, from 1280px: the rail and the context panel side by side.
 * Touch rules go by `pointer: coarse`, not by width.
 */
export type DeviceClass = 'phone' | 'tablet' | 'desktop'

export const TABLET_QUERY = '(min-width: 768px)'
export const WIDE_QUERY = '(min-width: 1024px)'
export const DESKTOP_QUERY = '(min-width: 1280px)'

export interface DeviceInfo {
  device: DeviceClass
  /** 1024px and up: a context panel fits beside the page. */
  wide: boolean
}

/** Which shell this window gets; follows the window as it is resized. */
export function useDeviceClass(): DeviceInfo {
  const tablet = useMediaQuery(TABLET_QUERY)
  const wide = useMediaQuery(WIDE_QUERY)
  const desktop = useMediaQuery(DESKTOP_QUERY)
  return { device: desktop ? 'desktop' : tablet ? 'tablet' : 'phone', wide }
}

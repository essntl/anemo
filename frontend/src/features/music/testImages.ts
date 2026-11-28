/**
 * For tests: jsdom loads no pictures and has no canvas, so both are stood in for. Every
 * picture "loads" as what `of` paints for its address, or fails the way asked for.
 */
import { vi } from 'vitest'
import type { Picture } from './testPictures'

interface Options {
  width?: number
  height?: number
  /** `error`: it doesn't load; `tainted`: the canvas may not be read; `silence`: no answer. */
  failure?: 'error' | 'tainted' | 'silence'
}

export function stubPictures(of: (src: string) => Picture, options: Options = {}) {
  const requested: { src: string; crossOrigin: string | null; referrerPolicy: string }[] = []
  const drawn: [number, number][] = []
  let last = ''

  class FakeImage {
    crossOrigin: string | null = null
    referrerPolicy = ''
    naturalWidth = options.width ?? 48
    naturalHeight = options.height ?? 48
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    set src(src: string) {
      requested.push({ src, crossOrigin: this.crossOrigin, referrerPolicy: this.referrerPolicy })
      if (options.failure === 'silence') return
      setTimeout(() => {
        if (options.failure === 'error') return this.onerror?.()
        last = src
        this.onload?.()
      })
    }
  }
  vi.stubGlobal('Image', FakeImage)

  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
    drawImage: (_image: unknown, _x: number, _y: number, w: number, h: number) => drawn.push([w, h]),
    getImageData: () => {
      if (options.failure === 'tainted') throw new DOMException('Tainted canvas', 'SecurityError')
      return of(last)
    },
  })) as unknown as HTMLCanvasElement['getContext'])

  return { requested, drawn }
}

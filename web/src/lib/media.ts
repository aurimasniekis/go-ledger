import { useSyncExternalStore } from 'react'

/**
 * Whether a CSS media query matches now, following changes (a resized window, a rotated phone). Without matchMedia
 * (jsdom) it reads as matching, so a test sees the desktop layout unless it stubs matchMedia.
 */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      if (typeof window.matchMedia !== 'function') return () => {}
      const m = window.matchMedia(query)
      m.addEventListener('change', onChange)
      return () => m.removeEventListener('change', onChange)
    },
    () => (typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : true),
    () => true,
  )
}

/** The lg breakpoint (64rem): the rail, the desktop tables and the side panels start here. */
export const DESKTOP = '(min-width: 64rem)'

import { useSyncExternalStore } from 'react'
import { addAPIProvider } from '@iconify/react'

// Icons come from Iconify's public host only (ADR-0121). The component's built-in further hosts are taken out: the page's
// Content-Security-Policy allows this one, and only while the icons are on.
export const ICON_HOST = 'https://api.iconify.design'
addAPIProvider('', { resources: [ICON_HOST] })

// Off until /me has said that they are on: before that nothing is asked of the host.
let on = false
const listeners = new Set<() => void>()

/** Turns the icons on or off for the page. Off, nothing is asked of the icon host and marks show letters. */
export function setIconsOn(next: boolean) {
  if (next === on) return
  on = next
  for (const tell of listeners) tell()
}

export const useIconsOn = () =>
  useSyncExternalStore(
    (tell) => {
      listeners.add(tell)
      return () => listeners.delete(tell)
    },
    () => on,
  )

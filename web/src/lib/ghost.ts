import { useSyncExternalStore } from 'react'

// Ghost mode (decision C-UI-GHOST-1): every amount and account number on the screen is replaced by the same dots, so that
// Ledger can be shown to other people. Client-only, off by default, kept in this browser like the theme (lib/theme.ts).
// It changes what is drawn, not what is loaded: it is not a security feature.
//
// The first render already reads it, so nothing is shown before it holds after a reload: theme-init.js has no part in it,
// because no amount is in the document before the app has started. The masking itself is in lib/format.ts.
const KEY = 'ledger.ghost'

/** Holds the choice for this page load where storage cannot (blocked or full). */
let unstored: boolean | undefined

export function ghostOn(): boolean {
  if (unstored !== undefined) return unstored
  try {
    return localStorage.getItem(KEY) === 'on'
  } catch {
    return false
  }
}

const listeners = new Set<() => void>()

export function setGhost(on: boolean) {
  unstored = undefined
  try {
    if (on) localStorage.setItem(KEY, 'on')
    else localStorage.removeItem(KEY)
  } catch {
    unstored = on
  }
  listeners.forEach((l) => l())
}

const subscribe = (fn: () => void) => {
  listeners.add(fn)
  // Another tab of this browser changed it; a page the browser kept for Back did not hear of it.
  window.addEventListener('storage', fn)
  window.addEventListener('pageshow', fn)
  return () => {
    listeners.delete(fn)
    window.removeEventListener('storage', fn)
    window.removeEventListener('pageshow', fn)
  }
}

/** Whether amounts are hidden, as React state. */
export const useGhost = () => useSyncExternalStore(subscribe, ghostOn, () => false)

// What an amount field really holds while it shows dots, for code that reads fields from the page (lib/session-end). It is
// kept beside the page, not in an attribute.
const held = new WeakMap<Element, string>()
export const holdValue = (el: Element, value: string | undefined) => void (value === undefined ? held.delete(el) : held.set(el, value))
export const heldValue = (el: Element) => held.get(el)

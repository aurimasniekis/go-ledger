import { createContext, useContext } from 'react'

/**
 * Where a page's header lets the shell put its tools (spec v2 3.1, 3.2): on desktop the search field, FreshnessPill,
 * theme toggle and avatar sit on the title's row; on a phone the avatar stays there and the compact pill gets its own
 * line under the description. A page without a PageHeader gets the tools in a row above the page instead.
 */
export interface HeaderSlots {
  setTools: (el: HTMLElement | null) => void
  setPill: (el: HTMLElement | null) => void
}
export const HeaderSlotsContext = createContext<HeaderSlots | null>(null)

export function useHeaderSlots(): HeaderSlots | null {
  return useContext(HeaderSlotsContext)
}

import { createContext, useContext, useLayoutEffect, useRef } from 'react'
import { cn } from '@/lib/utils'

/**
 * Where a page lets the shell put what belongs under its title (spec v2 3.2, C-UI-S2B-2): the compact FreshnessPill on a
 * phone (after the h1 and description, never before them) and the area's pages row (AreaNav) on every width. The
 * search field, desktop pill, theme toggle and avatar are not here: they live in the shell's top bar on every page.
 * A page renders <AfterTitle /> once, right after its title and description; until one is shown (a page still loading
 * its permissions) the shell puts the same things at the top of the page instead.
 */
export interface ShellSlots {
  /** Called with the slot's element when it mounts and null-safe on unmount: only the current element is cleared. */
  register: (el: HTMLElement) => () => void
}
export const ShellSlotsContext = createContext<ShellSlots | null>(null)

// On a desktop the compact pill is hidden, so a slot shows only when it holds the pages row or the permissions line.
// Shared by the page's slot and the shell's own.
export const SLOT_ON_DESKTOP = 'lg:[&:not(:has(>nav,>[data-me-unread]))]:hidden'

/** The slot under a page's title. Outside the shell (tests, the /design samples) it renders nothing. */
export function AfterTitle() {
  const slots = useContext(ShellSlotsContext)
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!slots || !ref.current) return
    return slots.register(ref.current)
  }, [slots])
  if (!slots) return null
  // At least 12rem wide (or the column), so beside the floated avatar it moves under it rather than squeeze the pill.
  return <div ref={ref} data-shell-after-title className={cn('flex min-w-[min(12rem,100%)] flex-col items-start gap-3 empty:hidden', SLOT_ON_DESKTOP)} />
}

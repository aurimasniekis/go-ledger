import { useEffect, useId, useLayoutEffect, useRef } from 'react'
import { TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { addNoticePlace, signInFromHeldPage, useSessionEnd, type Removed, type Unsaved } from '@/lib/session-end'
import { cn } from '@/lib/utils'

/** What the server has stored for each at the moment it is taken off the screen decides what the person has to do. */
const REMOVED: Record<Removed, string> = {
  token: 'The new token was taken off the screen and cannot be shown again. After you sign in, revoke it and create a new one.',
  // The codes replaced any earlier ones when the server made them.
  'recovery-codes': 'The new recovery codes were taken off the screen and cannot be shown again. Older codes no longer work. After you sign in, generate new ones.',
  // A key that was not confirmed changes nothing, and starting again replaces it.
  'setup-key': 'The setup key was taken off the screen. Two-factor sign-in has not changed. After you sign in, start the setup again.',
}

const UNSAVED: Record<Unsaved, string> = {
  typed: 'Your changes on this page were not saved.',
  sent: 'Your changes on this page are not confirmed as saved.',
  both: 'Some changes on this page were not saved, others are not confirmed as saved.',
}

/** Each name once, with how many of it where there are several. */
const listed = (names: readonly string[]) =>
  [...new Set(names)].map((n) => { const count = names.filter((x) => x === n).length; return count > 1 ? `${n} (${count} times)` : n }).join('; ')

/**
 * The notice on a page kept after its session ended (ADR-0036). The page and every dialog have a place for it, and it
 * shows in the one mounted last, so no dialog lies over it or keeps the focus from it. It cannot be closed.
 */
export function SessionEndedNotice({ className }: { className?: string }) {
  const id = useId()
  const end = useSessionEnd()
  useLayoutEffect(() => addNoticePlace(id), [id])
  const shown = end.held && end.top === id
  const ref = useRef<HTMLDivElement>(null)
  // From lg the page's notice sticks to the top, so someone who has scrolled keeps their place: the page is moved down
  // by what was put in above it, before it is painted. The browser's own anchoring does not do it for us here, and is
  // off so that it can never do it twice.
  useLayoutEffect(() => {
    const el = ref.current
    if (!shown || !el || el.closest('[role="dialog"], [role="alertdialog"]') || !window.matchMedia?.('(min-width: 64rem)').matches) return
    const root = document.documentElement
    root.style.overflowAnchor = 'none'
    const next = el.nextElementSibling
    // A list that keeps the pressed card in place (lib/keep-place.ts) makes up for the notice itself.
    if (window.scrollY > 0 && next && !('keepsPlace' in root.dataset)) {
      // Measured with and without it: it also goes below the top bar, so it pushes by more than its own height.
      const top = () => next.getBoundingClientRect().top
      const withIt = top()
      el.style.display = 'none'
      const without = top()
      el.style.display = ''
      window.scrollBy(0, withIt - without)
    }
    return () => void root.style.removeProperty('overflow-anchor')
  }, [shown])
  useEffect(() => {
    if (!shown) return
    // After a question that was open has closed and given focus back to its field.
    const t = setTimeout(() => {
      const el = ref.current
      if (!el) return
      el.focus({ preventScroll: true })
      // From lg the page's notice stays in view by itself, and scrolling to it would undo the place kept above. A dialog
      // scrolls its own content; below lg the notice's top is brought in.
      const wide = window.matchMedia?.('(min-width: 64rem)').matches
      if (!wide) el.scrollIntoView?.({ block: 'start' })
      else if (el.closest('[role="dialog"], [role="alertdialog"]')) el.scrollIntoView?.({ block: 'nearest' })
    }, 50)
    // How much of the top of the page the notice takes while it sticks there (index.css keeps other things clear).
    const root = document.documentElement
    const measure = () => root.style.setProperty('--held-top', (ref.current?.offsetHeight ?? 0) + 8 + 'px')
    measure()
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    if (ref.current) sizes?.observe(ref.current)
    return () => {
      clearTimeout(t)
      sizes?.disconnect()
      root.style.removeProperty('--held-top')
    }
  }, [shown])
  if (!shown) return null
  return (
    <div
      ref={ref}
      role="alert"
      tabIndex={-1}
      data-session-ended
      className={cn(
        '@container flex shrink-0 scroll-mt-2 flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border-2 border-warning bg-warning-bg p-3 text-sm text-warning shadow-card [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        className,
      )}
    >
      <div className="min-w-[min(20rem,100%)] flex-1 space-y-1">
        {/* The icon is in the line, so at large text on a narrow screen the heading wraps under it. */}
        <p className="font-semibold">
          <TriangleAlert aria-hidden className="mr-2 inline size-4 align-[-0.125rem]" />
          Your session ended
        </p>
        {end.unsaved && <p>{UNSAVED[end.unsaved]} Copy what you need before you sign in again.</p>}
        {end.notSaved.length > 0 && <p>Was waiting to be sent, and is not saved: {listed(end.notSaved)}.</p>}
        {end.notKnown.length > 0 && <p>Was waiting to be sent, and Ledger does not know if it was saved: {listed(end.notKnown)}. Check after you sign in.</p>}
        {end.sent && <p>{end.sent}</p>}
        {end.cleared && <p>Passwords and codes you typed were cleared.</p>}
        {end.removed && <p>{REMOVED[end.removed]}</p>}
      </div>
      {/* Below lg a notice taller than the screen (large text) keeps its button in view, above the tab bar; a dialog has
          none. The button then stands on a solid strip across the notice, as a sheet's footer does, so the words scroll
          behind the strip and never show through or beside the button. The line over it is only for very large text. */}
      <div data-notice-action className="max-lg:sticky max-lg:z-10 max-lg:bottom-[calc(3.5rem+env(safe-area-inset-bottom))] max-lg:-mx-3 max-lg:-mb-3 max-lg:w-[calc(100%+1.5rem)] max-lg:rounded-b-[calc(var(--radius-tile)-2px)] max-lg:bg-warning-bg max-lg:px-3 max-lg:pb-3 max-lg:[[role$=dialog]_&]:bottom-0 @max-[14rem]:border-t @max-[14rem]:border-warning @max-[14rem]:pt-3">
        <Button type="button" className="max-sm:px-2 @max-[14rem]:w-full" onClick={signInFromHeldPage}>
          Sign in again
        </Button>
      </div>
    </div>
  )
}

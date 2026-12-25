import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { useBlocker } from '@tanstack/react-router'
import { leavingAsTold } from '@/lib/oidc'
import { pageGone } from '@/lib/page-person'
import { guardSpot } from '@/lib/press-guard'
import { kindOfUnsaved, saveStateOf, type SheetState, type TrackedSave } from '@/lib/saves'
import { sessionEnd, useReportUnsaved, useSessionEnd, type Unsaved } from '@/lib/session-end'
import { useToast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/dialog'

/**
 * Asks before unsaved changes are dropped (ADR-0108, ADR-0118): a dialog when the person follows a link, goes Back or
 * signs out (`askBeforeLeaving`), and the browser's own prompt on reload or close. Every form that is part of a page
 * uses it; a form in a Sheet uses useCloseGuard below. Staying is the safe choice: it has the primary fill (here and in
 * the question below), focus starts on it, and Escape means it. The sign-in page is let through: when a session ends
 * there is nothing left to save to. The browser's prompt also stays away for the one departure to the identity provider
 * that the page has just explained (goToAsTold); a link followed after that asks as usual. A navigation the form makes
 * itself once it is done passes `ignoreBlocker`.
 *
 * `kind` says what became of what is unsaved: after a save that was sent and has no answer, nothing says that it is
 * lost (ADR-0116). `drop` drops a save that still waits for the network, so that leaving never sends it later.
 */
export function useLeaveGuard(unsaved: boolean, kind?: () => Unsaved, drop?: () => void) {
  // Read when asked, not from the last effect of useBlocker: a Back right after a keystroke is asked about too.
  const self = useRef<Guard>({ unsaved, kind, drop, ask: () => {} })
  useLayoutEffect(() => {
    Object.assign(self.current, { unsaved, kind, drop })
  })
  const shouldBlockFn = useCallback(
    ({ current, next }: { current: Place; next: Place }) =>
      self.current.unsaved && !agreed && !sessionEnd().over && leavesForm(current, next) && next.pathname !== '/sign-in',
    [],
  )
  const enableBeforeUnload = useCallback(() => self.current.unsaved && !leavingAsTold() && !pageGone(), [])
  const blocker = useBlocker({ shouldBlockFn, enableBeforeUnload, withResolver: true })
  const leaving = useRef(false)
  useReportUnsaved(unsaved, kind)
  // Something other than a navigation that is about to leave the page: signing out.
  const [other, setOther] = useState<Other | null>(null)
  // Where focus goes when the person stays: kept here, since the question is gone by the time it closes.
  const stay = useRef<() => void>(undefined)
  useEffect(() => {
    self.current.ask = (o) => {
      stay.current = o.stay
      setOther(o)
    }
    guards.add(self)
    return () => void guards.delete(self)
  }, [])
  // Once the session is over, or nothing is unsaved any more, there is nothing to ask: a question already open goes, so
  // it does not lie over the notice, and does not stay half done.
  const { over } = useSessionEnd()
  const { status, reset } = blocker
  const moot = over || !unsaved
  if (moot && other) setOther(null)
  useEffect(() => {
    if (moot && status === 'blocked') reset?.()
  }, [moot, status, reset])
  const release = useRef(reset)
  useEffect(() => {
    release.current = reset
  })
  useEffect(() => () => release.current?.(), [])
  const open = !moot && (status === 'blocked' || other !== null)
  const words = open && [...guards].some((g) => g.current.unsaved && g.current.kind && g.current.kind() !== 'typed') ? SENT : TYPED
  return (
    <AlertDialog
      open={open}
      onOpenChange={(o) => {
        if (o || leaving.current) return
        setOther(null)
        reset?.()
      }}
    >
      <AlertDialogContent
        title={words.title}
        description={<span aria-live="polite">{words.text}</span>}
        onCloseAutoFocus={(e) => {
          // After leaving, focus belongs to the new page's title.
          if (leaving.current) e.preventDefault()
          else if (stay.current) {
            e.preventDefault()
            stay.current()
          }
          stay.current = undefined
          leaving.current = false
        }}
      >
        <div className="flex flex-wrap justify-end gap-2">
          <AlertDialogCancel asChild>
            <Button>Stay</Button>
          </AlertDialogCancel>
          <Button
            variant="outline"
            onClick={() => {
              leaving.current = true
              if (other) {
                // The person stays on the page: the forms go now, and focus returns to what was pressed.
                if (other.within) {
                  leaving.current = false
                  guards.forEach((g) => g.current.unsaved && g.current.drop?.())
                }
                setOther(null)
                other.go()
                return
              }
              // The other forms of the page were answered for too.
              agreed = true
              setTimeout(() => (agreed = false))
              guards.forEach((g) => g.current.unsaved && g.current.drop?.())
              blocker.proceed?.()
            }}
          >
            {words.leave}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}

type Guard = { unsaved: boolean; kind?: () => Unsaved; drop?: () => void; ask: (other: Other) => void }
type Other = { go: () => void; stay: () => void; within?: boolean }
/** The page's mounted guards. */
const guards = new Set<RefObject<Guard>>()
/** The person has just agreed to leave: a second form of the page does not ask again about the same departure. */
let agreed = false

const TYPED = { title: 'Leave without saving?', text: 'Your unsaved changes on this page will be lost.', leave: 'Leave without saving' }
const SENT = {
  title: 'Leave this page?',
  text: 'A change you sent from this page is not confirmed, so it may be saved: check it. Leaving does not take it back, and what you did not send is lost.',
  leave: 'Leave anyway',
}

/**
 * For leaving that is no navigation the router can hold back (signing out, another view of the same page): runs `go` at
 * once when no form of the page has unsaved changes, and else asks first. Returns whether it asked; `stay` then puts
 * focus back. `within` says that the person stays on the page: leaving drops the saves that wait, and `stay` follows too.
 */
export function askBeforeLeaving(go: () => void, stay: () => void, within?: boolean): boolean {
  const guard = [...guards].find((g) => g.current.unsaved)
  if (guard) guard.current.ask({ go, stay, within })
  else go()
  return !!guard
}

/** Another page. On the matches page the view is in the search, and another view takes the forms away too. */
const leavesForm = (current: Place, next: Place) => next.pathname !== current.pathname || (current.pathname === '/matches' && !samePlace(current, next))

type Place = { pathname: string; search: unknown }
const samePlace = (a: Place, b: Place) => a.pathname === b.pathname && JSON.stringify(a.search) === JSON.stringify(b.search)

/** What closing the Sheet would do now: 'unsaved' loses what was typed, the others are about a save under way (lib/saves). */
type Closing = 'unsaved' | Exclude<SheetState, 'idle'>
/** A new try behind a first one that may be saved: closing drops only the new one. A form's own words about the first one follow RETRY. */
const RETRY = 'Your new try is not sent: closing drops it. '
/** The same with two different saves. */
const OTHER = 'Another change is not sent: closing drops it. '
const TEXT: Record<Closing, { title: string; text: string; keep: string; close: string }> = {
  unsaved: { title: 'Close without saving?', text: 'What you changed in this form will be lost.', keep: 'Keep editing', close: 'Close without saving' },
  waiting: {
    title: 'Close without saving?',
    text: 'Your change is not saved yet: it waits for the network. If you close, it is dropped and never sent.',
    keep: 'Keep waiting',
    close: 'Close without saving',
  },
  sent: {
    title: 'Close this form?',
    text: 'Your change was sent and may be saved. Closing does not take it back. Ledger will tell you the result.',
    keep: 'Keep open',
    close: 'Close anyway',
  },
  unanswered: {
    title: 'Close this form?',
    text: 'Ledger did not confirm your change, so it may be saved. Check before you send it again.',
    keep: 'Keep open',
    close: 'Close anyway',
  },
  retrying: {
    title: 'Close this form?',
    text: RETRY + 'The first one may be saved: check it.',
    keep: 'Keep waiting',
    close: 'Close anyway',
  },
  mixed: {
    title: 'Close this form?',
    text: OTHER + 'Ledger did not confirm an earlier one, so it may be saved: check it.',
    keep: 'Keep waiting',
    close: 'Close anyway',
  },
}

/**
 * The same question for a form in a Sheet (ADR-0109): it asks when the person closes the Sheet (its close button, Escape,
 * a click outside) or leaves the place it is open in, Back and another segment of the page included; the browser's own
 * prompt does it on reload or close. `request` closes at once when nothing is unsaved and no save is under way.
 * Focus starts on Keep editing, Escape means the same, and `onKeep` puts focus back where the person was typing. Cancel
 * is the explicit choice, so `cancel` asks only about a save under way. The sign-in page and a departure that was
 * explained pass, as above. `losing` says what closing loses when that is not only what the person changed.
 *
 * The question says what is true of the save (ADR-0116): one that still waits is dropped and never sent, one that was
 * sent goes on and a notice gives its result. When that changes under the open question, so do its words.
 */
export function useCloseGuard({ unsaved, saves, losing, onClose, onKeep }: { unsaved: boolean; saves: readonly TrackedSave[]; losing?: string; onClose: () => void; onKeep: () => void }) {
  const toast = useToast()
  const [asking, setAsking] = useState(false)
  const subscribe = useCallback(
    (fn: () => void) => {
      const stops = saves.map((s) => s.subscribe(fn))
      return () => stops.forEach((stop) => stop())
    },
    [saves],
  )
  const live = useCallback((): Closing | null => {
    const s = saveStateOf(saves)
    return s !== 'idle' ? s : unsaved ? 'unsaved' : null
  }, [saves, unsaved])
  const closing = useSyncExternalStore(subscribe, live)
  const shouldBlockFn = useCallback(({ current, next }: { current: Place; next: Place }) => live() !== null && !sessionEnd().over && !samePlace(current, next) && next.pathname !== '/sign-in', [live])
  const enableBeforeUnload = useCallback(() => live() !== null && !leavingAsTold() && !pageGone(), [live])
  const blocker = useBlocker({ shouldBlockFn, enableBeforeUnload, withResolver: true })
  const { status, reset, proceed } = blocker
  // A save that finishes under the question closes the Sheet: the navigation it held back must not stay half done.
  const release = useRef(reset)
  useEffect(() => {
    release.current = reset
  })
  useEffect(() => () => release.current?.(), [])
  const keep = () => {
    setAsking(false)
    reset?.()
  }
  useReportUnsaved(unsaved || closing === 'waiting' || closing === 'retrying' || closing === 'mixed', () => kindOfUnsaved(saves))
  const { over } = useSessionEnd()
  // Nothing left to ask: the session is over, or the save finished in a Sheet that stays open.
  const settled = over || closing === null
  if (settled && asking) setAsking(false)
  useEffect(() => {
    if (settled && status === 'blocked') reset?.()
  }, [settled, status, reset])
  const asks = closing ?? 'unsaved'
  const words = TEXT[asks]
  const about = saves.find((s) => (asks === 'mixed' ? ['unanswered', 'retrying'].includes(s.now()) : s.now() === asks))?.asks
  const first = (asks === 'retrying' || asks === 'mixed') && about ? (asks === 'mixed' ? OTHER : RETRY) + about.unanswered : undefined
  const own = asks === 'sent' || asks === 'unanswered' ? about?.[asks] : asks === 'unsaved' ? losing : first
  return {
    request: () => {
      // A kept page stays as it is (lib/session-end).
      if (over) return
      if (live()) setAsking(true)
      else onClose()
    },
    /** For Cancel: `then` runs at once, unless a save is under way. */
    cancel: (then: () => void = onClose) => {
      if (saveStateOf(saves) === 'idle') then()
      else setAsking(true)
    },
    question: (
      <AlertDialog open={!settled && (asking || status === 'blocked')} onOpenChange={(o) => !o && keep()}>
        <AlertDialogContent
          title={words.title}
          description={<span aria-live="polite">{own ?? words.text}</span>}
          onCloseAutoFocus={(e) => {
            // After closing for good the Sheet is gone too, and gives focus back to what opened it.
            e.preventDefault()
            onKeep()
          }}
        >
          <Choices
            asks={asks}
            onClose={() => {
              // The save went out, or was answered, since these words were drawn: they are drawn again before anything is decided.
              if (live() !== asks) return
              if (asks === 'waiting') saves.forEach((s) => s.drop())
              else if (asks !== 'unsaved') saves.forEach((s) => s.letGo(toast))
              proceed?.()
              onClose()
            }}
          />
        </AlertDialogContent>
      </AlertDialog>
    ),
  }
}

/** The two buttons. When the words above them change, a press already on its way to "Close" was meant for the old ones: it does nothing. */
function Choices({ asks, onClose }: { asks: Closing; onClose: () => void }) {
  const keep = useRef<HTMLButtonElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const drawn = useRef<{ asks: Closing; box: DOMRect } | null>(null)
  useLayoutEffect(() => {
    const box = close.current?.getBoundingClientRect()
    if (!box) return
    if (drawn.current && drawn.current.asks !== asks) {
      guardSpot(drawn.current.box)
      guardSpot(box)
      keep.current?.focus()
    }
    drawn.current = { asks, box }
  })
  return (
    // Stuck to the bottom of a dialog that scrolls (320 px at 200 % text, the longest words): both stay whole.
    <div className="sticky bottom-[calc(-1*min(1.25rem,5vw))] -mt-2 -mb-[min(1.25rem,5vw)] flex flex-wrap justify-end gap-2 bg-surface-raised pt-2 pb-[min(1.25rem,5vw)]">
      <AlertDialogCancel asChild>
        <Button ref={keep}>{TEXT[asks].keep}</Button>
      </AlertDialogCancel>
      <Button ref={close} variant="outline" onClick={onClose}>
        {TEXT[asks].close}
      </Button>
    </div>
  )
}

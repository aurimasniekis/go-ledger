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
 *
 * One way out asks one question, also with a Sheet or Dialog open over the page (`askerOf`).
 */
export function useLeaveGuard(unsaved: boolean, kind?: () => Unsaved, drop?: () => void) {
  // Read when asked, not from the last effect of useBlocker: a Back right after a keystroke is asked about too.
  const self = useRef<Guard>({ over: false, unsaved: () => unsaved, leaves: leavesForm, kind: () => kind?.() ?? 'typed', give: () => drop?.() })
  useLayoutEffect(() => {
    Object.assign(self.current, { unsaved: () => unsaved, kind: () => kind?.() ?? 'typed', give: () => drop?.() })
    guardsChanged()
  })
  const shouldBlockFn = useCallback((to: Departure) => asksAbout(self, to), [])
  const enableBeforeUnload = useCallback(() => self.current.unsaved() && !leavingAsTold() && !pageGone(), [])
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
    return register(self)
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
  const to = departureOf(blocker)
  const words = TEXT[useSyncExternalStore(onGuards, () => pageWords(open ? holding(to) : []))]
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
            <Button>{words.keep}</Button>
          </AlertDialogCancel>
          <Button
            variant="outline"
            onClick={() => {
              leaving.current = true
              if (other) {
                // The person stays on the page: the forms go now, and focus returns to what was pressed.
                if (other.within) {
                  leaving.current = false
                  holding().forEach((g) => g.current.give())
                }
                setOther(null)
                other.go()
                return
              }
              leaveAll(holding(to), blocker.proceed)
            }}
          >
            {words.close}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** A form that asks before it is dropped: part of the page, or in a Sheet or Dialog over it. */
interface Guard {
  /** In a Sheet or Dialog, which lies over the page and has the focus. */
  over: boolean
  unsaved: () => boolean
  /** Whether a navigation takes the form away. */
  leaves: (current: Place, next: Place) => boolean
  kind: () => Unsaved
  /** The person agreed to lose it: what waits is dropped, what was sent is let go. */
  give: () => void
  /** Asks about something that is no navigation (askBeforeLeaving). */
  ask?: (other: Other) => void
}
type Other = { go: () => void; stay: () => void; within?: boolean }
type Departure = { current: Place; next: Place }

/** Every mounted guard, those of the page and those of a Sheet or Dialog, in the order they were mounted. */
const guards = new Set<RefObject<Guard>>()
const watching = new Set<() => void>()
/** What a guard holds may have changed: an open question looks at its words again. */
const guardsChanged = () => watching.forEach((fn) => fn())
const onGuards = (fn: () => void) => {
  watching.add(fn)
  return () => void watching.delete(fn)
}
function register(guard: RefObject<Guard>) {
  guards.add(guard)
  guardsChanged()
  return () => {
    guards.delete(guard)
    guardsChanged()
  }
}
/** The person has just agreed to leave: no other form asks again about the same departure. */
let agreed = false

/** The guards with something to lose: all of them, or those whose form a navigation takes away. */
const holding = (to?: Departure) => [...guards].filter((g) => g.current.unsaved() && (!to || g.current.leaves(to.current, to.next)))
/**
 * The one guard that asks about a navigation, for everything it drops. A Sheet or Dialog goes before the page, the last
 * one opened first: it has the focus, and staying gives that back to its field.
 */
const askerOf = (to: Departure) => {
  const all = holding(to)
  return all.findLast((g) => g.current.over) ?? all[0]
}
const asksAbout = (guard: RefObject<Guard>, to: Departure) => !agreed && !sessionEnd().over && to.next.pathname !== '/sign-in' && askerOf(to) === guard
/** The navigation that a question holds back. */
const departureOf = (b: { status: string; current?: Place; next?: Place }): Departure | undefined => (b.status === 'blocked' && b.current && b.next ? { current: b.current, next: b.next } : undefined)
/** The page's words cover whatever is on it, a Sheet or Dialog over it included. */
const pageWords = (held: RefObject<Guard>[]) => (held.some((g) => g.current.kind() !== 'typed') ? 'pageSent' : 'page')
/** The answer was given for all of `held`. */
function leaveAll(held: RefObject<Guard>[], proceed?: () => void) {
  agreed = true
  setTimeout(() => (agreed = false))
  proceed?.()
  held.forEach((g) => g.current.give())
}

/**
 * For leaving that is no navigation the router can hold back (signing out, another view of the same page): runs `go` at
 * once when no form of the page has unsaved changes, and else asks first. Returns whether it asked; `stay` then puts
 * focus back. `within` says that the person stays on the page: leaving drops the saves that wait, and `stay` follows too.
 */
export function askBeforeLeaving(go: () => void, stay: () => void, within?: boolean): boolean {
  // Only the page's own: a Sheet or Dialog over it keeps the person from pressing what calls this.
  const ask = holding().find((g) => g.current.ask)?.current.ask
  if (ask) ask({ go, stay, within })
  else go()
  return !!ask
}

/** Another page. On the matches page the view is in the search, and another view takes the forms away too. */
const leavesForm = (current: Place, next: Place) => next.pathname !== current.pathname || (current.pathname === '/matches' && !samePlace(current, next))

type Place = { pathname: string; search: unknown }
/** The same page and view. The # part is not compared: following it leaves nothing. */
export const samePlace = (a: Place, b: Place) => a.pathname === b.pathname && JSON.stringify(a.search) === JSON.stringify(b.search)

/** What closing the Sheet would do now: 'unsaved' loses what was typed, the others are about a save under way (lib/saves). */
type Closing = 'unsaved' | Exclude<SheetState, 'idle'>
/** What a question is about: the Sheet alone, or the page with everything on it. */
type Asks = Closing | 'page' | 'pageSent'
/** A new try behind a first one that may be saved: closing drops only the new one. A form's own words about the first one follow RETRY. */
const RETRY = 'Your new try is not sent: closing drops it. '
/** The same with two different saves. */
const OTHER = 'Another change is not sent: closing drops it. '
const TEXT: Record<Asks, { title: string; text: string; keep: string; close: string }> = {
  page: { title: 'Leave without saving?', text: 'Your unsaved changes on this page will be lost.', keep: 'Stay', close: 'Leave without saving' },
  pageSent: {
    title: 'Leave this page?',
    text: 'A change you sent from this page is not confirmed, so it may be saved: check it. Leaving does not take it back, and what you did not send is lost.',
    keep: 'Stay',
    close: 'Leave anyway',
  },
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
 *
 * When leaving also drops something on the page behind, this question is the only one: it has the page's words, and its
 * answer counts for both. Closing the Sheet alone never asks about the page.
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
  // Closes the Sheet for good.
  const give = () => {
    const s = saveStateOf(saves)
    if (s === 'waiting') saves.forEach((x) => x.drop())
    else if (s !== 'idle') saves.forEach((x) => x.letGo(toast))
    onClose()
  }
  const self = useRef<Guard>({ over: true, unsaved: () => live() !== null, leaves: (current, next) => !samePlace(current, next), kind: () => kindOfUnsaved(saves), give })
  useLayoutEffect(() => {
    Object.assign(self.current, { unsaved: () => live() !== null, kind: () => kindOfUnsaved(saves), give })
    guardsChanged()
  })
  useEffect(() => register(self), [])
  const shouldBlockFn = useCallback((to: Departure) => asksAbout(self, to), [])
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
  const to = departureOf(blocker)
  const now = (): Asks => {
    const held = to ? holding(to) : []
    return held.some((g) => g !== self) ? pageWords(held) : (live() ?? 'unsaved')
  }
  const latest = useSyncExternalStore(onGuards, now)
  const open = !settled && (asking || status === 'blocked')
  // A question that is closing keeps its words: new ones under it would count as a change, and the press guard would
  // then swallow a press on the next question, which comes up in the same spot.
  const [asks, setAsks] = useState(latest)
  if (open && asks !== latest) setAsks(latest)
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
      <AlertDialog open={open} onOpenChange={(o) => !o && keep()}>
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
              if (now() !== asks) return guardsChanged()
              if (to) leaveAll(holding(to), proceed)
              else give()
            }}
          />
        </AlertDialogContent>
      </AlertDialog>
    ),
  }
}

/** The two buttons. When the words above them change, a press already on its way to "Close" was meant for the old ones: it does nothing. */
function Choices({ asks, onClose }: { asks: Asks; onClose: () => void }) {
  const keep = useRef<HTMLButtonElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const drawn = useRef<{ asks: Asks; box: DOMRect } | null>(null)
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

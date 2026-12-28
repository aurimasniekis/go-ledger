import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Toast as T } from 'radix-ui'
import { CircleCheck, Info, OctagonX, RotateCw, Undo2, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { TextWithAmounts } from '@/components/formatted'
import { Button } from '@/components/ui/button'
import { guardSpot } from '@/lib/press-guard'
import { onSessionLeft } from '@/lib/session-end'
import { onUndoEnded } from '@/lib/undo-window'
import { MAY_BE_SAVED, mayBeSaved } from '@/lib/saves'

export interface ToastInput {
  /** What happened, in a few words ("Marked Rent as paid"); text, or text with a nowrap date. */
  title: ReactNode
  /** Plain text, or text with a <DateText> so an ISO date never breaks at its hyphen. */
  description?: ReactNode
  /** 'error' for a failure, 'info' where nothing was done or changed; the icon and words say so, never the colour alone. */
  tone?: 'success' | 'error' | 'info'
  /**
   * Reverses what was just done. The toast shows an Undo button; Undo is also reachable by keyboard (F8 moves focus
   * to the notifications). The reversal goes through the same audited path as any other change.
   */
  undo?: () => void | Promise<void>
  /** Until when Undo works, in words. Shown after the description only while the toast offers its Undo, so a refused Undo never stands under a sentence that promises it. */
  undoNote?: string
  /** Further answers to the notice ("Only this one"), under its words. The toast closes when one has worked and says so when it has not. */
  actions?: { label: string; run: () => void | Promise<void>; primary?: boolean }[]
  /** What ends this Undo (lib/undo-window): the toast closes then, rather than offer an Undo that would be refused. */
  undoEnds?: string[]
  /** The Undo button's word where it says more than "Undo" ("Undo both"), so it reads as the page's own button does. */
  undoLabel?: string
  /** What makes a notice without an action out of date (lib/undo-window): "Undone: …" goes when the next decision is saved. */
  staleOn?: string[]
  /**
   * For a failed save: tries again. A toast with Retry stays until it is dismissed (spec v2 2.4), so the failure cannot
   * time out unseen. Keep the failure on the page as well where the user has to act.
   */
  retry?: () => void | Promise<void>
  /** Milliseconds before it closes; paused while hovered or focused. Default 8 s with Undo, 5 s without, never with Retry. STICKY: until it is dismissed. */
  duration?: number
  /**
   * For screen readers, another way to undo when the toast is out of reach (Radix announces it with the toast).
   * Default: how to reach the toast with F8.
   */
  undoHint?: string
}

interface Item extends ToastInput {
  id: number
  open: boolean
  /** Its own Undo is running: what that ends must not close this toast before it has said how it went. */
  undoing?: boolean
  /** Set when its own Undo or Retry failed: the toast now says so under its title and is never evicted. */
  failed?: { title: string; description: string }
}

type Show = (t: ToastInput) => void
type Update = (id: number, patch: Partial<Pick<Item, 'undo' | 'undoing' | 'failed'>>) => void

/**
 * At most three toasts on screen; the oldest goes first. A failed save (a toast with Retry) and a toast whose Undo or
 * Retry failed are never evicted: they stay until dismissed, so only the others make room, and with several open
 * failures the stack may hold more than three.
 */
export function capToasts<T extends { open: boolean; retry?: unknown; failed?: unknown; duration?: number }>(all: T[], added: T, max = 3): T[] {
  const open = all.filter((i) => i.open)
  const sticky = (i: T) => !!i.retry || !!i.failed || i.duration === STICKY
  const room = Math.max(0, max - 1 - open.filter(sticky).length)
  const evictable = open.filter((i) => !sticky(i))
  const keep = new Set(room ? evictable.slice(-room) : [])
  return [...open.filter((i) => sticky(i) || keep.has(i)), added]
}
const ToastContext = createContext<Show>(() => {})

/**
 * Thrown by an undo the server refused for good (its window closed, a decision was made since): the toast says why in the
 * error's own words and drops its Undo, since trying again cannot work. Any other error keeps the Undo for another try.
 */
export class UndoRefused extends Error {}

/** Thrown by an undo that could not find out how things stand: the toast says "not confirmed" and claims nothing. */
export class UndoUnconfirmed extends Error {}

/**
 * Where the toasts go while a screen asks for it: `right` (px from the window's right edge, from lg up) keeps them
 * off a side panel; `top` (px from the top of the window, below lg) puts them near the top of the screen, off the
 * controls at the bottom of a page, and under whatever the page keeps above that offset (a back link, say).
 */
export interface ToastPlace {
  right?: number
  /** A number, or a stable function read each time the toasts render (so it measures the page when a toast shows). */
  top?: number | (() => number)
}
type Places = { add: (id: number, p: ToastPlace) => void; remove: (id: number) => void }
const PlaceContext = createContext<Places>({ add: () => {}, remove: () => {} })
let placeIds = 1

/** Moves the toasts while the caller is mounted (null: no wish). The most recent wish wins; they return when it unmounts. */
export function useToastPlacement(p: ToastPlace | null) {
  const places = useContext(PlaceContext)
  const right = p?.right
  const top = p?.top
  const wanted = p !== null
  useEffect(() => {
    if (!wanted) return
    const id = placeIds++
    places.add(id, { right, top })
    return () => places.remove(id)
  }, [places, wanted, right, top])
}

/**
 * Toasts (C-UI-AUDIT-ANSWERS 3): the outcome of a user action, with Undo where the action can be reversed. Built on
 * Radix Toast, which announces each toast politely, pauses its timer on hover and focus, closes on Escape and swipe,
 * and puts the stack behind the F8 hotkey. A toast never carries the only copy of an error that needs action: keep
 * those on the page (FailedState, FormError). Outside a provider it does nothing, so components stay testable.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Item[]>([])
  const next = useRef(1)
  // Pending removals after a close, by toast id. Tracked so an unmount or an early removal cancels them: a timer that
  // fires after the provider is gone would set state on an unmounted tree (in tests, after jsdom has been torn down).
  const removals = useRef(new Map<number, ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const pending = removals.current
    return () => {
      pending.forEach((timer) => clearTimeout(timer))
      pending.clear()
    }
  }, [])
  // A toast names what was done: none outlives a session that ended.
  useEffect(() => onSessionLeft(() => setItems([])), [])
  useEffect(() => onUndoEnded((what) => setItems((all) => (all.some((i) => endedBy(i, what)) ? all.filter((i) => !endedBy(i, what)) : all))), [])
  // Taller than the screen (200 % text, several toasts), the stack scrolls: the newest toast is the one in view.
  const viewport = useRef<HTMLOListElement>(null)
  const newest = items.at(-1)?.id
  useEffect(() => {
    const last = viewport.current?.lastElementChild
    if (newest !== undefined && last) viewport.current!.scrollTop = (last as HTMLElement).offsetTop - 8
  }, [newest])
  const [wishes, setWishes] = useState<[number, ToastPlace][]>([])
  const places = useMemo<Places>(
    () => ({
      add: (id, p) => setWishes((all) => [...all.filter(([i]) => i !== id), [id, p]]),
      remove: (id) => setWishes((all) => all.filter(([i]) => i !== id)),
    }),
    [],
  )
  const place = wishes.at(-1)?.[1]
  const top = typeof place?.top === 'function' ? place.top() : place?.top
  const show = useCallback<Show>((t) => {
    const id = next.current++
    setItems((all) => capToasts(all, { ...t, id, open: true }))
  }, [])
  // A failed Undo or Retry changes its own toast in place (it keeps its action), rather than adding a toast that could
  // evict it: the oldest of three toasts must never lose its Undo because that Undo failed.
  const update = useCallback<Update>((id, patch) => setItems((all) => all.map((i) => (i.id === id ? { ...i, ...patch } : i))), [])
  const close = (id: number) => setItems((all) => all.map((i) => (i.id === id ? { ...i, open: false } : i)))
  const remove = useCallback((id: number) => {
    clearTimeout(removals.current.get(id))
    removals.current.delete(id)
    setItems((all) => all.filter((i) => i.id !== id))
  }, [])
  // Closing again before the removal runs replaces its timer rather than adding a second one.
  const scheduleRemove = (id: number) => {
    clearTimeout(removals.current.get(id))
    removals.current.set(id, setTimeout(() => remove(id), 200))
  }
  return (
    <PlaceContext.Provider value={places}>
    <ToastContext.Provider value={show}>
      <T.Provider swipeDirection="right" label="Notifications">
        {children}
        {items.map((i) => (
          <ToastView
            key={i.id}
            item={i}
            update={update}
            onOpenChange={(open) => {
              if (!open) {
                close(i.id)
                scheduleRemove(i.id)
              }
            }}
          />
        ))}
        {/* Bottom right from lg; on phones above the tab bar (spec v2 2.4). */}
        <T.Viewport
          ref={viewport}
          style={
            place?.right !== undefined || top !== undefined
              ? ({ '--toast-right': place?.right !== undefined ? place.right + 'px' : undefined, '--toast-top': top !== undefined ? top + 'px' : undefined } as CSSProperties)
              : undefined
          }
          className={cn(
            'pointer-events-none fixed right-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-50 m-0 flex max-h-[calc(100dvh-3.5rem-env(safe-area-inset-bottom))] w-full max-w-full list-none flex-col gap-2 overflow-x-hidden overflow-y-auto p-[min(1rem,16px)] outline-none sm:w-[min(23.75rem,100%)] lg:bottom-0 lg:max-h-dvh',
            place?.right !== undefined && 'lg:right-(--toast-right)',
            // At most a quarter down: with large text the page's header is so tall that the buttons would be behind the tab bar.
            top !== undefined && 'max-lg:top-[max(min(var(--toast-top),25dvh),env(safe-area-inset-top))] max-lg:bottom-auto max-lg:max-h-[calc(100dvh-3.5rem-max(min(var(--toast-top),25dvh),env(safe-area-inset-top)))]',
          )}
        />
      </T.Provider>
    </ToastContext.Provider>
    </PlaceContext.Provider>
  )
}

/**
 * "Never closes by itself": the longest timer a browser keeps (about 24.8 days). Not Infinity: Radix Toast 1.3 returns
 * early for Infinity before clearing the running timer, so a toast switched from 8 s to Infinity (a failed Undo)
 * would still close at the old 8 s. A finite duration replaces that timer.
 */
export const STICKY = 2 ** 31 - 1

/** The change this Undo takes back is final now (undoEnds), and the toast is not busy saying so itself. */
const endedBy = (i: Item, what: string) => (!!i.undo && !i.undoing && !!i.undoEnds?.includes(what)) || !!i.staleOn?.includes(what)

// Targets are 44 px below lg (touch), 32 px from lg up, and no larger with larger text: the words need that room.
const ACTION =
  'inline-flex min-h-[44px] lg:min-h-[32px] shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-sm font-semibold text-link hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60'

function ToastView({ item, update, onOpenChange }: { item: Item; update: Update; onOpenChange: (open: boolean) => void }) {
  const error = item.tone === 'error' || !!item.failed
  const info = !error && item.tone === 'info'
  const Icon = error ? OctagonX : info ? Info : CircleCheck
  const [busy, setBusy] = useState(false)
  // A refused Undo removes its own button: focus moves to Dismiss, in the same toast, rather than falling to the page.
  const close = useRef<HTMLButtonElement>(null)
  const refocus = useRef(false)
  const root = useRef<HTMLLIElement>(null)
  // Where the toast stood when its action was pressed: a new toast may have moved it by the time it closes.
  const pressedAt = useRef<DOMRect | null>(null)
  /** An earlier press of this Undo got no answer that says what became of it. */
  const unsure = useRef(false)
  const guards = () => {
    if (!item.undo && !item.retry && !item.failed && !item.actions) return
    const now = root.current?.getBoundingClientRect()
    if (now) guardSpot(now)
    if (pressedAt.current) guardSpot(pressedAt.current)
  }
  const leave = () => {
    guards()
    onOpenChange(false)
  }
  // Closed from elsewhere (its Undo ended): the provider takes it away without `leave`, so its place is guarded here,
  // while it is still on the page.
  useEffect(() =>
    onUndoEnded((what) => {
      if (endedBy(item, what)) guards()
    }),
  )
  useEffect(() => {
    if (refocus.current && !item.undo) {
      refocus.current = false
      close.current?.focus()
    }
  }, [item.undo])
  return (
    <T.Root
      ref={root}
      data-toast=""
      open={item.open}
      onOpenChange={(open) => (open ? onOpenChange(true) : leave())}
      duration={item.retry || item.failed ? STICKY : (item.duration ?? (item.actions ? 20000 : item.undo ? 8000 : 5000))}
      type={error ? 'foreground' : 'background'}
      className={cn(
        'pointer-events-auto shrink-0 rounded-xl border border-border bg-surface-raised p-3 text-foreground shadow-card',
        'data-[swipe=move]:translate-x-[var(--radix-toast-swipe-move-x)] data-[swipe=end]:translate-x-full',
        'motion-safe:transition-transform',
      )}
    >
      <div className="flex items-start gap-[min(0.75rem,12px)]">
        <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', error ? 'text-status-error' : info ? 'text-muted-foreground' : 'text-status-paid')} />
        <div className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-x-2">
          <T.Title className="min-w-0 flex-1 basis-40 text-sm font-semibold break-words">
            {error && <span className="sr-only">Error: </span>}
            {typeof item.title === 'string' ? <TextWithAmounts text={item.title} /> : item.title}
          </T.Title>
          {/* The margins centre the fixed targets on one line of text at any text size. The actions sit on the title's row (they wrap under it when the title needs the room), so the toast stays short on a phone. */}
          {(item.retry || item.undo) && <div className={cn('flex shrink-0 flex-wrap gap-1', item.retry && item.undo ? '-ml-2.5 basis-full' : 'my-[calc((1.25rem-32px)/2)] max-lg:my-[calc((1.25rem-44px)/2)]')}>
      {item.retry && (
        <T.Action altText="Press F8 to move to the notifications, then choose Retry." asChild>
          <button
            type="button"
            disabled={busy}
            onClick={async (e) => {
              e.preventDefault()
              setBusy(true)
              pressedAt.current = root.current?.getBoundingClientRect() ?? null
              try {
                await item.retry?.()
                leave()
              } catch (err) {
                pressedAt.current = null
                // The failed-save toast stays with its Retry and now says the retry failed too: never swallowed.
                update(item.id, { failed: mayBeSaved(err) ? { title: 'Retry not confirmed.', description: MAY_BE_SAVED } : { title: 'Retry failed.', description: 'Still not saved. Try again, or dismiss to leave it.' } })
              } finally {
                setBusy(false)
              }
            }}
            className={ACTION}
          >
            <RotateCw aria-hidden className="size-4" />
            {busy ? 'Retrying…' : 'Retry'}
          </button>
        </T.Action>
      )}
      {item.undo && (
        <T.Action altText={item.undoHint ?? 'Press F8 to move to the notifications, then choose ' + (item.undoLabel ?? 'Undo') + '.'} asChild>
          <button
            type="button"
            disabled={busy}
            onClick={async (e) => {
              // Keep the toast until the undo has run, so a failure can be reported next to it.
              e.preventDefault()
              setBusy(true)
              update(item.id, { undoing: true })
              pressedAt.current = root.current?.getBoundingClientRect() ?? null
              try {
                await item.undo?.()
                leave()
              } catch (err) {
                pressedAt.current = null
                // A final refusal: the toast says why and no longer offers an Undo that cannot work.
                if (err instanceof UndoRefused) {
                  update(item.id, { undo: undefined, failed: { title: unsure.current ? 'Undo no longer offered.' : 'Not undone.', description: err.message } })
                  refocus.current = true
                }
                // With no answer the undo may be done. Either way this toast says so, keeps its Undo, and is no longer evicted or timed out.
                // After such a try, a later refusal does not say either: that change may be gone by it.
                else if (unsure.current || err instanceof UndoUnconfirmed || mayBeSaved(err)) {
                  unsure.current = true
                  update(item.id, { failed: { title: 'Undo not confirmed.', description: 'The change may be undone: check before you try again.' } })
                } else update(item.id, { failed: { title: 'Could not undo.', description: 'The change still stands. Try Undo again.' } })
              } finally {
                setBusy(false)
                update(item.id, { undoing: false })
              }
            }}
            className={ACTION}
          >
            <Undo2 aria-hidden className="size-4" />
            {busy ? 'Undoing…' : (item.undoLabel ?? 'Undo')}
          </button>
        </T.Action>
      )}
          </div>}
        </div>
        <T.Close
          ref={close}
          aria-label="Dismiss notification"
          data-dismiss=""
          className="relative my-[calc((1.25rem-44px)/2)] -mr-[6px] grid size-[44px] shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:my-[calc((1.25rem-32px)/2)] lg:-mr-[4px] lg:size-[32px]"
        >
          <X aria-hidden className="size-[16px]" />
        </T.Close>
      </div>
      {/* Under the title's row, in the full width: beside the icon and Dismiss, large text would be one word to a line. */}
      {(item.description || (item.undo && item.undoNote)) && (
        <T.Description className="mt-0.5 pl-[calc(1rem+min(0.75rem,12px))] text-small break-words text-muted-foreground">
          {typeof item.description === 'string' ? <TextWithAmounts text={item.description} /> : item.description}
          {item.undo && item.undoNote && <> {item.undoNote}</>}
        </T.Description>
      )}
      {item.actions && (
        <div className="mt-2 flex flex-wrap gap-2 pl-[calc(1rem+min(0.75rem,12px))]">
          {item.actions.map((a) => (
            <T.Action key={a.label} altText={'Press F8 to move to the notifications, then choose ' + a.label + '.'} asChild>
              <Button
                size="sm"
                variant={a.primary ? 'default' : 'outline'}
                className="h-auto min-h-8 whitespace-normal max-lg:min-h-11"
                disabled={busy}
                onClick={async (e) => {
                  e.preventDefault()
                  setBusy(true)
                  pressedAt.current = root.current?.getBoundingClientRect() ?? null
                  try {
                    await a.run()
                    leave()
                  } catch (err) {
                    pressedAt.current = null
                    update(item.id, { failed: mayBeSaved(err) ? { title: 'Not confirmed.', description: MAY_BE_SAVED } : { title: 'Not done.', description: err instanceof Error ? err.message : 'Try again.' } })
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                {a.label}
              </Button>
            </T.Action>
          ))}
        </div>
      )}
      {item.failed && (
        // A new alert inside the toast is announced; the toast's own title stays, so it is clear what failed.
        <p role="alert" className="mt-1 pl-[calc(1rem+min(0.75rem,12px))] text-small break-words text-status-error">
          <span className="font-semibold">{item.failed.title}</span> <TextWithAmounts text={item.failed.description} />
        </p>
      )}
    </T.Root>
  )
}

export function useToast(): Show {
  return useContext(ToastContext)
}

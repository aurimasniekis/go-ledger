import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Toast as T } from 'radix-ui'
import { CircleCheck, OctagonX, RotateCw, Undo2, X } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface ToastInput {
  /** What happened, in a few words ("Marked Rent as paid"); text, or text with a nowrap date. */
  title: ReactNode
  /** Plain text, or text with a <DateText> so an ISO date never breaks at its hyphen. */
  description?: ReactNode
  /** 'error' for a failure; the icon and words say so, never the colour alone. */
  tone?: 'success' | 'error'
  /**
   * Reverses what was just done. The toast shows an Undo button; Undo is also reachable by keyboard (F8 moves focus
   * to the notifications). The reversal goes through the same audited path as any other change.
   */
  undo?: () => void | Promise<void>
  /** Until when Undo works, in words. Shown after the description only while the toast offers its Undo, so a refused Undo never stands under a sentence that promises it. */
  undoNote?: string
  /**
   * For a failed save: tries again. A toast with Retry stays until it is dismissed (spec v2 2.4), so the failure cannot
   * time out unseen. Keep the failure on the page as well where the user has to act.
   */
  retry?: () => void | Promise<void>
  /** Milliseconds before it closes; paused while hovered or focused. Default 8 s with Undo, 5 s without, never with Retry. */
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
  /** Set when its own Undo or Retry failed: the toast now says so under its title and is never evicted. */
  failed?: { title: string; description: string }
}

type Show = (t: ToastInput) => void
type Update = (id: number, patch: Partial<ToastInput> & { failed?: Item['failed'] }) => void

/**
 * At most three toasts on screen; the oldest goes first. A failed save (a toast with Retry) and a toast whose Undo or
 * Retry failed are never evicted: they stay until dismissed, so only the others make room, and with several open
 * failures the stack may hold more than three.
 */
export function capToasts<T extends { open: boolean; retry?: unknown; failed?: unknown }>(all: T[], added: T, max = 3): T[] {
  const open = all.filter((i) => i.open)
  const sticky = (i: T) => !!i.retry || !!i.failed
  const room = Math.max(0, max - 1 - open.filter(sticky).length)
  const evictable = open.filter((i) => !sticky(i))
  const keep = new Set(room ? evictable.slice(-room) : [])
  return [...open.filter((i) => sticky(i) || keep.has(i)), added]
}
const ToastContext = createContext<Show>(() => {})

/**
 * Thrown by an undo the server refused for good (its window closed, someone else decided): the toast says why in the
 * error's own words and drops its Undo, since trying again cannot work. Any other error keeps the Undo for another try.
 */
export class UndoRefused extends Error {}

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
          style={
            place?.right !== undefined || top !== undefined
              ? ({ '--toast-right': place?.right !== undefined ? place.right + 'px' : undefined, '--toast-top': top !== undefined ? top + 'px' : undefined } as CSSProperties)
              : undefined
          }
          className={cn(
            'pointer-events-none fixed right-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-50 m-0 flex w-full max-w-full list-none flex-col gap-2 p-4 outline-none sm:w-[380px] lg:bottom-0',
            place?.right !== undefined && 'lg:right-(--toast-right)',
            top !== undefined && 'max-lg:top-[max(var(--toast-top),env(safe-area-inset-top))] max-lg:bottom-auto',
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
const STICKY = 2 ** 31 - 1

// Targets are 44 px below lg (touch), 32 px from lg up.
const ACTION =
  'inline-flex h-11 lg:h-8 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-sm font-semibold text-link hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60'

function ToastView({ item, update, onOpenChange }: { item: Item; update: Update; onOpenChange: (open: boolean) => void }) {
  const error = item.tone === 'error' || !!item.failed
  const Icon = error ? OctagonX : CircleCheck
  const [busy, setBusy] = useState(false)
  // A refused Undo removes its own button: focus moves to Dismiss, in the same toast, rather than falling to the page.
  const close = useRef<HTMLButtonElement>(null)
  const refocus = useRef(false)
  useEffect(() => {
    if (refocus.current && !item.undo) {
      refocus.current = false
      close.current?.focus()
    }
  }, [item.undo])
  return (
    <T.Root
      data-toast=""
      open={item.open}
      onOpenChange={onOpenChange}
      duration={item.retry || item.failed ? STICKY : (item.duration ?? (item.undo ? 8000 : 5000))}
      type={error ? 'foreground' : 'background'}
      className={cn(
        'pointer-events-auto flex items-start gap-3 rounded-xl border border-border bg-surface-raised py-3 pr-1.5 pl-3 text-foreground shadow-card lg:pr-2',
        'data-[swipe=move]:translate-x-[var(--radix-toast-swipe-move-x)] data-[swipe=end]:translate-x-full',
        'motion-safe:transition-transform',
      )}
    >
      <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', error ? 'text-status-error' : 'text-status-paid')} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-start justify-between gap-x-2">
          <T.Title className="min-w-0 flex-1 basis-40 text-sm font-semibold">
            {error && <span className="sr-only">Error: </span>}
            {item.title}
          </T.Title>
          {/* The actions sit on the title's row (they wrap under it when the title needs the room), so the toast stays short on a phone; the description keeps the full width. */}
          {(item.retry || item.undo) && <div className={cn('flex shrink-0 flex-wrap gap-1', item.retry && item.undo ? '-ml-2.5 basis-full' : '-my-1.5 max-lg:-my-3')}>
      {item.retry && (
        <T.Action altText="Press F8 to move to the notifications, then choose Retry." asChild>
          <button
            type="button"
            disabled={busy}
            onClick={async (e) => {
              e.preventDefault()
              setBusy(true)
              try {
                await item.retry?.()
                onOpenChange(false)
              } catch {
                // The failed-save toast stays with its Retry and now says the retry failed too: never swallowed.
                update(item.id, { failed: { title: 'Retry failed', description: 'Still not saved. Try again, or dismiss to leave it.' } })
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
        <T.Action altText={item.undoHint ?? 'Press F8 to move to the notifications, then choose Undo.'} asChild>
          <button
            type="button"
            disabled={busy}
            onClick={async (e) => {
              // Keep the toast until the undo has run, so a failure can be reported next to it.
              e.preventDefault()
              setBusy(true)
              try {
                await item.undo?.()
                onOpenChange(false)
              } catch (err) {
                // A final refusal: the toast says why and no longer offers an Undo that cannot work.
                if (err instanceof UndoRefused) {
                  update(item.id, { undo: undefined, failed: { title: 'Not undone', description: err.message } })
                  refocus.current = true
                }
                // The change still stands: this toast says so and keeps its Undo, and is no longer evicted or timed out.
                else update(item.id, { failed: { title: 'Could not undo', description: 'The change still stands. Try Undo again.' } })
              } finally {
                setBusy(false)
              }
            }}
            className={ACTION}
          >
            <Undo2 aria-hidden className="size-4" />
            {busy ? 'Undoing…' : 'Undo'}
          </button>
        </T.Action>
      )}
        </div>}
        </div>
        {(item.description || (item.undo && item.undoNote)) && (
          <T.Description className="mt-0.5 text-small text-muted-foreground">
            {item.description}
            {item.undo && item.undoNote && <> {item.undoNote}</>}
          </T.Description>
        )}
        {item.failed && (
          // A new alert inside the toast is announced; the toast's own title stays, so it is clear what failed.
          <p role="alert" className="mt-1 text-small text-status-error">
            <span className="font-semibold">{item.failed.title}</span> {item.failed.description}
          </p>
        )}
      </div>
      <T.Close
        ref={close}
        aria-label="Dismiss notification"
        className="grid size-11 shrink-0 place-items-center lg:size-8 rounded-md text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <X aria-hidden className="size-4" />
      </T.Close>
    </T.Root>
  )
}

export function useToast(): Show {
  return useContext(ToastContext)
}

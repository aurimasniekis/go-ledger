import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import { Toast as T } from 'radix-ui'
import { CircleCheck, OctagonX, RotateCw, Undo2, X } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface ToastInput {
  /** What happened, in a few words ("Marked Rent as paid"). */
  title: string
  /** Plain text, or text with a <DateText> so an ISO date never breaks at its hyphen. */
  description?: ReactNode
  /** 'error' for a failure; the icon and words say so, never the colour alone. */
  tone?: 'success' | 'error'
  /**
   * Reverses what was just done. The toast shows an Undo button; Undo is also reachable by keyboard (F8 moves focus
   * to the notifications). The reversal goes through the same audited path as any other change.
   */
  undo?: () => void | Promise<void>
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
}

type Show = (t: ToastInput) => void

/**
 * At most three toasts on screen; the oldest goes first. A failed save (a toast with Retry) is never evicted: it stays
 * until it is dismissed or retried, so only toasts without Retry make room, and with several open failures the stack
 * may hold more than three.
 */
export function capToasts<T extends { open: boolean; retry?: unknown }>(all: T[], added: T, max = 3): T[] {
  const open = all.filter((i) => i.open)
  const room = Math.max(0, max - 1 - open.filter((i) => i.retry).length)
  const evictable = open.filter((i) => !i.retry)
  const keep = new Set(room ? evictable.slice(-room) : [])
  return [...open.filter((i) => i.retry || keep.has(i)), added]
}
const ToastContext = createContext<Show>(() => {})

/**
 * Toasts (C-UI-AUDIT-ANSWERS 3): the outcome of a user action, with Undo where the action can be reversed. Built on
 * Radix Toast, which announces each toast politely, pauses its timer on hover and focus, closes on Escape and swipe,
 * and puts the stack behind the F8 hotkey. A toast never carries the only copy of an error that needs action: keep
 * those on the page (FailedState, FormError). Outside a provider it does nothing, so components stay testable.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Item[]>([])
  const next = useRef(1)
  const show = useCallback<Show>((t) => {
    const id = next.current++
    setItems((all) => capToasts(all, { ...t, id, open: true }))
  }, [])
  const close = (id: number) => setItems((all) => all.map((i) => (i.id === id ? { ...i, open: false } : i)))
  const remove = (id: number) => setItems((all) => all.filter((i) => i.id !== id))
  return (
    <ToastContext.Provider value={show}>
      <T.Provider swipeDirection="right" label="Notifications">
        {children}
        {items.map((i) => (
          <ToastView
            key={i.id}
            item={i}
            show={show}
            onOpenChange={(open) => {
              if (!open) {
                close(i.id)
                setTimeout(() => remove(i.id), 200)
              }
            }}
          />
        ))}
        <T.Viewport className="fixed right-0 bottom-0 z-50 m-0 flex w-full max-w-full list-none flex-col gap-2 p-4 outline-none sm:w-[380px]" />
      </T.Provider>
    </ToastContext.Provider>
  )
}

// Targets are 44 px below lg (touch), 32 px from lg up.
const ACTION =
  'inline-flex h-11 lg:h-8 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-sm font-semibold text-link hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60'

function ToastView({ item, show, onOpenChange }: { item: Item; show: Show; onOpenChange: (open: boolean) => void }) {
  const error = item.tone === 'error'
  const Icon = error ? OctagonX : CircleCheck
  const [busy, setBusy] = useState(false)
  return (
    <T.Root
      open={item.open}
      onOpenChange={onOpenChange}
      duration={item.retry ? Infinity : (item.duration ?? (item.undo ? 8000 : 5000))}
      type={error ? 'foreground' : 'background'}
      className={cn(
        'flex items-start gap-3 rounded-xl border border-border bg-surface-raised py-3 pr-1.5 pl-3 text-foreground shadow-card lg:pr-2',
        'data-[swipe=move]:translate-x-[var(--radix-toast-swipe-move-x)] data-[swipe=end]:translate-x-full',
        'motion-safe:transition-transform',
      )}
    >
      <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', error ? 'text-status-error' : 'text-status-paid')} />
      <div className="min-w-0 flex-1">
        <T.Title className="text-sm font-semibold">
          {error && <span className="sr-only">Error: </span>}
          {item.title}
        </T.Title>
        {item.description && <T.Description className="mt-0.5 text-small text-muted-foreground">{item.description}</T.Description>}
        {/* The actions sit under the text, so the text keeps the toast's full width (no four-line squeeze beside the buttons). */}
        {(item.retry || item.undo) && <div className="-ml-2.5 mt-1.5 flex flex-wrap gap-1">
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
                // The failed-save toast stays with its Retry; the new failure is said, never swallowed.
                show({ title: 'Retry failed', description: 'Still not saved. Try again, or dismiss to leave it.', tone: 'error' })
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
              } catch {
                // The change still stands; say so next to the toast instead of swallowing the failure.
                show({ title: 'Could not undo', description: 'The change still stands. Try Undo again.', tone: 'error' })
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
      <T.Close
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

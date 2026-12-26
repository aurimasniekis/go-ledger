import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useRouter } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { samePlace } from '@/components/leave-guard'
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/dialog'
import { FormError } from '@/components/form-error'
import { HeldHeight } from '@/components/held-height'
import { SteadyLabel } from '@/components/steady-label'
import { useToast } from '@/components/toast'
import { WaitingNote } from '@/components/waiting-note'
import { useOnline } from '@/lib/connection'
import { actionProblem, lostAnswer, movedOn, type Standing, type TrackedSave } from '@/lib/saves'

const noSave = () => () => {}

/**
 * Confirms an action that cannot be undone. The dialog stays open, with the error shown, when the
 * action fails, and closes only after the server has accepted it: nothing is shown as done before
 * it is. After a lost answer it says "Not confirmed" with `check`, never that the action failed or was done.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  onConfirm,
  check,
  reread,
  standing,
  version,
  save,
  earlierLost,
  onCloseAutoFocus,
  destructive = false,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description: ReactNode
  confirmLabel: string
  onConfirm: () => Promise<unknown>
  /** What is not known after a lost answer, and where to look: "It is not known whether …: check … before you try again." */
  check: string
  /** Reads again what `check` points at, after a lost answer. */
  reread?: () => unknown
  /**
   * For an action that names a version: reads the object again and says what stands. Asked when the server refuses the
   * action because the object moved on or is gone, and instead of sending a version the question was not asked about.
   * The action is never pressed again by itself.
   */
  standing?: () => Promise<Standing>
  /** The version the action would name now, given with `standing`. */
  version?: number
  /**
   * The save (useSave) behind an action that waits while there is no network. Until its request has been handed to the
   * browser, Cancel, Escape and leaving the page give it up and it is never sent.
   */
  save?: { tracked: TrackedSave; isPaused: boolean }
  /** For a dialog that asks about more than one object with one save: whether an earlier try for this one got no answer. */
  earlierLost?: boolean
  /** Runs as the dialog closes; preventDefault when the opener is gone and the action put focus somewhere better. */
  onCloseAutoFocus?: (e: Event) => void
  /** A Delete: the confirm button takes the destructive style (error ink on an outline), as the ⋯ menu's Delete does. */
  destructive?: boolean
  /** Shown above the buttons, under the error. */
  children?: ReactNode
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  // However it was closed, by itself or by its parent, the next question does not open with this one's error.
  if (!open && error !== undefined) setError(undefined)
  /**
   * The version the person was asked about: the one the question opened with, until a read has said what stands. The
   * object behind an open question can move on, by a reread of its list alone.
   */
  const [asked, setAsked] = useState<number>()
  if (!open && asked !== undefined) setAsked(undefined)
  if (open && asked === undefined && version !== undefined) setAsked(version)
  const toast = useToast()
  const state = useSyncExternalStore(save?.tracked.subscribe ?? noSave, () => save?.tracked.now() ?? 'idle')
  /** This press is on its way and nothing of it has left the browser. */
  const waiting = pending && !!save?.isPaused && (state === 'waiting' || state === 'retrying')
  /** The version this question named when its try got no answer. Another action on the same save has its own. */
  const [unheard, setUnheard] = useState<{ version: number | undefined }>()
  /**
   * An earlier try may be saved, so giving this one up does not cancel the action. It is over once a save succeeds, or once
   * the question is about a newer version: what stands has been read since.
   */
  const lost = earlierLost ?? (state === 'retrying' && !!unheard && unheard.version === asked)
  const online = useOnline()
  const cancel = useRef<HTMLButtonElement>(null)
  const confirm = useRef<HTMLButtonElement>(null)
  // The focus is always on a button of the dialog, where its ring shows. A button that turns off would drop it to the page
  // behind, so the pressed one stays focusable (aria-disabled) and keeps it. While the dialog waits, the focus goes to
  // Cancel (or Close), the one thing to press; Cancel turns off once the request is out, and gives it back.
  useEffect(() => {
    const button = cancel.current
    const dialog = button?.closest<HTMLElement>('[role="alertdialog"]')
    if (!pending || !button || !dialog) return
    const at = document.activeElement
    const fallen = !at || at === document.body || at === dialog || (dialog.contains(at) && at.matches(':disabled'))
    if (waiting && (fallen || at === confirm.current)) button.focus()
    else if (fallen) confirm.current?.focus()
  }, [pending, waiting])
  const settle = async () => {
    const now = await standing!().catch(() => undefined)
    // Nothing was said, so the version stays: the next press reads again.
    if (!now) setError(`Not confirmed: the latest state could not be read. ${check}`)
    else if ('changed' in now) {
      setAsked(now.version)
      setError(now.changed)
    } else {
      toast({ tone: 'info', title: now.done })
      onOpenChange(false)
    }
  }
  /** A press of this dialog is under way. */
  const pressed = useRef(false)
  /** Which press is the dialog's own: one that was left with its request out says nothing here any more. */
  const presses = useRef(0)
  /** Drops the try that waits, so that it is never sent. False when there is none, or it is already out. */
  const giveUp = () => {
    // Asked now, not as last rendered: the network may have returned since, and the request gone out.
    const now = save?.tracked.now()
    if (now !== 'waiting' && now !== 'retrying') return false
    save!.tracked.drop()
    pressed.current = false
    setPending(false)
    // What the earlier try may have saved is shown behind.
    if (lost) void reread?.()
    return true
  }
  const close = (o: boolean) => {
    if (!o && pending && !giveUp()) return
    onOpenChange(o)
  }
  // Leaving inside the app (Back, say). A waiting try is given up as with Cancel, so that it is not sent later without a
  // word. A request that is out goes on, and a notice says what became of it, as for a closed Sheet.
  const router = useRouter({ warn: false })
  const leave = useRef<() => boolean>(() => false)
  const closeLeft = useRef(onOpenChange)
  useEffect(() => {
    leave.current = () => {
      if (!pressed.current) return false
      if (!save?.tracked.out()) return giveUp()
      presses.current++
      pressed.current = false
      setPending(false)
      save.tracked.letGo(toast)
      return true
    }
    closeLeft.current = onOpenChange
  })
  useEffect(() => {
    // At the change of the address, ahead of the new page: the dialog can stay mounted, or go only once that has loaded.
    // Only the path and the search count: after "Skip to content" the address differs by its # alone.
    let at = router?.history.location
    const stop = router?.history.subscribe(() => {
      const from = at!
      at = router.history.location
      if (!samePlace(from, at) && leave.current()) closeLeft.current(false)
    })
    return () => {
      stop?.()
      // Gone for another reason: nothing is left to say that the try waits.
      leave.current()
    }
  }, [router])
  return (
    <AlertDialog open={open} onOpenChange={close}>
      <AlertDialogContent title={title} description={description} onCloseAutoFocus={onCloseAutoFocus}>
        {/* What a press takes away (the last error) or adds (the waiting note) does not move the buttons under the finger. */}
        <HeldHeight className="space-y-4 [&:empty:not([style*=min-height])]:hidden">
          <FormError message={waiting && lost ? `Not confirmed: an earlier try got no answer. ${check} Closing drops only the try that waits.` : error} />
          {children}
          <WaitingNote show={waiting} room={!!save && !online} />
        </HeldHeight>
        <div className="flex flex-wrap justify-end gap-2">
          <AlertDialogCancel asChild>
            <Button ref={cancel} variant="outline" disabled={pending && !waiting}>
              <SteadyLabel now={waiting && lost ? 'Close' : 'Cancel'} others={lost ? ['Close', 'Cancel'] : []} />
            </Button>
          </AlertDialogCancel>
          <Button
            ref={confirm}
            variant={destructive ? 'destructive' : 'default'}
            // The label alone fades: the focus ring round the working button stays as strong as any.
            className="aria-disabled:*:opacity-50"
            aria-disabled={pending || undefined}
            onClick={async () => {
              if (pressed.current) return
              const press = ++presses.current
              const left = () => press !== presses.current
              pressed.current = true
              setPending(true)
              setError(undefined)
              try {
                if (standing && version !== asked) return await settle()
                await onConfirm()
                if (!left()) onOpenChange(false)
              } catch (e) {
                if (left()) return
                if (standing && movedOn(e)) return await settle()
                setError(actionProblem(e, check))
                if (lostAnswer(e)) {
                  setUnheard({ version: asked })
                  void reread?.()
                }
              } finally {
                if (!left()) {
                  pressed.current = false
                  setPending(false)
                }
              }
            }}
          >
            <SteadyLabel now={pending ? 'Working…' : confirmLabel} others={[confirmLabel, 'Working…']} />
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}

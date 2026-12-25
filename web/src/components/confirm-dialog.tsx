import { useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/dialog'
import { FormError } from '@/components/form-error'
import { useToast } from '@/components/toast'
import { WaitingNote } from '@/components/waiting-note'
import { actionProblem, lostAnswer, movedOn, type Standing } from '@/lib/saves'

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
  waiting = false,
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
  /** The action's save has not left the browser. */
  waiting?: boolean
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
  const close = (o: boolean) => {
    if (!pending) onOpenChange(o)
  }
  return (
    <AlertDialog open={open} onOpenChange={close}>
      <AlertDialogContent title={title} description={description} onCloseAutoFocus={onCloseAutoFocus}>
        <FormError message={error} />
        {children}
        <WaitingNote show={waiting} />
        <div className="flex flex-wrap justify-end gap-2">
          <AlertDialogCancel asChild>
            <Button variant="outline" disabled={pending}>
              Cancel
            </Button>
          </AlertDialogCancel>
          <Button
            variant={destructive ? 'destructive' : 'default'}
            disabled={pending}
            onClick={async () => {
              setPending(true)
              setError(undefined)
              try {
                if (standing && version !== asked) return await settle()
                await onConfirm()
                onOpenChange(false)
              } catch (e) {
                if (standing && movedOn(e)) return await settle()
                setError(actionProblem(e, check))
                if (lostAnswer(e)) void reread?.()
              } finally {
                setPending(false)
              }
            }}
          >
            {pending ? 'Working…' : confirmLabel}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}

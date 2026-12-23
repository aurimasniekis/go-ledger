import { useEffect, useState, type ComponentProps } from 'react'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { useWaitingSaves } from '@/lib/sign-out'

const QUESTION = 'Sign out and discard what is not saved?'
const CONFIRM = 'Sign out and discard'

/**
 * A ConfirmDialog for an action that signs the person out. While a change waits to be sent it asks to discard it, with the
 * number; Cancel has the focus, as in every ConfirmDialog. From the press to the answer it keeps that number, and a failed
 * action is said in the same dialog. The props are what it asks when nothing waits.
 */
export function SignOutDialog({
  signsOut = true,
  waitingTitle = QUESTION,
  waitingLabel = CONFIRM,
  consequence,
  closeWhenNothingWaits = false,
  ...props
}: ComponentProps<typeof ConfirmDialog> & {
  /** False where the same dialog also confirms something that keeps the person signed in. */
  signsOut?: boolean
  waitingTitle?: string
  waitingLabel?: string
  /** What else happens, said after the waiting changes. */
  consequence?: string
  /** For a dialog that is only there to ask about waiting changes. It stays once pressed, to show how that went. */
  closeWhenNothingWaits?: boolean
}) {
  const waiting = useWaitingSaves()
  const [sending, setSending] = useState<number | null>(null)
  const [pressed, setPressed] = useState(false)
  if (!props.open && pressed) setPressed(false)
  const count = signsOut ? (sending ?? waiting) : 0
  const gone = props.open && closeWhenNothingWaits && !pressed && waiting === 0
  const { onOpenChange } = props
  useEffect(() => {
    if (gone) onOpenChange(false)
  }, [gone, onOpenChange])
  const sentence = `${count === 1 ? '1 change is' : `${count} changes are`} not saved yet, waiting for the network. Signing out now discards ${count === 1 ? 'it' : 'them'}.`
  return (
    <ConfirmDialog
      {...props}
      open={props.open && !gone}
      {...(count > 0 && {
        title: waitingTitle,
        description: consequence ? `${sentence} ${consequence}` : sentence,
        confirmLabel: waitingLabel,
        destructive: true,
      })}
      onConfirm={async () => {
        setPressed(true)
        setSending(waiting)
        try {
          await props.onConfirm()
        } finally {
          setSending(null)
        }
      }}
    />
  )
}

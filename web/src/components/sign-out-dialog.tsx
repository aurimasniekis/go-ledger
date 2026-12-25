import { useEffect, useState, type ComponentProps } from 'react'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { mayBeSaved } from '@/lib/saves'
import { useSentSaves, useWaitingSaves } from '@/lib/sign-out'

export const SIGN_OUT_UNKNOWN = 'It is not known whether you were signed out: reload the page to check.'
const QUESTION = 'Sign out and discard what is not saved?'
const CONFIRM = 'Sign out and discard'
const DISCARDS = 'Signing out now discards'
const SENT = 'What was waiting has been sent.'
const CHECK = 'Choose Cancel to check that it was saved.'

const changes = (n: number) => (n === 1 ? '1 change' : `${n} changes`)
const full = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`)

/**
 * What became of the changes that no longer wait. A failed one is named: "sent" alone would read as saved. Only a refusal
 * says that it was not saved: after any other failure it may have been saved, or never have arrived (mayBeSaved).
 */
function sentText(failed: Error[]) {
  if (failed.length === 0) return `${SENT} ${CHECK}`
  const refused = failed.filter((e) => !mayBeSaved(e))
  const unclear = failed.filter((e) => !refused.includes(e))
  const say = (errors: Error[], what: string) =>
    errors.length > 0 && `${changes(errors.length)} ${errors.length === 1 ? 'was' : 'were'} ${what}: ${[...new Set(errors.map((e) => full(e.message)))].join(' ')}`
  return [unclear.length === 0 && SENT, say(refused, 'not saved'), say(unclear, 'not confirmed as saved'), 'Choose Cancel to check.'].filter(Boolean).join(' ')
}

/**
 * A ConfirmDialog for an action that signs the person out. While a change waits to be sent it asks to discard it, with the
 * number; Cancel has the focus, as in every ConfirmDialog. From the press to the answer it keeps that number, and a failed
 * action is said in the same dialog. The props are what it asks when nothing waits; once a change it asked about has been
 * sent, it says so before that, with the server's refusal if there was one.
 */
export function SignOutDialog({
  signsOut = true,
  waitingTitle = QUESTION,
  waitingLabel = CONFIRM,
  consequence,
  discards = DISCARDS,
  description,
  // Sign-out's own callers put a refusal in their own words, which the dialog shows as they are.
  check = SIGN_OUT_UNKNOWN,
  closeWhenNothingWaits = false,
  ...props
}: Omit<ComponentProps<typeof ConfirmDialog>, 'description' | 'check'> & {
  check?: string
  /** What it says when nothing waits. */
  description?: string
  /** False where the same dialog also confirms something that keeps the person signed in. */
  signsOut?: boolean
  waitingTitle?: string
  waitingLabel?: string
  /** What else happens, said after the waiting changes. */
  consequence?: string
  /** The action that discards them, as the start of the sentence that says so. */
  discards?: string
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
  const sent = useSentSaves(signsOut && props.open && !gone)
  // While the request is out the question stands as it was pressed.
  const news = sending === null && sent.any ? sentText(sent.refused) : undefined
  const sentence = `${changes(count)} ${count === 1 ? 'is' : 'are'} not saved yet, waiting for the network. ${discards} ${count === 1 ? 'it' : 'them'}.`
  return (
    <ConfirmDialog
      {...props}
      check={check}
      open={props.open && !gone}
      description={[news, description].filter(Boolean).join(' ')}
      {...(count > 0 && {
        title: waitingTitle,
        description: [sentence, consequence].filter(Boolean).join(' '),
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

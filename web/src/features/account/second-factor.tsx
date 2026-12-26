import { useEffect, useRef, useState } from 'react'
import { splitErrors } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/dialog'
import { cardLinkClass } from '@/components/card'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { SteadyLabel } from '@/components/steady-label'
import { focusFirstInvalid } from '@/components/form-parts'
import { lostAnswer, notConfirmedText } from '@/lib/saves'
import { emptyFactor, FACTOR_FIELDS, factorMissing, type CurrentFactor } from './current-factor'

/**
 * Asks for a code from the authenticator in use now, or, for someone without it at hand, one of
 * their recovery codes. Switching clears what was typed, so a code never goes to the wrong field.
 */
export function CurrentFactorField({ value, onChange, error, pending }: { value: CurrentFactor; onChange: (f: CurrentFactor) => void; error?: string; /** A save that took this code is under way: it cannot be changed. */ pending?: boolean }) {
  const totp = value.kind === 'totp'
  return (
    <div className="space-y-1">
      <Field
        label={totp ? 'Current code from your authenticator' : 'One of your recovery codes'}
        name={totp ? 'current_code' : 'current_recovery_code'}
        hint={
          totp
            ? 'Two-factor is on, so this change also needs a code from the authenticator you use now.'
            : 'Two-factor is on, so this change needs a recovery code if your authenticator is not at hand. The code is used up.'
        }
        error={error}
      >
        {(p) => (
          <Input
            {...p}
            inputMode={totp ? 'numeric' : 'text'}
            autoComplete={totp ? 'one-time-code' : 'off'}
            // Focused after a refusal, it brings its label along (three lines on a small phone with large text).
            className="scroll-mt-20"
            readOnly={pending}
            value={value.value}
            onChange={(e) => onChange({ ...value, value: e.target.value })}
          />
        )}
      </Field>
      <button type="button" className={cn(cardLinkClass, 'min-h-8 text-left text-small max-lg:min-h-11', 'disabled:opacity-50')} disabled={pending} onClick={() => onChange({ kind: totp ? 'recovery' : 'totp', value: '' })}>
        {totp ? 'Use a recovery code instead' : 'Use your authenticator instead'}
      </button>
    </div>
  )
}

/**
 * Confirms a change to two-factor that needs the current second factor: the dialog asks for it,
 * stays open with the error on the field when the server refuses it, and closes only after the
 * server has accepted the change.
 */
export function SecondFactorDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  onConfirm,
  check,
  reread,
  onCloseAutoFocus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description: string
  confirmLabel: string
  onConfirm: (factor: CurrentFactor) => Promise<unknown>
  /** As in ConfirmDialog. */
  check: string
  reread?: () => unknown
  /** Runs as the dialog closes; preventDefault when the opener is gone. */
  onCloseAutoFocus?: (e: Event) => void
}) {
  const [factor, setFactor] = useState<CurrentFactor>(emptyFactor)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [local, setLocal] = useState<string>()
  /** Counts refusals: each one puts the focus on the refused field, the same message twice included. */
  const [refusals, setRefusals] = useState(0)
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (refusals) focusFirstInvalid(formRef.current)
  }, [refusals])
  const close = (o: boolean) => {
    if (pending) return
    if (!o) {
      setError(null)
      setLocal(undefined)
      setFactor(emptyFactor)
    }
    onOpenChange(o)
  }
  const { fields, form } = splitErrors(error, FACTOR_FIELDS)
  const fieldError = local ?? fields.current_code ?? fields.current_recovery_code
  return (
    <AlertDialog open={open} onOpenChange={close}>
      <AlertDialogContent title={title} description={description} onCloseAutoFocus={onCloseAutoFocus}>
        <form
          ref={formRef}
          className="space-y-4"
          noValidate
          onSubmit={async (e) => {
            e.preventDefault()
            if (pending) return
            if (!factor.value.trim()) {
              setLocal(factorMissing(factor))
              return setRefusals((n) => n + 1)
            }
            setLocal(undefined)
            setPending(true)
            setError(null)
            try {
              await onConfirm(factor)
              setFactor(emptyFactor)
              onOpenChange(false)
            } catch (err) {
              setError(err)
              if (lostAnswer(err)) void reread?.()
              setRefusals((n) => n + 1)
            } finally {
              setPending(false)
            }
          }}
        >
          <FormError message={fieldError ? undefined : lostAnswer(error) ? notConfirmedText(error, check) : form} />
          <CurrentFactorField value={factor} onChange={setFactor} error={fieldError} />
          <div className="flex flex-wrap justify-end gap-2">
            <AlertDialogCancel asChild>
              <Button type="button" variant="outline" disabled={pending}>
                Cancel
              </Button>
            </AlertDialogCancel>
            <Button type="submit" className="aria-disabled:*:opacity-50" aria-disabled={pending || undefined}>
              <SteadyLabel now={pending ? 'Working…' : confirmLabel} others={[confirmLabel, 'Working…']} />
            </Button>
          </div>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )
}

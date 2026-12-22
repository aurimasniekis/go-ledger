import { useState } from 'react'
import { splitErrors } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/dialog'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { emptyFactor, FACTOR_FIELDS, factorMissing, type CurrentFactor } from './current-factor'

/**
 * Asks for a code from the authenticator in use now, or, for someone without it at hand, one of
 * their recovery codes. Switching clears what was typed, so a code never goes to the wrong field.
 */
export function CurrentFactorField({ value, onChange, error }: { value: CurrentFactor; onChange: (f: CurrentFactor) => void; error?: string }) {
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
            value={value.value}
            onChange={(e) => onChange({ ...value, value: e.target.value })}
          />
        )}
      </Field>
      <Button type="button" variant="ghost" size="sm" onClick={() => onChange({ kind: totp ? 'recovery' : 'totp', value: '' })}>
        {totp ? 'Use a recovery code instead' : 'Use your authenticator instead'}
      </Button>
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
  onCloseAutoFocus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description: string
  confirmLabel: string
  onConfirm: (factor: CurrentFactor) => Promise<unknown>
  /** Runs as the dialog closes; preventDefault when the opener is gone. */
  onCloseAutoFocus?: (e: Event) => void
}) {
  const [factor, setFactor] = useState<CurrentFactor>(emptyFactor)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [local, setLocal] = useState<string>()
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
          className="space-y-4"
          noValidate
          onSubmit={async (e) => {
            e.preventDefault()
            if (!factor.value.trim()) return setLocal(factorMissing(factor))
            setLocal(undefined)
            setPending(true)
            setError(null)
            try {
              await onConfirm(factor)
              setFactor(emptyFactor)
              onOpenChange(false)
            } catch (err) {
              setError(err)
            } finally {
              setPending(false)
            }
          }}
        >
          <FormError message={fieldError ? undefined : form} />
          <CurrentFactorField value={factor} onChange={setFactor} error={fieldError} />
          <div className="flex flex-wrap justify-end gap-2">
            <AlertDialogCancel asChild>
              <Button type="button" variant="outline" disabled={pending}>
                Cancel
              </Button>
            </AlertDialogCancel>
            <Button type="submit" disabled={pending}>
              {pending ? 'Working…' : confirmLabel}
            </Button>
          </div>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )
}

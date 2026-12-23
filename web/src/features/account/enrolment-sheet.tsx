import { useEffect, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Copy } from 'lucide-react'
import { ApiError, apiFetch, splitErrors } from '@/lib/api'
import { api } from '@/lib/auth'
import { formatInstant } from '@/lib/format'
import { noteSecretRemoved, useSessionEnd } from '@/lib/session-end'
import { useSheetForm } from '@/lib/sheet-form'
import type { RecoveryCodes, TOTPEnrollment } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { Mono } from '@/components/mono'
import { TimeLeft } from '@/components/relative-time'
import { Sheet, SheetContent } from '@/components/sheet'
import { emptyFactor, FACTOR_FIELDS, factorBody, factorMissing, type CurrentFactor } from './current-factor'
import { CurrentFactorField } from './second-factor'

interface Draft {
  code: string
  factor: CurrentFactor
  /** The setup key is on the screen. It is shown only now, so closing asks first even before a code is typed. */
  key: boolean
}

/** For someone whose authenticator app is on this device. */
function CopyKey({ text }: { text: string }) {
  const [note, setNote] = useState('')
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text)
            setNote('Copied to the clipboard.')
          } catch {
            setNote('Copying failed. Select the key and copy it yourself.')
          }
        }}
      >
        <Copy aria-hidden className="size-4 shrink-0" />
        Copy key
      </Button>
      <span role="status" className="text-xs text-muted-foreground">
        {note}
      </span>
    </div>
  )
}

/** Sets up an authenticator, or replaces the one in use: a key to add to the app, then a code that proves it. The key lives only in this sheet. */
export function EnrolmentSheet({ replacing, onClose, onEnabled }: { replacing: boolean; onClose: () => void; onEnabled: (codes: string[]) => void }) {
  const [enrol, setEnrol] = useState<TOTPEnrollment | null>(null)
  const [local, setLocal] = useState<string>()
  const [factorLocal, setFactorLocal] = useState<string>()
  const start = useMutation({
    gcTime: 0,
    mutationFn: () => apiFetch<TOTPEnrollment>(api('/auth/two-factor/totp'), { method: 'POST' }),
    onSuccess: (e) => {
      setEnrol(e)
      f.set({ key: true })
    },
  })
  const confirm = useMutation({
    gcTime: 0,
    mutationFn: (): Promise<RecoveryCodes> =>
      apiFetch(api('/auth/two-factor/totp/confirm'), { method: 'POST', json: replacing ? { code: d.code, ...factorBody(d.factor) } : { code: d.code }, leaveTold: true }),
    onSuccess: (r) => {
      setEnrol(null)
      start.reset()
      onEnabled(r.recovery_codes)
    },
  })
  const pending = start.isPending || confirm.isPending
  // A session that ends takes the setup key off the screen (ADR-0036).
  const { over } = useSessionEnd()
  const reset = start.reset
  useEffect(() => {
    if (over) reset()
  }, [over, reset])
  const f = useSheetForm<object, Draft>({
    latest: undefined,
    draftOf: () => ({ code: '', factor: emptyFactor, key: false }),
    members: { code: { label: 'Code' }, factor: { label: 'Current code', same: (a, b) => a.value === b.value }, key: { label: 'Setup key' } },
    error: confirm.error,
    pending,
    losing: 'This setup key is not shown again. To set it up later you start over with a new key.' + (replacing ? ' The authenticator you use now keeps working.' : ''),
    onClose,
  })
  const d = f.v
  const [removed, setRemoved] = useState(false)
  if (over && enrol) {
    setEnrol(null)
    setRemoved(true)
    // The key is gone, so there is nothing left to ask about or to keep the page for.
    f.set({ key: false })
  }
  useEffect(() => {
    if (over && removed) noteSecretRemoved('setup-key')
  }, [over, removed])
  const { fields, form } = splitErrors(confirm.error, ['code', ...FACTOR_FIELDS])
  const wrongCode = confirm.error instanceof ApiError && confirm.error.code === 'invalid_second_factor' && !confirm.error.field?.startsWith('current_')
  const codeError = local ?? fields.code ?? (wrongCode ? confirm.error?.message : undefined)
  const factorError = factorLocal ?? fields.current_code ?? fields.current_recovery_code

  const submit = () => {
    if (pending) return
    if (!enrol) return start.mutate()
    const missingCode = !d.code.trim()
    const missingFactor = replacing && !d.factor.value.trim()
    setLocal(missingCode ? 'Enter the 6-digit code from your authenticator.' : undefined)
    setFactorLocal(missingFactor ? factorMissing(d.factor) : undefined)
    if (missingCode || missingFactor) return f.refused()
    confirm.mutate()
  }
  return (
    <Sheet open onOpenChange={f.onOpenChange}>
      {f.closeQuestion}
      <SheetContent
        title={replacing ? 'Replace authenticator' : 'Set up an authenticator'}
        description={
          enrol
            ? 'Add Ledger to your authenticator app, then confirm with a code.'
            : 'You will add Ledger to an authenticator app with a secret key, then confirm with a code. Starting asks you to confirm it is you, unless you signed in recently.'
        }
        form={{
          ...f.form,
          onSubmit: (e) => {
            e.preventDefault()
            submit()
          },
        }}
        footer={
          <>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" data-autofocus={enrol ? undefined : ''} disabled={pending}>
              {enrol ? (confirm.isPending ? 'Confirming…' : replacing ? 'Confirm and replace' : 'Confirm and turn on') : start.isPending ? 'Starting…' : 'Start'}
            </Button>
          </>
        }
      >
        {!enrol ? (
          <div className="space-y-3">
            <FormError message={start.error?.message} />
            <p className="text-sm">{replacing ? 'The authenticator you use now keeps working until you confirm the new one.' : 'Nothing changes until you have confirmed a code.'}</p>
          </div>
        ) : (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Enter this key in your authenticator app (choose “enter a setup key”, time-based, 6 digits). It is shown only now. Ledger does not draw a QR code in this version, so there is nothing to scan; the otpauth link below is for
              apps that open it.
            </p>
            <dl className="space-y-2 text-sm">
              <div>
                <dt className="font-medium">Setup key</dt>
                <dd>
                  <Mono className="break-all select-all" aria-label="Setup key">
                    {enrol.secret}
                  </Mono>
                  <CopyKey text={enrol.secret} />
                </dd>
              </div>
              <div>
                <dt className="font-medium">otpauth link</dt>
                <dd>
                  <Mono className="break-all select-all">{enrol.otpauth_uri}</Mono>
                </dd>
              </div>
            </dl>
            <p className="text-xs text-muted-foreground">
              Confirm before {formatInstant(enrol.expires_at)} (<TimeLeft value={enrol.expires_at} />
              ).
            </p>
            <FormError message={codeError || factorError ? undefined : form} />
            <Field label={replacing ? 'Code from your new authenticator' : 'Code from your authenticator'} name="code" error={codeError}>
              {(p) => <Input {...p} inputMode="numeric" autoComplete="one-time-code" autoFocus value={d.code} onChange={(e) => f.set({ code: e.target.value })} />}
            </Field>
            {replacing && <CurrentFactorField value={d.factor} onChange={(factor) => f.set({ factor })} error={factorError} />}
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}

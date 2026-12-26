import { useState } from 'react'
import { apiFetch, splitErrors } from '@/lib/api'
import { api } from '@/lib/auth'
import { sentence } from '@/lib/format'
import { useSave } from '@/lib/saves'
import { useSheetForm } from '@/lib/sheet-form'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { Sheet, SheetContent } from '@/components/sheet'

/** Changes the person's own password, or sets the first one. It lives in this sheet's state only. */
export function OwnPasswordSheet({ first, onClose, onDone }: { first: boolean; onClose: () => void; onDone: (sessionsEnded: number) => void }) {
  const [mismatch, setMismatch] = useState<string>()
  // The password is read at the press: a save that waits for the network sends what was checked then.
  const mut = useSave<{ sessions_ended: number }, string>({
    what: 'The password',
    gcTime: 0,
    mutationFn: (password) => apiFetch(api('/auth/password'), { method: 'PUT', json: { password }, leaveTold: true }),
    onSuccess: (r) => onDone(r.sessions_ended),
  })
  const f = useSheetForm<object, { password: string; again: string }>({
    latest: undefined,
    draftOf: () => ({ password: '', again: '' }),
    members: { password: { label: 'New password', written: () => undefined }, again: { label: 'Repeat the new password', written: () => undefined } },
    error: mut.error,
    pending: mut.isPending,
    save: mut.tracked,
    onClose,
  })
  const { password, again } = f.v
  const { fields, form } = splitErrors(mut.error, ['password'])
  const label = first ? 'Set password' : 'Change password'
  return (
    <Sheet open onOpenChange={f.onOpenChange}>
      {f.closeQuestion}
      <SheetContent
        title={first ? 'Set a password' : 'Change password'}
        description="Your other sessions are signed out. This one stays."
        form={{
          ...f.form,
          onSubmit: (e) => {
            e.preventDefault()
            if (mut.isPending) return
            if (password !== again) {
              setMismatch('The two passwords do not match.')
              return f.refused()
            }
            setMismatch(undefined)
            mut.mutate(password)
          },
        }}
        footer={
          <>
            <Button type="button" variant="outline" onClick={f.cancel}>
              Cancel
            </Button>
            <Button type="submit" disabled={mut.isPending}>
              {mut.isPending ? 'Saving…' : label}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormError message={form && sentence(form)} />
          <Field label="New password" name="password" error={fields.password && sentence(fields.password)}>
            {(p) => (
              <Input
                {...p}
                type="password"
                autoComplete="new-password"
                data-autofocus=""
                readOnly={mut.isPending}
                value={password}
                onChange={(e) => {
                  f.set({ password: e.target.value })
                  mut.reset()
                }}
              />
            )}
          </Field>
          <Field label="Repeat the new password" name="again" error={mismatch}>
            {(p) => (
              <Input
                {...p}
                type="password"
                autoComplete="new-password"
                readOnly={mut.isPending}
                value={again}
                onChange={(e) => {
                  f.set({ again: e.target.value })
                  setMismatch(undefined)
                }}
              />
            )}
          </Field>
        </div>
      </SheetContent>
    </Sheet>
  )
}

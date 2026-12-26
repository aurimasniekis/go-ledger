import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch, setReauthHandler, splitErrors, withoutNoChangeClaim, type ReauthWords } from '@/lib/api'
import { api } from '@/lib/auth'
import { goToAsTold, methodsQuery, navigation } from '@/lib/oidc'
import { useSessionEnd } from '@/lib/session-end'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'

/**
 * Prompts for the password when the API answers reauthentication_required (ADR-0026 §7), then lets
 * the failed request run again once. It registers itself with the API client, so no caller handles
 * the status. Cancelling resolves false and the original action fails with the server's message.
 * It lives inside the signed-in layout, so it also serves the enrolment-only gate.
 */
export function ReauthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const waiters = useRef<((ok: boolean) => void)[]>([])
  /** Set while every request waiting on the prompt is a page's own save (ApiInit.leaveTold). */
  const told = useRef(true)
  /** The words of the one request that asks; several at once get the general ones. Only a deletion has its own. */
  const [words, setWords] = useState<ReauthWords>()
  const [password, setPassword] = useState('')
  // With passwords off the prompt re-authenticates at the identity provider instead. An unreadable
  // answer keeps the password prompt.
  const methods = useQuery(methodsQuery)
  const passwordOff = methods.data?.password.enabled === false

  const settle = useCallback((ok: boolean) => {
    const w = waiters.current
    waiters.current = []
    told.current = true
    setOpen(false)
    setPassword('')
    w.forEach((r) => r(ok))
  }, [])

  // A session that ends has nothing left to confirm: the prompt closes and whatever waits on it gives up.
  const { over } = useSessionEnd()
  useEffect(() => {
    if (!over) return
    const w = waiters.current
    waiters.current = []
    w.forEach((r) => r(false))
  }, [over])

  // Leaving the page with the prompt open must not strand the requests waiting on it.
  useEffect(
    () => () => {
      const w = waiters.current
      waiters.current = []
      w.forEach((r) => r(false))
    },
    [],
  )

  const check = useMutation({
    meta: { readOnly: true },
    // Read at the press: a check that waits for the network sends the password that was confirmed. Not kept afterwards.
    gcTime: 0,
    mutationFn: (password: string) => apiFetch(api('/auth/reauthenticate'), { method: 'POST', json: { password }, noReauth: true }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['session'] })
      check.reset()
      settle(true)
    },
  })
  const { reset: resetCheck } = check
  // A refusal makes the dialog taller: on a small screen with large text the buttons would leave it without showing that
  // they are there.
  const buttons = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (check.error) buttons.current?.scrollIntoView?.({ block: 'nearest' })
  }, [check.error])
  useEffect(() => {
    setReauthHandler(
      (leaveTold, own) =>
        new Promise<boolean>((resolve) => {
          if (own?.gone?.aborted) return resolve(false)
          // Several requests may need it at once: one prompt serves them all.
          told.current &&= leaveTold
          setWords(waiters.current.length === 0 ? own : undefined)
          own?.onAsk?.(true)
          const waiter = (ok: boolean) => {
            own?.onAsk?.(false)
            resolve(ok)
          }
          waiters.current.push(waiter)
          own?.gone?.addEventListener('abort', () => {
            const i = waiters.current.indexOf(waiter)
            if (i < 0) return
            waiters.current.splice(i, 1)
            waiter(false)
            // Nothing else waits on the prompt: it closes, over whatever page the person went to.
            if (waiters.current.length === 0) {
              resetCheck()
              settle(false)
            }
          })
          setOpen(true)
        }),
    )
    return () => setReauthHandler(null)
  }, [settle, resetCheck])

  const provider = useMutation({
    meta: { readOnly: true },
    mutationFn: async () => {
      const here = window.location.pathname + window.location.search
      const r = await apiFetch<{ authorization_url: string }>(api('/auth/oidc/reauthenticate'), {
        method: 'POST',
        json: { return_to: here.startsWith('/sign-in') ? '/' : here },
        noReauth: true,
      })
      // Only for a page's own save: for anything else, unsaved edits still get the browser's prompt (ADR-0108).
      if (told.current) goToAsTold(r.authorization_url)
      else navigation.goTo(r.authorization_url)
    },
  })
  const { fields, form } = splitErrors(check.error, ['password'])

  return (
    <>
      {children}
      <Dialog
        open={open && !over}
        onOpenChange={(o) => {
          if (!o && !check.isPending) {
            check.reset()
            settle(false)
          }
        }}
      >
        <DialogContent
          data-reauth
          // Closer together on a 320 px phone at 200 % text, so that the buttons below the field show their upper edge.
          className="space-y-[min(1rem,5vw)]"
          title={passwordOff ? 'Confirm with your identity provider' : 'Confirm your password'}
          description={
            words
              ? passwordOff
                ? words.provider
                : words.text
              : passwordOff
                ? 'This action needs a recent sign-in at your identity provider. Your change has not been made yet; you will be sent there and back, then can repeat it.'
                : 'This action needs a recent password check. Your change has not been made yet; it runs as soon as you confirm.'
          }
        >
          {methods.isPending ? (
            <p role="status" className="text-sm">
              Checking how you can confirm…
            </p>
          ) : passwordOff ? (
            <div className="space-y-4">
              <FormError message={words && provider.error ? withoutNoChangeClaim(provider.error.message) : provider.error?.message} />
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    provider.reset()
                    settle(false)
                  }}
                >
                  Cancel
                </Button>
                <Button type="button" disabled={provider.isPending} onClick={() => provider.mutate()}>
                  {provider.isPending ? 'Starting…' : 'Continue to your provider'}
                </Button>
              </div>
            </div>
          ) : (
          <form
            className="space-y-[min(1rem,5vw)]"
            onSubmit={(e) => {
              e.preventDefault()
              check.mutate(password)
            }}
          >
            <FormError message={words && form ? withoutNoChangeClaim(form) : form} />
            <Field label="Password" name="password" error={fields.password}>
              {(p) => (
                <Input
                  {...p}
                  type="password"
                  autoComplete="current-password"
                  required
                  readOnly={check.isPending}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              )}
            </Field>
            <div ref={buttons} className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={check.isPending}
                onClick={() => {
                  check.reset()
                  settle(false)
                }}
              >
                Cancel
              </Button>
              <Button type="submit" variant={words?.destructive ? 'destructive' : 'default'} disabled={check.isPending || password === ''}>
                {check.isPending ? 'Checking…' : (words?.confirm ?? 'Confirm')}
              </Button>
            </div>
          </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}

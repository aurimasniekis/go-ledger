import { useMutation } from '@tanstack/react-query'
import { Link, useRouterState } from '@tanstack/react-router'
import { ApiError, apiFetch } from '@/lib/api'
import { api } from '@/lib/auth'
import { navigation } from '@/lib/oidc'
import { Button } from '@/components/ui/button'
import { Mono } from '@/components/mono'
import { Notice } from '@/components/notice'

// The sign-in lock-out guard (ADR-0066 point 19a) as the settings screens present it. The server decides every one of
// these checks; the texts here only explain the refusals and the steps, and never repeat a value.

export const PASSWORD_KEY = 'auth.password.enabled'

/** The refusal codes the guard produces, for the screens that explain them. */
export const CREDENTIAL_REFUSAL = 'passwords_required_for_credential_change'

/** Whether an error is the guard's 400 validation_failed about turning password sign-in off (it names auth.password.enabled). */
export function isLockOutRefusal(e: unknown): e is ApiError {
  return e instanceof ApiError && e.code === 'validation_failed' && e.errors.some((x) => x.field === PASSWORD_KEY)
}
export const isCredentialRefusal = (e: unknown): e is ApiError => e instanceof ApiError && e.code === CREDENTIAL_REFUSAL

/** The guard asks for a single-sign-on authentication ("a single sign-on", "single sign-on after the credential change"). */
const wantsSso = (e: ApiError) => e.errors.some((x) => x.field === PASSWORD_KEY && /single sign-on/.test(x.message) && /(sign in|sign-on:|re-authenticate)/.test(x.message))

/** Starts a re-authentication at the identity provider and leaves for it: the person comes back to this page. */
export function SsoReauthButton({ label = 'Re-authenticate with single sign-on' }: { label?: string }) {
  const here = useRouterState({ select: (s) => s.location.href })
  const m = useMutation({
    mutationFn: async () => {
      const r = await apiFetch<{ authorization_url: string }>(api('/auth/oidc/reauthenticate'), { method: 'POST', json: { return_to: here }, noReauth: true })
      navigation.goTo(r.authorization_url)
    },
  })
  return (
    <span className="inline-flex max-w-full flex-col gap-1">
      <Button type="button" variant="outline" size="sm" className="h-auto min-h-8 max-w-full whitespace-normal py-1 text-center" disabled={m.isPending} onClick={() => m.mutate()}>
        {m.isPending ? 'Starting…' : label}
      </Button>
      {m.isError && (
        <span role="alert" className="text-xs text-status-error">
          {m.error.message}
        </span>
      )}
    </span>
  )
}

/** What to do after a refused write, shown next to the server's own message. */
export function GuardHelp({ error }: { error: unknown }) {
  if (isCredentialRefusal(error)) {
    return (
      <div role="note" className="space-y-2 rounded-md border border-border bg-surface p-3 text-sm" data-guard-help="credentials">
        <p className="font-medium">Nothing was changed.</p>
        <p>
          While password sign-in is off the identity provider cannot confirm new client credentials before they are stored, so Ledger refuses to change them. Turn password sign-in on first,
          change the credentials, check them with a single sign-on, then turn password sign-in off again.
        </p>
        <p>
          <Link to="/admin/settings/$group" params={{ group: 'auth' }} className="underline">Open the sign-in settings</Link>
        </p>
      </div>
    )
  }
  if (isLockOutRefusal(error)) {
    return (
      <div role="note" className="space-y-2 rounded-md border border-border bg-surface p-3 text-sm" data-guard-help="lock-out">
        <p className="font-medium">Nothing was changed: this write could lock everyone out.</p>
        <p>
          Password sign-in can only be turned off while single sign-on works for you: it is enabled with a client secret that opens, your account is linked to the issuer, you signed in or
          re-authenticated with single sign-on a moment ago (a password check does not count), and the provider answers.
        </p>
        {wantsSso(error) && (
          <p>
            <SsoReauthButton />
            <span className="ml-2 text-xs text-muted-foreground">You return to this page afterwards; the form is empty, so enter the change again.</span>
          </p>
        )}
      </div>
    )
  }
  return null
}

/** The four steps of changing the client credentials, and the one the screen is at. */
export function RotationSteps({ passwordOn, ssoOn }: { passwordOn: boolean | undefined; ssoOn: boolean | undefined }) {
  return (
    <section aria-labelledby="rotation-title" className="space-y-2 rounded-md border border-border bg-surface p-3 text-sm" data-rotation>
      <h2 id="rotation-title" className="font-semibold">Changing the client credentials, in four steps</h2>
      <ol className="list-decimal space-y-1 pl-5">
        <li>
          Turn password sign-in <strong>on</strong> in the <Link to="/admin/settings/$group" params={{ group: 'auth' }} className="underline">sign-in settings</Link>
          {passwordOn === true ? ' (it is on now).' : passwordOn === false ? ' (it is off now: do this first).' : '.'} While it is off, the credentials cannot be changed.
        </li>
        <li>Change the client ID, client secret, redirect URL or scopes here.</li>
        <li>
          Sign in again with single sign-on, or re-authenticate with it, to show the new credentials work.
          {ssoOn ? (
            <>
              {' '}
              <SsoReauthButton />
            </>
          ) : null}
        </li>
        <li>Turn password sign-in off again in the sign-in settings. Ledger checks that single sign-on works for you, and that you signed in with it after the change.</li>
      </ol>
      <p className="text-xs text-muted-foreground">
        The way back after a mistake: set <Mono>LEDGER_AUTH_PASSWORD_ENABLED=true</Mono> in the environment and restart, or run <Mono>ledger auth recovery-sign-in</Mono> on the host.
      </p>
    </section>
  )
}

/** Shown on the auth page above the password switch. */
export function PasswordGuardNote() {
  return (
    <Notice>
      Turning password sign-in off needs single sign-on to be usable by you, checked when you save: a recent single sign-on, your account linked to the issuer and the provider answering.
      Without them the save is refused and nothing changes. Turning it back on is never checked.
    </Notice>
  )
}

import { useMutation } from '@tanstack/react-query'
import { Link, useRouterState } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { ApiError, apiFetch } from '@/lib/api'
import { api } from '@/lib/auth'
import { goToAsTold, navigation } from '@/lib/oidc'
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

/**
 * Starts a re-authentication at the identity provider and leaves for it: the person comes back to this page. In a narrow
 * container (320 px with 200 % text) it takes the whole width, so its longest word stays inside it.
 */
export function SsoReauthButton({ label = 'Re-authenticate with single sign-on', told = false }: { label?: string; /** The text beside it says that the form will be empty afterwards, so leaving asks nothing more. */ told?: boolean }) {
  const here = useRouterState({ select: (s) => s.location.href })
  const m = useMutation({
    meta: { readOnly: true },
    mutationFn: async () => {
      const r = await apiFetch<{ authorization_url: string }>(api('/auth/oidc/reauthenticate'), { method: 'POST', json: { return_to: here }, noReauth: true })
      if (told) goToAsTold(r.authorization_url)
      else navigation.goTo(r.authorization_url)
    },
  })
  return (
    <span className="inline-flex max-w-full flex-col gap-1 @max-[14rem]:w-full">
      <Button type="button" variant="outline" size="sm" className="h-auto min-h-8 max-w-full whitespace-normal py-1 text-center @max-[14rem]:px-1" disabled={m.isPending} onClick={() => m.mutate()}>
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

const HELP = '@container space-y-2 rounded-xl border border-border bg-surface px-4 py-3 text-sm [overflow-wrap:anywhere]'

/** What to do after a refused write, shown next to the server's own message. */
export function GuardHelp({ error }: { error: unknown }) {
  if (isCredentialRefusal(error)) {
    return (
      <div role="note" className={HELP} data-guard-help="credentials">
        <p className="font-medium">Nothing was changed.</p>
        <p>
          While password sign-in is off the identity provider cannot confirm new client credentials before they are stored, so Ledger refuses to change them. Turn password sign-in on first,
          change the credentials, check them with a single sign-on, then turn password sign-in off again.
        </p>
        <p>
          <Link to="/admin/settings/$group" params={{ group: 'auth' }} className="text-link underline">Open the sign-in settings</Link>
        </p>
      </div>
    )
  }
  if (isLockOutRefusal(error)) {
    return (
      <div role="note" className={HELP} data-guard-help="lock-out">
        <p className="font-medium">Nothing was changed: this write could lock everyone out.</p>
        <p>
          Password sign-in can only be turned off while single sign-on works for you: it is enabled with a client secret that opens, your account is linked to the issuer, you signed in or
          re-authenticated with single sign-on a moment ago (a password check does not count), and the provider answers.
        </p>
        {wantsSso(error) && (
          <p>
            <SsoReauthButton told />
            <span className="ml-2 text-xs text-muted-foreground">You return to this page afterwards; the form is empty, so enter the change again.</span>
          </p>
        )}
      </div>
    )
  }
  return null
}

/**
 * The four steps of changing the client credentials, and the one the screen is at: a disclosure under the Client
 * credentials card. While password sign-in is off it is open, since step 1 has to come first.
 */
export function RotationSteps({ passwordOn, ssoOn }: { passwordOn: boolean | undefined; ssoOn: boolean | undefined }) {
  return (
    <details open={passwordOn === false} className="group border-t border-border px-4 py-2 text-small sm:px-5" data-rotation>
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-sm font-medium text-link focus-visible:outline-2 focus-visible:outline-ring max-lg:min-h-11 [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-4 shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none" />
        <span className="min-w-0 [overflow-wrap:anywhere]">Changing the client credentials, in four steps</span>
      </summary>
      <div className="@container">
      <ol className="list-decimal space-y-1.5 py-2 pl-10 @max-[14rem]:pl-[36px]" aria-label="Changing the client credentials, in four steps">
        <li>
          Turn password sign-in on in <Link to="/admin/settings/$group" params={{ group: 'auth' }} className="text-link underline">Sign-in and sessions</Link>
          {passwordOn === true ? '. It is on now.' : passwordOn === false ? '. It is off now: do this first.' : '.'} While it is off, the credentials cannot be changed.
        </li>
        <li>Change the client ID, client secret, redirect URL or scopes here.</li>
        <li>
          Sign in again with single sign-on, or re-authenticate with it, to show the new credentials work.
          {ssoOn ? (
            <span className="mt-1.5 block @max-[14rem]:-ml-[36px]">
              <SsoReauthButton />
            </span>
          ) : null}
        </li>
        <li>Turn password sign-in off again. Ledger checks that single sign-on works for you, and that you signed in with it after the change.</li>
      </ol>
      </div>
      <p className="pb-2 pl-6 text-xs text-muted-foreground [overflow-wrap:anywhere]">
        Locked out? Set <Mono>LEDGER_AUTH_PASSWORD_ENABLED=true</Mono> in the environment and restart, or run <Mono>ledger auth recovery-sign-in</Mono> on the host.
      </p>
    </details>
  )
}

/** Shown on the sign-in page above the password switch. */
export function PasswordGuardNote() {
  return (
    <Notice className="mb-4 rounded-xl border">
      Password sign-in can be turned off only while single sign-on works for you. Ledger checks when you save, and refuses the change otherwise.
    </Notice>
  )
}

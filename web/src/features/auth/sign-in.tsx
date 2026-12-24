import { useEffect, useRef, useState, type RefObject } from 'react'
import { Navigate, useRouter } from '@tanstack/react-router'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ApiError, apiFetch, splitErrors } from '@/lib/api'
import { api, useSession, useStartSession } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import type { CurrentSession, SecondFactorChallenge } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/field'
import { focusFirstInvalid } from '@/components/form-parts'
import { Message, SignedOutPage } from '@/components/signed-out'
import { Skeleton } from '@/components/skeleton'
import { problem } from '@/features/auth/problem'
import { FALLBACK_METHODS, methodsQuery, navigation, oidcErrorMessage, recoveryErrorMessage } from '@/lib/oidc'
import { keepForWayBack, wayBackOwner } from '@/lib/page-person'
import { safeRedirect } from '@/lib/way-back'
import { forgetLateSaves, readLateSaves, type LateSaves } from '@/lib/sign-out'

/** What the sign-in page's history entry keeps: the id of the person its way back belongs to. Not in the address. */
type WayBackState = { wayBackOwner?: string }

/**
 * The second-factor challenge the single-sign-on callback leaves in the address fragment
 * (/sign-in?step=second_factor#second_factor=<token>). It is removed from the address bar at once so it is not kept in history.
 */
function takeFragmentChallenge(): SecondFactorChallenge | null {
  const m = /^#second_factor=(.+)$/.exec(window.location.hash)
  if (!m) return null
  let token: string
  try {
    token = decodeURIComponent(m[1] ?? '')
  } catch {
    return null
  }
  const params = new URLSearchParams(window.location.search)
  params.delete('step')
  const rest = params.toString()
  window.history.replaceState(window.history.state, '', window.location.origin + window.location.pathname + (rest ? `?${rest}` : ''))
  return { second_factor_required: true, challenge: token, methods: ['totp', 'recovery_code'] }
}

/** The notes the sign-in address can ask for by name (?notice=). */
const NOTICES = {
  session_ended: 'Your session ended. Sign in again to return to the page you were on.',
  bank_incomplete: 'The bank connection was not completed because your session had ended. Sign in, then start connecting the bank again from Connections.',
  signed_out: 'You signed out.',
}
export type Notice = keyof typeof NOTICES
/** Changes made while a sign-out was out, which its asking could not cover (lib/sign-out). */
function lateText({ count: n, disabled }: LateSaves) {
  const what = n === 1 ? '1 change' : `${n} changes`
  const were = n === 1 ? 'was' : 'were'
  // A disabled account cannot sign in to check.
  if (disabled) return `Your account is disabled. ${what} made meanwhile ${were} not confirmed as saved.`
  return `You signed out. ${what} made while you were signing out ${were} not confirmed as saved. Check ${n === 1 ? 'it' : 'them'} after you sign in.`
}
export const isNotice = (v: unknown): v is Notice => typeof v === 'string' && Object.hasOwn(NOTICES, v)

// Ledger often runs on the same machine, so sign-in is sent also when the browser reports no network. The mutation, which
// holds what was typed, is dropped as soon as its form is gone.
const SEND = { networkMode: 'always', gcTime: 0 } as const
const FIELD = 'h-11 text-base'
const WIDE = 'min-h-11 w-full aria-disabled:opacity-50'

/**
 * A step starts at the top of the page with its first field focused. The focus does not scroll: with large text on a small
 * screen it would push the heading and the message out of view. The first key pressed brings the field into view.
 */
function useStepStart(root: RefObject<HTMLElement | null>, name: string, on = true) {
  useEffect(() => {
    window.scrollTo(0, 0)
    if (on) root.current?.querySelector<HTMLElement>(`input[name=${name}]`)?.focus({ preventScroll: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per step
  }, [name])
}

/** Back to a refused field, its text selected, so typing replaces it. */
function retype(root: HTMLElement | null, name: string) {
  const input = root?.querySelector<HTMLInputElement>(`input[name=${name}]`)
  input?.focus()
  input?.select()
}

export function SignInPage({ redirect, oidcError, recoveryError, notice }: { redirect?: string; oidcError?: string; recoveryError?: string; notice?: Notice }) {
  const session = useSession()
  const start = useStartSession()
  const methods = useQuery(methodsQuery)
  const online = useOnline()
  const [challenge, setChallenge] = useState<SecondFactorChallenge | null>(takeFragmentChallenge)
  const [username, setUsername] = useState('')
  const [late] = useState(readLateSaves)
  useEffect(forgetLateSaves, [])
  // What the person arrived with. The first answer to something they do here takes its place.
  const [arrival, setArrival] = useState<{ tone: 'note' | 'error'; text: string } | null>(() => {
    if (oidcError) return { tone: 'error', text: oidcErrorMessage(oidcError) }
    if (recoveryError) return { tone: 'error', text: recoveryErrorMessage(recoveryError) }
    if (late) return { tone: 'error', text: lateText(late) }
    return notice ? { tone: 'note', text: NOTICES[notice] } : null
  })
  const target = safeRedirect(redirect)
  // The way back belongs to one person (ADR-0117). Read once: the history entry keeps the answer for Back and reload,
  // and by then the tab may have held somebody else.
  const { history } = useRouter()
  const [owner] = useState(() => (target === '/' ? null : ((history.location.state as WayBackState).wayBackOwner ?? wayBackOwner())))
  const signedIn = !!session.data
  useEffect(() => {
    // Not once signed in: this would undo the navigation away.
    if (owner === null || signedIn) return
    keepForWayBack(owner)
    const { pathname, search, state } = history.location
    if ((state as WayBackState).wayBackOwner !== owner) history.replace(pathname + search, { ...state, wayBackOwner: owner })
  }, [owner, signedIn, history])

  if (session.data) return <Navigate to={owner !== null && owner !== session.data.user_id ? '/' : target} replace />
  if (challenge) {
    return (
      <SecondFactorStep
        challenge={challenge}
        onDone={start}
        onRestart={(over) => {
          setChallenge(null)
          setArrival(over ? { tone: 'error', text: 'That sign-in ran out of time or of tries. Start again.' } : null)
        }}
      />
    )
  }
  if (methods.isPending) {
    return (
      <SignedOutPage title="Sign in">
        <div role="status" className="space-y-4">
          <span className="sr-only">Loading the ways to sign in…</span>
          <Skeleton className="h-11 rounded-xl" />
          <Skeleton className="h-11 rounded-xl" />
          <Skeleton className="h-11 rounded-xl" />
        </div>
      </SignedOutPage>
    )
  }
  const { password, oidc } = methods.data ?? FALLBACK_METHODS
  const provider = oidc.enabled && oidc.authorize_url ? { name: oidc.name ?? 'single sign-on', url: oidc.authorize_url } : null
  return (
    <SignedOutPage title="Sign in" lead={provider && !password.enabled ? `You continue at ${provider.name} and come back here.` : undefined}>
      {!online && <Message tone="note">Your device is offline. If Ledger runs on another machine, sign in when the connection is back.</Message>}
      {arrival && (
        <Message tone={arrival.tone} takeFocus={arrival.tone === 'error'} id="arrival">
          {arrival.text}
        </Message>
      )}
      {password.enabled && (
        <PasswordStep
          username={username}
          setUsername={setUsername}
          describedBy={arrival?.tone === 'note' ? 'arrival' : undefined}
          takeFocus={arrival?.tone !== 'error'}
          onAnswer={() => setArrival(null)}
          onChallenge={setChallenge}
          onDone={start}
        />
      )}
      {provider && (
        <div className="space-y-4">
          {password.enabled && (
            <p className="flex items-center gap-3 text-small text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">or</p>
          )}
          <ProviderButton name={provider.name} href={`${provider.url}?return_to=${encodeURIComponent(target)}`} primary={!password.enabled} takeFocus={!password.enabled && !arrival} />
        </div>
      )}
      {!password.enabled && !provider && (
        <Message tone="error" takeFocus={!arrival}>
          No sign-in method is available. Ask whoever runs this Ledger.
        </Message>
      )}
    </SignedOutPage>
  )
}

function ProviderButton({ name, href, primary, takeFocus }: { name: string; href: string; primary: boolean; takeFocus: boolean }) {
  const [opening, setOpening] = useState(false)
  useEffect(() => {
    if (!opening) return
    // Back from the provider the browser may show this page as it was left; and a departure can also be stopped.
    const again = () => setOpening(false)
    window.addEventListener('pageshow', again)
    const t = setTimeout(again, 10_000)
    return () => {
      window.removeEventListener('pageshow', again)
      clearTimeout(t)
    }
  }, [opening])
  return (
    <Button
      type="button"
      variant={primary ? 'default' : 'outline'}
      className={WIDE}
      autoFocus={takeFocus}
      aria-disabled={opening || undefined}
      onClick={() => {
        if (opening) return
        setOpening(true)
        navigation.goTo(href)
      }}
    >
      <span className="min-w-0 [overflow-wrap:anywhere]">{opening ? `Opening ${name}…` : `Sign in with ${name}`}</span>
    </Button>
  )
}

function PasswordStep({
  username,
  setUsername,
  describedBy,
  takeFocus,
  onAnswer,
  onChallenge,
  onDone,
}: {
  username: string
  setUsername: (s: string) => void
  describedBy?: string
  takeFocus: boolean
  onAnswer: () => void
  onChallenge: (c: SecondFactorChallenge) => void
  onDone: (s: CurrentSession) => void
}) {
  const [password, setPassword] = useState('')
  const [local, setLocal] = useState<{ username?: string; password?: string }>({})
  const ref = useRef<HTMLFormElement>(null)
  useStepStart(ref, 'username', takeFocus)
  const m = useMutation({
    ...SEND,
    mutationFn: () => apiFetch<CurrentSession | SecondFactorChallenge>(api('/auth/sign-in'), { method: 'POST', json: { username, password } }),
    onSuccess: (r) => {
      setPassword('')
      if ('second_factor_required' in r) onChallenge(r)
      else onDone(r)
    },
    onError: (e) => {
      onAnswer()
      if (e instanceof ApiError && e.code === 'invalid_credentials') retype(ref.current, 'password')
    },
  })
  useEffect(() => void focusFirstInvalid(ref.current), [local, m.error])
  const { fields, form } = splitErrors(m.error, ['username', 'password'])
  const err = { ...fields, ...local }
  const refused = m.error instanceof ApiError && m.error.code === 'invalid_credentials'
  // One text for every refusal, whatever the server says: it must not tell whether the username exists.
  const text = refused ? 'The username or password is incorrect.' : problem(m.error, form)
  const by = (...ids: (string | undefined)[]) => ids.filter(Boolean).join(' ') || undefined
  return (
    <form
      ref={ref}
      className="space-y-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        if (m.isPending) return
        const l = {
          username: username.trim() ? undefined : 'Enter your username.',
          password: password ? undefined : 'Enter your password.',
        }
        setLocal(l)
        if (l.username || l.password) m.reset()
        else m.mutate()
      }}
    >
      {text && (
        <Message tone="error" id="refused" takeFocus={!refused}>
          {text}
        </Message>
      )}
      <Field className="space-y-1.5" label="Username" name="username" error={err.username}>
        {(p) => (
          <Input
            {...p}
            aria-describedby={by(p['aria-describedby'], describedBy)}
            className={FIELD}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        )}
      </Field>
      <Field className="space-y-1.5" label="Password" name="password" error={err.password}>
        {(p) => (
          <Input
            {...p}
            aria-describedby={by(p['aria-describedby'], refused ? 'refused' : undefined)}
            className={FIELD}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        )}
      </Field>
      <Button type="submit" className={WIDE + ' mt-1'} aria-disabled={m.isPending || undefined}>
        {m.isPending ? 'Signing in…' : 'Sign in'}
      </Button>
    </form>
  )
}

function SecondFactorStep({
  challenge,
  onDone,
  onRestart,
}: {
  challenge: SecondFactorChallenge
  onDone: (s: CurrentSession) => void
  onRestart: (over: boolean) => void
}) {
  const [recovery, setRecovery] = useState(false)
  const [value, setValue] = useState('')
  const [local, setLocal] = useState<{ text?: string }>({})
  const ref = useRef<HTMLFormElement>(null)
  const name = recovery ? 'recovery_code' : 'code'
  useStepStart(ref, name)
  const m = useMutation({
    ...SEND,
    mutationFn: () => apiFetch<CurrentSession>(api('/auth/sign-in/second-factor'), { method: 'POST', json: { challenge: challenge.challenge, [name]: value } }),
    onSuccess: onDone,
    onError: (e) => {
      if (!(e instanceof ApiError)) return
      // An unknown, expired or used-up challenge: the first step starts over.
      if (e.code === 'unauthenticated') onRestart(true)
      else if (e.code === 'invalid_second_factor') retype(ref.current, name)
    },
  })
  useEffect(() => void focusFirstInvalid(ref.current), [local])
  const wrong = m.error instanceof ApiError && m.error.code === 'invalid_second_factor'
  const { fields, form } = splitErrors(m.error, [name])
  const refused = recovery ? 'That recovery code is not valid.' : 'That code is not valid. Check it, or wait for the next one.'
  const fieldMsg = local.text ?? (wrong ? refused : fields[name])
  const text = fieldMsg ? undefined : problem(m.error, form)
  // A refusal brings the whole field into view, label to message: with large text on a small screen the focus, which is
  // already on the field, leaves the message below the screen. After the focus effects above.
  useEffect(() => {
    ref.current?.querySelector('[aria-invalid="true"]')?.parentElement?.scrollIntoView?.({ block: 'nearest' })
  }, [local, m.error])
  const until = challenge.expires_at ? `, by ${new Date(challenge.expires_at).toISOString().slice(11, 16)} UTC` : ''
  return (
    <SignedOutPage title={recovery ? 'Enter a recovery code' : 'Enter your code'} lead={`The first step is done. Finish within five minutes${until}.`}>
      <form
        ref={ref}
        className="space-y-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          if (m.isPending) return
          if (!value.trim()) {
            m.reset()
            return setLocal({ text: recovery ? 'Enter a recovery code.' : 'Enter the 6-digit code.' })
          }
          setLocal({})
          m.mutate()
        }}
      >
        {text && (
          <Message tone="error" takeFocus>
            {text}
          </Message>
        )}
        <Field
          key={name}
          className="space-y-1.5"
          label={recovery ? 'Recovery code' : 'Authenticator code'}
          name={name}
          hint={recovery ? 'One of the 16-character codes you saved. Each works once.' : 'The 6 digits your authenticator app shows for Ledger.'}
          error={fieldMsg}
        >
          {(p) => (
            <Input
              {...p}
              className={recovery ? FIELD + ' font-mono uppercase' : 'h-12 px-[min(1rem,4vw)] text-[min(1.25rem,9vw)] font-semibold tracking-[0.3em] tabular-nums'}
              // Not one-time-code for a recovery code: a password manager would put the six digits there.
              autoComplete={recovery ? 'off' : 'one-time-code'}
              inputMode={recovery ? 'text' : 'numeric'}
              autoCapitalize={recovery ? 'characters' : undefined}
              spellCheck={false}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
        </Field>
        <Button type="submit" className={WIDE} aria-disabled={m.isPending || undefined}>
          {m.isPending ? 'Verifying…' : 'Verify'}
        </Button>
        <div className="-mx-3 -mb-2 flex flex-wrap justify-between gap-x-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-left text-link"
            onClick={() => {
              setRecovery(!recovery)
              setValue('')
              setLocal({})
              m.reset()
            }}
          >
            {recovery ? 'Use an authenticator code' : 'Use a recovery code'}
          </Button>
          <Button type="button" variant="ghost" size="sm" className="text-left text-link" onClick={() => onRestart(false)}>
            Start over
          </Button>
        </div>
      </form>
    </SignedOutPage>
  )
}

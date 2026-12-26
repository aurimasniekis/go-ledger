import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Outlet, useLocation, useRouter, useRouterState } from '@tanstack/react-router'
import { focusManager, useQueryClient } from '@tanstack/react-query'
import { ApiError, setCsrfToken, setSessionLostHandler } from '@/lib/api'
import { useSession } from '@/lib/auth'
import { releasePerson } from '@/lib/page-person'
import { nameOf } from '@/lib/saves'
import { waitedAndOut } from '@/lib/query'
import { waitingIn } from '@/lib/sign-out'
import { freezePage } from '@/lib/freeze'
import { clearSecretFields, hasSentOut, hasUnsaved, holdPage, markSessionOver, noteNotSaved, noteStillOut, resetSessionEnd, sessionEnd, useSessionEnd } from '@/lib/session-end'
import { isSignInPath } from '@/lib/way-back'
import { SessionEndedNotice } from '@/components/session-ended-notice'
import { Button } from '@/components/ui/button'
import { Message, SignedOutPage, SignedOutWait } from '@/components/signed-out'
import { problem } from '@/features/auth/problem'
import { ReauthProvider } from '@/features/auth/reauth'

/** Where a session confined to two-factor enrolment may go (ADR-0030 §8). */
export const ENROLMENT_PATH = '/account/security'

/** Where a bank sends the user back after consent; its address carries a single-use code. */
export const BANK_CALLBACK_PATH = '/connections/callback'

/** What a bank's return carries (the callback page's Redirect). */
export interface BankReturn {
  state?: string
  code?: string
  error?: string
}

const HeldBankReturn = createContext<{ redirect: BankReturn; release: () => void } | null>(null)

/**
 * The bank's return for the callback page: the one RequireSession held in memory while the session check was failing,
 * else the address's own. A held return is released as soon as the page has it (the page keeps its own copy), so it
 * never outlives that visit and never re-enters the address, the history or a Referer.
 */
export function useBankReturn(search: BankReturn): BankReturn {
  const held = useContext(HeldBankReturn)
  useEffect(() => {
    held?.release()
  }, [held])
  return held?.redirect ?? search
}

/**
 * Splits the address a signed-out visitor was heading for into the path to return to and the provider
 * outcome (oidc_error) riding on it. The outcome describes the attempt that just ended, so it belongs on
 * the sign-in page; kept in the redirect it would show again after signing in, as if it were new. The
 * oidc marker (a confirmation) is dropped for the same reason.
 */
export function splitOutcome(href: string): { redirect: string; oidcError: string | undefined } {
  const url = new URL(href, 'http://localhost')
  const oidcError = url.searchParams.get('oidc_error') ?? undefined
  url.searchParams.delete('oidc')
  url.searchParams.delete('oidc_error')
  const query = url.searchParams.toString()
  return { redirect: url.pathname + (query ? `?${query}` : '') + url.hash, oidcError }
}

/**
 * The signed-in gate for every protected page: loading, signed out (to sign-in, remembering where
 * the user was going), confined to enrolment (to the enrolment page only), or open. The server
 * enforces all of it; this only keeps the UI from showing screens that would answer 401 or 403.
 * U1 should take over this layout together with the shell.
 */
export function RequireSession() {
  const s = useSession()
  // A bank's return held in memory while the session check is failing for a reason other than being signed out (the
  // address is cleaned at once), so "Try again" can still complete the connection. It never goes back into the address:
  // the callback page receives it through HeldBankReturn and releases it once it has it.
  const [held, setHeld] = useState<BankReturn | null>(null)
  const release = useCallback(() => setHeld(null), [])
  const heldValue = useMemo(() => (held ? { redirect: held, release } : null), [held, release])
  const loc = useLocation()
  // The router's own navigate is stable; the hook's changes with every location, which would restart a pending navigation.
  const { navigate, history } = useRouter()
  const qc = useQueryClient()
  const unauthorized = s.error instanceof ApiError && s.error.status === 401
  const signedOut = !s.data && unauthorized
  // The sign-in redirect keeps the place the user was going, without a fragment (the server's return_to refuses one).
  // A bank's return carries a single-use consent code: it is never kept anywhere, so the user is sent to Connections
  // with a notice that the connection was not completed.
  // Routes match case-insensitively and ignore a trailing slash, so the check does too.
  const bankReturn = loc.pathname.replace(/\/+$/, '').toLowerCase() === BANK_CALLBACK_PATH
  const failed = !s.data && !s.isPending && !signedOut
  // A retry without session data puts the query back to pending with no error. The last failure is kept, so the card,
  // its message and the focus stay while Ledger is asked again.
  const [lastFailure, setLastFailure] = useState<Error | null>(null)
  if (failed && s.error && s.error !== lastFailure) setLastFailure(s.error)
  if (s.data && lastFailure) setLastFailure(null)
  const href = bankReturn ? '/connections' : loc.pathname + loc.searchStr
  const toSignIn = useCallback(
    (notice?: 'session_ended') => {
      // The layout stays mounted for a moment after navigating away (signing out, say): never redirect from the sign-in
      // page itself. The history knows the new address before this layout does.
      if (isSignInPath(history.location.pathname)) return
      const { redirect, oidcError } = splitOutcome(href)
      void navigate({
        to: '/sign-in',
        search: { redirect, ...(oidcError ? { oidc_error: oidcError } : {}), ...(bankReturn ? { notice: 'bank_incomplete' } : notice ? { notice } : {}) },
        replace: true,
      })
    },
    [href, history, bankReturn, navigate],
  )
  // Once per place the user was going, not on every render.
  useEffect(() => {
    if (signedOut) toSignIn()
  }, [signedOut, toSignIn])

  // The session ended under an open page (it expired, or was ended elsewhere): the query keeps the session it had and
  // the 401 beside it (ADR-0036). With nothing typed the person goes to sign-in at once; else the page is kept,
  // read-only, until they choose to, or follow a link.
  useEffect(() => {
    setSessionLostHandler(() => void qc.invalidateQueries({ queryKey: ['session'] }))
    return () => setSessionLostHandler(null)
  }, [qc])
  const end = useSessionEnd()
  const [endedAt, setEndedAt] = useState<string>()
  const [leaving, setLeaving] = useState(false)
  // Only the server's own "unauthenticated" ends a session under an open page: a 401 without that code (a proxy in
  // between, say) is no answer about the session, and the page it would throw away cannot be had back.
  if (s.data && unauthorized && (s.error as ApiError).code === 'unauthenticated' && endedAt === undefined) setEndedAt(href)
  const ended = endedAt !== undefined
  // What was loaded for that session is dropped: the next sign-in, perhaps another user's, starts from nothing.
  const forget = useCallback(() => {
    void qc.cancelQueries()
    qc.clear()
    setCsrfToken(null)
    releasePerson()
    focusManager.setFocused(undefined)
    resetSessionEnd()
  }, [qc])
  const leave = useCallback(() => {
    setLeaving(true)
    forget()
    toSignIn('session_ended')
  }, [forget, toSignIn])
  const leaveNow = useRef(leave)
  useEffect(() => {
    leaveNow.current = leave
  })
  useEffect(() => {
    if (!ended) return
    markSessionOver()
    // What waits to be sent is never sent now, not after the same person signs in again and not as anybody else: it is
    // taken out of the queue, with what it holds, and named.
    const cache = qc.getMutationCache()
    for (const m of waitingIn(cache)) {
      noteNotSaved(nameOf(m))
      cache.remove(m)
    }
    // One that had waited and is out by now cannot be taken back, and its answer is not in yet.
    for (const m of cache.getAll().filter(waitedAndOut)) noteStillOut(m, nameOf(m))
    focusManager.setFocused(false)
    void qc.cancelQueries()
    clearSecretFields()
    // A moment for the forms to take the emptied fields, and for a secret shown once to be taken off the screen.
    const t = setTimeout(() => {
      if (hasUnsaved() || hasSentOut() || sessionEnd().removed || sessionEnd().notSaved.length > 0 || sessionEnd().notKnown.length > 0) holdPage(() => leaveNow.current())
      else leaveNow.current()
    }, 30)
    return () => clearTimeout(t)
  }, [ended, qc])
  const movedOn = ended && href !== endedAt
  useEffect(() => {
    if (!movedOn || leaving) return
    const t = setTimeout(() => leaveNow.current())
    return () => clearTimeout(t)
  }, [movedOn, leaving])
  useEffect(() => (end.held ? freezePage() : undefined), [end.held])
  // Left some other way while the page was kept.
  useEffect(
    () => () => {
      if (sessionEnd().over) forget()
    },
    [forget],
  )
  const confined = !!s.data?.two_factor.enrollment_required
  // Held only while the bank's return is still the page and the session check is still in doubt: a session confined to
  // enrolment, a sign-out or leaving the callback page each tell the user the connection was not completed, so the code
  // is dropped then and can never be used later (decision C-A6g-callback).
  if (held === null && failed && bankReturn && loc.searchStr) {
    const q = new URLSearchParams(loc.searchStr)
    const r: BankReturn = { state: q.get('state') ?? undefined, code: q.get('code') ?? undefined, error: q.get('error') ?? undefined }
    if (r.state || r.code || r.error) setHeld(r)
  }
  if (held !== null && (!bankReturn || confined || signedOut)) setHeld(null)
  const needsStrip = held !== null && bankReturn && !!loc.searchStr
  useEffect(() => {
    if (needsStrip) void navigate({ to: BANK_CALLBACK_PATH, search: {}, replace: true })
  }, [needsStrip, navigate])
  // As for the bank's return: the router matches the page with a trailing slash too, and does not navigate to drop it.
  const confinedAway = confined && loc.pathname.replace(/\/+$/, '') !== ENROLMENT_PATH
  // The address changes before the router swaps the page under <Outlet>: right after the redirect the old page is
  // still the one it would render.
  const shownPage = useRouterState({ select: (r) => r.matches[r.matches.length - 1]?.fullPath })
  // The code leaves the address first, on its own step, and only then does the session move on.
  const stripFirst = confinedAway && bankReturn && !!loc.searchStr
  useEffect(() => {
    if (stripFirst) void navigate({ to: BANK_CALLBACK_PATH, search: {}, replace: true })
    else if (confinedAway) void navigate({ to: ENROLMENT_PATH, search: {}, replace: true, state: (bankReturn ? { bankIncomplete: true } : {}) as never })
  }, [stripFirst, confinedAway, bankReturn, navigate])
  if (leaving || movedOn) return null
  if (s.data) {
    if (confined && (confinedAway || shownPage !== ENROLMENT_PATH)) {
      // The bank's code is not kept; the user is told the connection was not completed. A page mounted here again
      // would act on the old address: the callback page would send that code and redirect in a loop.
      return null
    }
    return (
      <ReauthProvider>
        <HeldBankReturn.Provider value={heldValue}>
          {/* Clear of the floating top bar; on a wide screen it stays in view while the page is scrolled (on a phone it would
              cover what there is to copy, and taking the focus already brings it into view). */}
          <SessionEndedNotice className="z-40 clear-both mb-4 lg:sticky lg:top-0" />
          <Outlet />
        </HeldBankReturn.Provider>
      </ReauthProvider>
    )
  }
  if (s.isPending && !lastFailure) return <SignedOutWait>Checking your session…</SignedOutWait>
  if (signedOut) return null
  return (
    <SignedOutPage title="Could not check your session">
      <Message key={s.errorUpdateCount} tone="error" takeFocus>
        {problem(s.error ?? lastFailure) ?? 'Something went wrong on this Ledger. Try again.'}
      </Message>
      <p className="text-sm text-muted-foreground">The page you asked for opens when Ledger answers.</p>
      <Button type="button" className="min-h-11 w-full aria-disabled:opacity-50" aria-disabled={s.isFetching || undefined} onClick={() => !s.isFetching && void s.refetch()}>
        {s.isFetching ? 'Trying again…' : 'Try again'}
      </Button>
    </SignedOutPage>
  )
}

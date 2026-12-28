import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CircleCheck, CircleDashed, CloudOff, EyeOff, History, KeyRound, Landmark, LoaderCircle, OctagonX, RefreshCw, type LucideIcon } from 'lucide-react'
import { ApiError, answerUnknown } from '@/lib/api'
import { isNetworkError } from '@/lib/connection'
import { SEP } from '@/lib/format'
import { useReportingZone } from '@/lib/reporting-zone'
import { cn } from '@/lib/utils'
import { calendarDateIn } from '@/lib/zone'
import { Band } from '@/components/band'
import { Breadcrumb } from '@/components/breadcrumb'
import { Card, Section } from '@/components/card'
import { Facts } from '@/components/facts'
import { DateText } from '@/components/formatted'
import { Mono } from '@/components/mono'
import { PageHeader } from '@/components/page-header'
import { Sub } from '@/components/records'
import { useNow } from '@/components/relative-time'
import { Button } from '@/components/ui/button'
import { accessLeft, plural } from './answer'
import { Ways } from './access-not-ended'
import { completeConsent, connectionsKey, refresh, useConnection } from './api'
import { countryName } from './countries'
import { lastRefreshedAt, reported } from './diagnosis'
import { Code, MODE, refreshProblem, WHY } from './words'
import type { BankConnection } from './types'

/** What the bank's redirect carried. The code is single-use and sensitive: it lives in memory only, and the address is cleaned at once. */
export interface Redirect {
  state?: string
  code?: string
  error?: string
}

type Step = 'done' | 'now' | 'todo' | 'part' | 'failed' | 'unknown'
// A failed or unknown step says so in words everyone sees; the others say it to screen readers beside the icon.
const STEP: Record<Step, { icon: LucideIcon; say: string; shown?: boolean; tone: string }> = {
  done: { icon: CircleCheck, say: 'Done', tone: 'text-foreground' },
  now: { icon: LoaderCircle, say: 'In progress', tone: 'text-foreground' },
  todo: { icon: CircleDashed, say: 'Not done yet', tone: 'text-muted-foreground' },
  part: { icon: History, say: 'Partly done', tone: 'text-status-stale' },
  failed: { icon: OctagonX, say: 'did not happen', shown: true, tone: 'text-status-error' },
  unknown: { icon: History, say: 'not known', shown: true, tone: 'text-status-stale' },
}

function Steps({ steps, last }: { steps: [Step, Step, Step]; last: string }) {
  return (
    <ol aria-label="Steps" className="mt-5 space-y-2.5 border-t border-border pt-4 text-small">
      {['Access approved at your bank', 'Access recorded in Ledger', last].map((text, i) => {
        const s = STEP[steps[i]!]
        return (
          <li key={i} data-step={steps[i]} className={cn('flex items-start gap-2.5', s.tone)}>
            <s.icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', steps[i] === 'now' && 'motion-safe:animate-spin', steps[i] === 'done' && 'text-muted-foreground')} />
            <span className="min-w-0">
              {text}
              {s.shown ? ` (${s.say})` : <span className="sr-only">: {s.say}</span>}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

const WELL = {
  ok: 'bg-secondary text-secondary-foreground',
  wait: 'bg-muted text-muted-foreground',
  stale: 'bg-status-stale-bg text-status-stale',
  error: 'bg-status-error-bg text-status-error',
}

/** One result of the return from the bank. `id` names it for tests and tells when it changed. */
interface Outcome {
  id: string
  tone: keyof typeof WELL
  icon: LucideIcon
  title: string
  text: ReactNode
  steps?: [Step, Step, Step]
  /** The words of the last step; "Accounts fetched" by default. */
  last?: string
  actions?: ReactNode
}

const Back = ({ primary = false, children = 'Go to bank connections' }: { primary?: boolean; children?: ReactNode }) => (
  <Button asChild variant={primary ? 'default' : 'outline'}>
    <Link to="/connections">{children}</Link>
  </Button>
)

function Result({ o, children }: { o: Outcome; children?: ReactNode }) {
  // A press on this page replaces its own button with the next result: the focus goes to that result's title.
  const title = useRef<HTMLHeadingElement>(null)
  const pressed = useRef(false)
  useEffect(() => {
    if (pressed.current && (document.activeElement === null || document.activeElement === document.body)) title.current?.focus()
  }, [o.id])
  const role = o.tone === 'error' ? 'alert' : 'status'
  return (
    <Card data-callback={o.id} className="p-[min(1.25rem,5vw)] sm:p-6">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <span aria-hidden className={cn('grid size-11 shrink-0 place-items-center rounded-xl', WELL[o.tone])}>
          <o.icon className={cn('size-5', o.icon === LoaderCircle && 'motion-safe:animate-spin')} />
        </span>
        <div key={role} role={role} className="min-w-[min(13rem,100%)] flex-1">
          <h2 ref={title} tabIndex={-1} className="text-stat font-semibold tracking-tight [overflow-wrap:anywhere] focus:outline-none">
            {o.title}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">{o.text}</p>
        </div>
      </div>
      {o.steps && <Steps steps={o.steps} last={o.last ?? 'Accounts fetched'} />}
      {/* Keyed: a button of the next result is never the one that was pressed, so the focus goes to its title. */}
      {o.actions && (
        <div key={o.id} onClickCapture={() => (pressed.current = true)} className="mt-5 flex flex-wrap gap-2 max-sm:*:flex-1 max-sm:*:basis-40">
          {o.actions}
        </div>
      )}
      {children}
    </Card>
  )
}

/**
 * The page the bank sends the user back to (banking.redirect_url). It completes the consent exactly once with the
 * state and code from the address, removes them from the address bar and history, and says what happened and how far it
 * got: approved at the bank, recorded in Ledger, fetched. Nothing is shown as connected until the server says so, and a
 * lost answer is shown as not known (ADR-0113).
 */
export function ConsentCallbackPage({ redirect }: { redirect: Redirect }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  // Captured once: the address is rewritten below, and a re-render must never complete twice.
  const [params] = useState(redirect)
  const started = useRef(false)
  // An answer that was lost may have been a yes: after it, "already used" can mean that this visit did connect the bank.
  const [lost, setLost] = useState(false)
  const complete = useMutation({
    meta: { what: 'The bank connection' },
    mutationFn: () => completeConsent({ state: params.state!, ...(params.error ? { error: params.error } : { code: params.code ?? '' }) }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: connectionsKey }),
    onError: (e) => {
      if (unclear(e)) setLost(true)
      void qc.invalidateQueries({ queryKey: connectionsKey })
    },
  })
  const usable = !!params.state && (!!params.code || !!params.error)

  useEffect(() => {
    if (!usable || started.current) return
    started.current = true
    void navigate({ to: '/connections/callback', search: {}, replace: true })
    complete.mutate()
  }, [usable, navigate, complete])

  const c = complete.data
  const done = useDone(c)

  return (
    <div>
      <Breadcrumb>
        <Link to="/connections">Bank connections</Link>
      </Breadcrumb>
      <PageHeader title="Connecting a bank" description="You are back from your bank. This is what happened." />
      {/* One result for the whole visit: its live region announces the success, and the focus stays with a press. */}
      <div className={c ? 'grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_380px]' : 'lg:max-w-3xl'}>
        <div className="space-y-4">
          <Result
            o={
              done ??
              (!usable
                ? {
                    id: 'none',
                    tone: 'wait',
                    icon: Landmark,
                    title: 'Nothing to finish here',
                    text: 'Your bank sends you to this page after you approve access. There is no approval waiting now.',
                    actions: <Back primary />,
                  }
                : complete.isError
                  ? failure(complete.error, { redirectError: params.error, lost, retry: () => complete.mutate() })
                  : {
                      id: 'completing',
                      tone: 'wait',
                      icon: LoaderCircle,
                      title: 'Finishing with your bank…',
                      text: 'Nothing is connected until this ends. Keep this page open.',
                      steps: [params.error ? 'todo' : 'done', 'now', 'todo'],
                    })
            }
          />
          {c?.previous_session_end_failed && (
            <Band tone="stale" icon={History} title="The earlier access may still be open at the bank" className="mb-0">
              Ledger could not end it. Ledger no longer uses it. <Ways lead="To end the earlier access, and keep the one you just approved" provider={c.provider} />
            </Band>
          )}
        </div>
        {c && <ThisAccess c={c} />}
      </div>
    </div>
  )
}

/** A server message as a sentence of its own. */
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/\.?$/, '.')

/** The answer was lost, or the server failed in a way that does not say how far it got. */
const unclear = (e: unknown) => isNetworkError(e) || (e instanceof ApiError && answerUnknown(e) && e.code !== 'bank_unavailable')

/** An error code from the address is anyone's text: only the shape of a code is shown. */
const safeCode = (code: string | undefined) => (code && /^[A-Za-z0-9_.-]{1,40}$/.test(code) ? code : undefined)

function failure(e: Error, { redirectError, lost, retry }: { redirectError?: string; lost: boolean; retry: () => void }): Outcome {
  const api = e instanceof ApiError ? e : undefined
  const approved: Step = redirectError ? 'failed' : 'done'
  const tryAgain = (
    <Button onClick={retry}>
      <RefreshCw aria-hidden className="size-4" />
      Try again
    </Button>
  )
  if (unclear(e))
    return {
      id: 'unknown',
      tone: 'stale',
      icon: History,
      title: 'Ledger cannot tell whether this finished',
      text: (api?.status === 404 ? 'The answer did not come from Ledger.' : api ? `Ledger answered with an error: ${api.message.replace(/\.$/, '')}.` : 'The connection to Ledger broke before it answered.') + ' Try again: the approval counts once, so nothing is connected twice.',
      steps: [approved, 'unknown', 'todo'],
      actions: (
        <>
          {tryAgain}
          <Back>Check bank connections</Back>
        </>
      ),
    }
  if (api?.status === 403)
    return {
      id: 'denied',
      tone: 'wait',
      icon: EyeOff,
      title: 'Your role cannot connect banks',
      text: (
        <>
          Nothing was connected. Connecting needs the <Mono className="text-xs">connections:write</Mono> grant; ask an administrator.
        </>
      ),
      steps: [approved, 'failed', 'todo'],
      actions: <Back primary />,
    }
  if (api?.code === 'bank_unavailable' || api?.code === 'bank_rate_limited')
    return {
      id: 'temporary',
      tone: 'stale',
      icon: CloudOff,
      title: 'The bank cannot be reached right now',
      text: (
        <>
          Nothing is connected yet, and <strong className="font-semibold text-foreground">{redirectError ? 'nothing was lost' : 'your approval is not lost'}</strong>. Trying again can work{api.retryAfter ? `, in about ${plural(api.retryAfter, 'second')}` : ''}.
        </>
      ),
      steps: [redirectError ? 'unknown' : 'done', 'todo', 'todo'],
      actions: (
        <>
          {tryAgain}
          <Back />
        </>
      ),
    }
  if (api?.code === 'consent_not_found') {
    // The server says which it was: used or replaced, too late, or another person's.
    const reason = sentence(api.message.replace(/\.?\s*Start the connection again\.?$/i, ''))
    return {
      id: 'used',
      tone: 'stale',
      icon: KeyRound,
      title: 'This approval can no longer be used',
      text: `${reason} ${lost ? 'Your first try on this page may have finished: check your bank connections before you start again.' : 'Nothing was connected by this visit. Check your bank connections before you start again.'}`,
      steps: [approved, 'unknown', 'todo'],
      actions: <Back primary>Check bank connections</Back>,
    }
  }
  if (redirectError) {
    const code = safeCode(redirectError)
    return {
      id: 'refused',
      tone: 'error',
      icon: OctagonX,
      title: 'Your bank did not give access',
      text: (
        <>
          Access was refused or cancelled at the bank
          {code && (
            <>
              {' '}
              <Mono className="text-xs">{code}</Mono>
            </>
          )}
          . No new bank was connected, and what Ledger already stored is unchanged.
        </>
      ),
      steps: ['failed', 'todo', 'todo'],
      actions: <Back primary />,
    }
  }
  return {
    id: 'error',
    tone: 'error',
    icon: OctagonX,
    title: 'The bank could not be connected',
    text: `${sentence(e.message)} Nothing was connected; start again from Bank connections.`,
    steps: ['done', 'failed', 'todo'],
    actions: <Back primary />,
  }
}

/** What a recorded approval came to, and the first fetch after it; undefined until there is one. */
function useDone(c: BankConnection | undefined): Outcome | undefined {
  const qc = useQueryClient()
  const zone = useReportingZone()
  const fetchNow = useMutation({
    meta: { what: 'The first fetch from the bank' },
    mutationFn: () => refresh(c!.id),
    onSettled: () => void qc.invalidateQueries({ queryKey: connectionsKey }),
  })
  const refused = fetchNow.error instanceof ApiError ? fetchNow.error : undefined
  // The refresh can outlive the request (or be running already): it goes on at the bank, so this page follows it.
  const follow = !!fetchNow.data?.refresh_running || refused?.code === 'refresh_in_progress'
  const followed = useConnection(c?.id ?? '', follow)
  // Without an answer about it, the fetch is not called running: the page stops asking and says that it does not know.
  const unfollowed = follow && followed.isError
  const latest = follow ? followed.data : fetchNow.data
  const running = !unfollowed && (fetchNow.isPending || (follow && (!latest || latest.refresh_running)))
  useEffect(() => {
    if (follow && !running) void qc.invalidateQueries({ queryKey: connectionsKey, refetchType: 'none' })
  }, [follow, running, qc])

  if (!c) return undefined
  const name = c.institution.name
  // It had data before this approval: a renewal, not a first connection.
  const renewed = c.accounts.length > 0 || c.last_refresh_run !== null
  const connected = renewed ? `Access to ${name} is renewed` : `${name} is connected`
  const done = { tone: 'ok', icon: CircleCheck, title: connected, last: renewed ? 'New data fetched' : 'Accounts fetched' } as const
  const run = latest?.last_refresh_run

  return ((): Outcome => {
    if (unfollowed)
      return {
        ...done,
        id: 'fetchunknown',
        tone: 'stale',
        icon: History,
        title: connected + ', fetch result not known',
        text: 'The access is recorded, but Ledger cannot tell whether the fetch finished. Bank connections shows what was fetched.',
        steps: ['done', 'done', 'unknown'],
        actions: <Back primary>Check bank connections</Back>,
      }
    if (running)
      return {
        ...done,
        id: 'fetching',
        text: `Fetching ${renewed ? 'new data' : 'the accounts'}. This can take a minute, and goes on if you leave this page.`,
        steps: ['done', 'done', 'now'],
        actions: (
          <>
            <Button disabled>
              <RefreshCw aria-hidden className="size-4 motion-safe:animate-spin" />
              {renewed ? 'Refreshing…' : 'Fetching accounts…'}
            </Button>
            <Back />
          </>
        ),
      }
    if (fetchNow.isError && !latest)
      return {
        ...done,
        id: 'fetchfailed',
        tone: 'stale',
        icon: CloudOff,
        title: connected + ', but not fetched',
        text: `The access is fine. ${refreshProblem(fetchNow.error)}`,
        steps: ['done', 'done', isNetworkError(fetchNow.error) ? 'unknown' : 'failed'],
        actions: <Back primary />,
      }
    if (!latest) {
      const before = lastRefreshedAt(c)
      return {
        ...done,
        id: renewed ? 'renewed' : 'connected',
        text: renewed ? (
          <>
            Your stored data is unchanged
            {before && (
              <>
                , from the last fetch on <DateText value={calendarDateIn(Date.parse(before), zone)} />
              </>
            )}
            . Nothing has been fetched since the renewal.
          </>
        ) : (
          `No accounts or balances have been fetched yet. Fetch them now${c.schedule?.next_attempt_at ? ', or leave it to the next background refresh' : ''}.`
        ),
        steps: ['done', 'done', 'todo'],
        actions: (
          <>
            <Button onClick={() => fetchNow.mutate()}>
              <RefreshCw aria-hidden className="size-4" />
              {renewed ? 'Refresh now' : 'Fetch accounts'}
            </Button>
            <Back />
          </>
        ),
      }
    }
    const total = reported(latest).length
    if (run?.outcome === 'succeeded' && total === 0)
      return {
        ...done,
        id: 'fetched',
        text: `The bank reported no accounts.${c.account_access === 'linked_only' ? ' This application only sees accounts linked to it at the provider. Link one there, then refresh.' : ''}`,
        steps: ['done', 'done', 'done'],
        last: 'No accounts reported',
        actions: <Back primary />,
      }
    if (run?.outcome === 'succeeded')
      return {
        ...done,
        id: 'fetched',
        text: `${plural(total, 'account')} ${total === 1 ? 'was' : 'were'} fetched. ${renewed ? 'What was stored before stays.' : `Check what ${total === 1 ? 'it' : 'each one'} is for: that decides whether it counts in Balance.`}`,
        steps: ['done', 'done', 'done'],
        last: `${plural(total, 'account')} fetched`,
        actions: (
          <>
            <Button asChild>
              <Link to="/accounts">See your accounts</Link>
            </Button>
            <Back />
          </>
        ),
      }
    if (run?.outcome === 'partial') {
      const missing = run.accounts_failed
      const got = Math.max(0, total - missing)
      return {
        ...done,
        id: 'partial',
        tone: 'stale',
        icon: History,
        title: `${connected}, ${missing === 1 ? 'one account is' : 'some accounts are'} missing`,
        text: `${plural(got, 'account')} ${got === 1 ? 'was' : 'were'} fetched and ${missing} could not be. ${latest.schedule?.next_attempt_at ? 'Ledger tries again by itself; ' : ''}Bank connections shows which.`,
        steps: ['done', 'done', 'part'],
        last: `${got} of ${plural(total, 'account')} fetched`,
        actions: <Back primary />,
      }
    }
    const e = run?.error
    const ended = e?.kind === 'reconnect_required'
    return {
      ...done,
      id: 'fetchfailed',
      tone: 'stale',
      icon: CloudOff,
      title: connected + ', but not fetched',
      text: (
        <>
          {!ended && 'The access is fine. '}
          {renewed ? 'The refresh' : 'The first fetch'} did not finish{e && <> because {WHY[e.kind]}</>}
          <Code e={e} />. {ended ? 'Reconnect the bank from Bank connections.' : e?.kind === 'permanent' ? 'Trying again unchanged will not help.' : 'You can try again from Bank connections.'}
        </>
      ),
      steps: ['done', 'done', 'failed'],
      actions: <Back primary />,
    }
  })()
}

function ThisAccess({ c }: { c: BankConnection }) {
  const zone = useReportingZone()
  const now = useNow()
  return (
    <Section title="This access">
      <Facts
        items={[
          [
            'Bank',
            <>
              {c.institution.name}
              <Sub>{countryName(c.institution.country)}</Sub>
            </>,
          ],
          [
            'Bank application',
            <>
              {c.application}
              <Sub>
                {MODE[c.mode]}
                {c.environment === 'sandbox' && SEP + 'sandbox'}
                {SEP}
                {c.account_access === 'all' ? 'every account you approved' : 'only accounts linked at the provider'}
              </Sub>
            </>,
          ],
          ...(c.consent_valid_until
            ? [
                [
                  'Until',
                  <>
                    <DateText value={calendarDateIn(Date.parse(c.consent_valid_until), zone)} />
                    <Sub>{accessLeft(c, now)}, then your bank asks you again</Sub>
                  </>,
                ] as [string, ReactNode],
              ]
            : []),
          ['Ledger reads', 'The accounts, their balances and their transactions'],
          ['To end it', 'Disconnect the bank on Bank connections, at any time.'],
        ]}
      />
    </Section>
  )
}

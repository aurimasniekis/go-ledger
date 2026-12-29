import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CalendarClock, ChevronRight, CircleHelp, CloudOff, History, Hourglass, KeyRound, Landmark, Link2Off, OctagonX, PowerOff, RefreshCw, Unplug, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { SEP } from '@/lib/format'
import { readFreshness } from '@/lib/freshness'
import { useReportingZone } from '@/lib/reporting-zone'
import { calendarDateIn } from '@/lib/zone'
import { ActionsMenu, backTo, type MenuAction } from '@/components/actions-menu'
import { useAnnounce } from '@/components/announcer'
import { Band } from '@/components/band'
import { Card, IconBox } from '@/components/card'
import { Chip, FreshnessChip, StatusPill } from '@/components/chips'
import { Fact } from '@/components/facts'
import { FormError } from '@/components/form-error'
import { DateText } from '@/components/formatted'
import { Money } from '@/components/money'
import { Mono } from '@/components/mono'
import { Pairs, RecordHead, Records, Sub } from '@/components/records'
import { RelativeTime, TimeLeft, useNow } from '@/components/relative-time'
import { accountBankDate } from '@/components/shell/freshness-pill'
import { Button } from '@/components/ui/button'
import { AccountName } from '@/features/bank-data/accounts-page'
import { initials, rowBalance } from '@/features/bank-data/accounts-model'
import { accessLeft, plural } from './answer'
import { connectionsKey, reconnect, refresh, refreshKey } from './api'
import { AccountDetails, BankDetails, currencyWords, OrganiseSheet } from './connection-sheets'
import { countryName } from './countries'
import { accountState, BALANCE_LABEL, accountSuperseded, reported, type AccountState, type Bank } from './diagnosis'
import { goToBank } from './redirect'
import { bankProblem, Code, MODE, outcomeText, refreshProblem } from './words'
import type { BankAccount, BankConnection } from './types'

/** The side padding of the cards: it stops growing with the text at 5 % of the screen. */
export const LEAD = 'px-[min(1rem,5vw)] sm:px-5'
/** Room under a message brought into view by the focus. */
const BELOW_MESSAGE = 'scroll-mb-4'
/** Pills whose words may wrap: at 200 % text one is wider than a phone's column. */
const WRAPS = '[&_[data-chip]]:h-auto [&_[data-chip]]:min-h-6 [&_[data-chip]]:whitespace-normal'

/** Asks to disconnect, remove or delete a bank. The page owns the question, because the bank leaves its card or row when it is done. */
export type Ask = (b: Bank, trigger: HTMLElement | null) => void

function useDay() {
  const zone = useReportingZone()
  return (iso: string) => calendarDateIn(Date.parse(iso), zone)
}

/** A renewed bank none of whose accounts was ever fetched: there are no figures from before the renewal. */
const neverFetched = (b: Bank) => b.d.kind === 'reconnected' && !b.d.lastRefreshedAt

function BankPill({ b }: { b: Bank }) {
  if (b.need === 'off' && b.onlyAppOff) return <StatusPill status="stale" icon={PowerOff} label="Application off" />
  switch (b.need) {
    // Access that has ended reads as reconnect needed everywhere, also while the application is off; the band says
    // that the application comes first.
    case 'reconnect':
    case 'application':
      return <StatusPill status="reconnect" />
    case 'running':
      return <Chip icon={RefreshCw}>Refreshing</Chip>
    case 'refresh-after-renewal':
      return neverFetched(b) ? <StatusPill status="never_fetched" /> : <StatusPill status="stale" label="Not fetched since renewal" />
    case 'unfinished':
      return b.d.kind === 'pending' ? <StatusPill status="awaiting" /> : <StatusPill status="error" label="Could not connect" />
    case 'off':
      return <StatusPill status="disconnected" />
    case 'first-fetch':
      return <FreshnessChip state="never" />
  }
  if (b.d.kind === 'temporary') return <StatusPill status="error" label="Refresh failed" />
  // From here the pill is how current the data is, also while access ends soon.
  switch (b.data) {
    case 'refused':
      return <StatusPill status="error" label="Refresh failed" />
    case 'behind':
      return reported(b.c).length === 0 ? <FreshnessChip state="never" /> : b.c.freshness === 'stale' ? <FreshnessChip state="stale" bankDate={b.bankDate} /> : <StatusPill status="stale" label="Partly refreshed" />
    case 'old-bank-date':
      return <StatusPill status="stale" label="Old bank date" />
    case 'bank-date-unknown':
      return <StatusPill status="stale" label="Bank date unknown" />
    case 'no-accounts':
      return <Chip>No accounts</Chip>
    default:
      return <FreshnessChip state="fresh" fetchedAt={b.fetchedAt} bankDate={b.bankDate} />
  }
}

/** The problem and the one thing that fixes it, together, right under the bank's name. */
function Problem({ b, action, canWrite }: { b: Bank; action?: ReactNode; canWrite: boolean }) {
  const { c, d } = b
  const day = useDay()
  const now = useNow()
  const box = (tone: 'neutral' | 'stale' | 'error', icon: LucideIcon, title: ReactNode, text: ReactNode) => (
    <Band tone={tone} icon={icon} title={title} action={action} className="mb-0">
      {text}
    </Band>
  )
  switch (b.need) {
    case 'reconnect':
      return box('error', Link2Off, 'Access to this bank has ended', <>{canWrite ? 'Approve it again at your bank. Trying again will not help.' : 'Nothing new is fetched until access is approved again at the bank.'}{d.kind === 'reconnect' && <Code e={d.error} />}</>)
    case 'application':
      return box(
        'error',
        Link2Off,
        'Access has ended, and the bank application is off',
        canWrite ? (
          <>Turn on <Mono>{c.application}</Mono> first. After that you can approve access again at your bank.</>
        ) : (
          <>Nothing new is fetched until <Mono>{c.application}</Mono> is turned on and access is approved again at the bank.</>
        ),
      )
    case 'refresh-after-renewal':
      return neverFetched(b)
        ? box('stale', History, 'Access is renewed, but nothing was fetched yet', 'There are no figures yet.' + (canWrite ? ' Refresh to fetch them.' : ''))
        : box('stale', History, 'Access is renewed, but nothing was fetched since', 'The figures are from before the renewal.' + (canWrite ? ' Refresh to fetch new ones.' : ''))
    case 'unfinished':
      return d.kind === 'consent_failed'
        ? box('error', OctagonX, d.error?.code === 'consent_expired' ? 'The approval was not finished in time' : 'The bank did not give access', <>Nothing was connected.{canWrite && ' Remove this entry and connect again.'}<Code e={d.error} /></>)
        : box('stale', KeyRound, 'Access was asked for, but not approved here yet', canWrite ? 'Finish at your bank if that page is still open. Otherwise remove this entry and connect again.' : 'Nothing is connected until access is approved at the bank.')
    case 'renew': {
      const left = accessLeft(c, now)
      const date = c.consent_valid_until && <DateText value={day(c.consent_valid_until)} />
      return left === 'ran out'
        ? box('stale', CalendarClock, <>Access ran out {date}</>, canWrite ? 'Renew it at your bank to fetch new data.' : 'Nothing new is fetched until access is renewed at the bank.')
        : box('stale', CalendarClock, <>Access ends <span className="whitespace-nowrap">{date},</span> {left}</>, canWrite ? 'Renew it at your bank before then, so there is no gap in new data.' : 'Nothing new is fetched after that unless access is renewed at the bank.')
    }
    case 'running':
    case 'none':
    case 'off':
      return null
    case 'old-bank-date':
      return box('neutral', History, `The bank’s own date is ${plural(b.lagDays, 'day')} older than the fetch`, 'This is the newest the bank reported. There is nothing to approve or repair.')
    case 'bank-date-unknown': {
      const without = reported(c).filter((a) => a.balances.length === 0).length
      return without > 0
        ? box('neutral', CircleHelp, `The bank reported no balance for ${plural(without, 'account')}`, 'Ledger does not guess one. There is nothing to approve or repair.')
        : box('neutral', CircleHelp, 'The bank gave no date for a balance', 'Ledger shows the figure, but cannot tell how old it is. There is nothing to approve or repair.')
    }
    case 'no-accounts':
      return box('neutral', Landmark, 'The bank reported no accounts', c.account_access === 'linked_only' ? 'This application only sees accounts linked to it at the provider.' + (canWrite ? ' Link one there, then refresh.' : '') : canWrite && 'Refresh to ask again.')
    case 'first-fetch':
      return box(
        'neutral',
        Landmark,
        'Connected, but no accounts fetched yet',
        canWrite ? (b.planned ? 'Fetch them now, or leave it to the next background refresh.' : 'Fetch them now.') : b.planned ? 'They come with the next background refresh.' : 'Nothing is fetched until this bank is refreshed.',
      )
  }
  // refused, waiting and refresh: what the last refresh came to.
  // Access that ends soon, or has ended, is said here too: never "your access is fine" beside it.
  const ran = accessLeft(c, now) === 'ran out'
  const renewal = b.renewDue && c.consent_valid_until && (
    <>
      {' '}
      Access {ran ? 'ran out' : 'ends'} <DateText value={day(c.consent_valid_until)} />
      {canWrite ? (ran ? ': renew it at your bank.' : ': renew it at your bank before then.') : '.'}
    </>
  )
  if (d.kind === 'rejected') return box('error', OctagonX, 'The provider refused the request', <>Trying again unchanged will not help, and neither will reconnecting by itself. Earlier data is kept.{renewal}<Code e={d.error} /></>)
  if (d.kind === 'temporary')
    return box(
      'stale',
      d.rateLimited ? Hourglass : CloudOff,
      d.rateLimited ? 'The bank asked Ledger to pause' : 'The bank could not be reached',
      <>
        {b.renewDue ? 'Nothing was lost.' : 'Your access is fine and nothing was lost.'}{' '}
        {!d.nextAttemptAt ? 'Trying again later can work.' : Date.parse(d.nextAttemptAt) > now ? <>Ledger tries again by itself <TimeLeft value={d.nextAttemptAt} />.</> : 'Ledger tries again by itself soon.'}
        {renewal}
        <Code e={d.error} />
      </>,
    )
  if (d.kind === 'ok' && d.partial) {
    const n = c.last_refresh_run?.accounts_failed ?? 0
    return box('stale', History, n > 0 ? `${plural(n, 'account')} could not be fetched` : 'Some accounts could not be fetched', <>{(n === 1 ? 'It keeps its' : 'They keep their') + ' earlier data. The others were fetched.'}{renewal}</>)
  }
  return c.freshness === 'stale' && b.fetchedAt
    ? box('stale', History, <>Last fetched <RelativeTime value={b.fetchedAt} /></>, <>That is longer ago than Ledger counts as fresh, so the figures may be out of date.{renewal}</>)
    : box('stale', History, 'The last refresh did not finish', <>Some figures may be out of date. Earlier data is kept.{renewal}</>)
}

const STATE: Partial<Record<AccountState, ReactNode>> = {
  stale: <StatusPill status="stale" />,
  never: <StatusPill status="never_fetched" />,
  temporary: <StatusPill status="error" label="Refresh failed" />,
  rejected: <StatusPill status="error" label="Refresh failed" />,
  reconnect: <StatusPill status="reconnect" />,
}

/** An account speaks only when it differs from its bank: one problem is never repeated on every row. */
function ownState(a: BankAccount, b: Bank, zone: string): ReactNode {
  if (a.no_longer_reported) return <Chip>No longer reported</Chip>
  const s = accountState(a, accountSuperseded(a, b.c))
  if (b.d.kind !== 'ok') return null
  if (s === 'stale' && b.c.freshness === 'stale' && !b.d.partial) return null
  if (s !== 'fresh') return STATE[s] ?? null
  if (a.freshness.notice_code === 'transactions_rejected') return <StatusPill status="stale" label="Some transactions left out" />
  if (b.c.accounts.length === 1) return null
  const date = accountBankDate(a)
  if (date === undefined) return <StatusPill status="stale" label="Bank date unknown" />
  // When every account's date is old, the bank has said it.
  const old = (x: BankAccount) => readFreshness(x.freshness.last_success_at ?? undefined, accountBankDate(x), zone) !== 'fresh'
  return old(a) && !reported(b.c).every(old) ? <StatusPill status="stale" label="Old bank date" /> : null
}

/**
 * A try worth naming beside the last success: one after it, so it failed or did not finish. The server stamps a successful
 * try a moment before its success, so the two differ after every healthy fetch as well.
 */
const triedSince = (tried: string | null, success: string | null | undefined): tried is string => !!tried && (!success || Date.parse(tried) > Date.parse(success))

type Opened = { what: 'bank' } | { what: 'account' | 'organise'; id: string }

function Accounts({ b, onOpen }: { b: Bank; onOpen: (o: Opened, trigger: HTMLElement | null) => void }) {
  const zone = useReportingZone()
  const me = useMe()
  const { c } = b
  // Open when an account has something of its own to say, until the person opens or closes it.
  const [chosen, setChosen] = useState<boolean>()
  const open = chosen ?? c.accounts.some((a) => ownState(a, b, zone) !== null)
  if (c.accounts.length === 0) return null
  const title = (a: BankAccount) => a.name || a.product || 'Account'
  const menu = (a: BankAccount) => {
    const actions: MenuAction[] = [
      { key: 'details', label: 'Account details', onSelect: (t) => onOpen({ what: 'account', id: a.id }, t) },
      {
        key: 'open',
        label: 'Open in Accounts',
        link: (
          <Link to="/accounts/$id" params={{ id: a.id }}>
            Open in Accounts
          </Link>
        ),
      },
      ...(holds(me.data?.grants, 'organisation:read')
        ? [{ key: 'organise', label: holds(me.data?.grants, 'organisation:write') ? 'Organise' : 'See categories and labels', onSelect: (t: HTMLElement | null) => onOpen({ what: 'organise', id: a.id }, t) }]
        : []),
    ]
    return <ActionsMenu id={'account-' + a.id} name={title(a)} actions={actions} />
  }
  const name = (a: BankAccount) => (
    <div className="break-words">
      <Link to="/accounts/$id" params={{ id: a.id }} className="rounded-sm font-medium hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        <AccountName a={a} />
      </Link>
      <Sub>{[a.product, currencyWords(a)].filter(Boolean).join(SEP)}</Sub>
    </div>
  )
  const balance = (a: BankAccount) => {
    const lead = rowBalance(a)
    if (!lead) return <span className="text-small text-muted-foreground">No balance reported</span>
    return (
      <>
        <Money amount={lead.amount.amount} currency={lead.amount.currency} size="inline" className="font-semibold" />
        {a.balances
          .filter((x) => x !== lead)
          .map((x) => (
            <Sub key={x.type}>
              {BALANCE_LABEL[x.type] ?? x.type} <Money amount={x.amount.amount} currency={x.amount.currency} size="inline" />
            </Sub>
          ))}
      </>
    )
  }
  const bankDate = (a: BankAccount) => {
    const d = accountBankDate(a)
    return d ? <DateText value={d} /> : 'not given'
  }
  const fetched = ({ freshness: f }: BankAccount) => (
    <>
      {f.last_success_at ? <RelativeTime value={f.last_success_at} /> : 'never'}
      {triedSince(f.last_attempt_at, f.last_success_at) && (
        <Sub>
          tried <RelativeTime value={f.last_attempt_at} />
        </Sub>
      )}
    </>
  )
  const through = (a: BankAccount) => (a.transactions_through ? <DateText value={a.transactions_through} /> : 'none yet')
  return (
    <details
      open={open}
      onToggle={(e) => {
        // The browser also reports a change this component made; only the person's own is remembered.
        if (e.currentTarget.open !== open) setChosen(e.currentTarget.open)
      }}
      className="group border-t border-border"
    >
      <summary className={cn('flex min-h-11 cursor-pointer list-none items-center gap-2 py-2 text-small focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden', LEAD)}>
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none" />
        <span className="font-semibold whitespace-nowrap">
          {plural(c.accounts.length, 'account')} <span className="sr-only">at {c.institution.name}</span>
        </span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground group-open:invisible max-sm:hidden">{c.accounts.map(title).join(', ')}</span>
      </summary>
      <Records
        caption={'Accounts at ' + c.institution.name}
        rows={c.accounts}
        keyOf={(a) => a.id}
        columns={[
          { head: 'Account', width: 'w-[27%]', cell: name },
          { head: 'Balance', width: 'w-[18%]', right: true, cell: balance },
          { head: 'Bank date', width: 'w-[12%]', cell: bankDate },
          { head: 'Fetched', width: 'w-[12%]', cell: fetched },
          { head: 'Transactions to', width: 'w-[12%]', cell: through },
          {
            head: 'State',
            width: 'w-[19%]',
            actions: true,
            cell: (a) => (
              <>
                <span className={WRAPS}>{ownState(a, b, zone)}</span>
                {menu(a)}
              </>
            ),
          },
        ]}
        block={(a) => {
          const state = ownState(a, b, zone)
          return (
            <>
              <RecordHead actions={menu(a)}>{name(a)}</RecordHead>
              {state && <div className={cn('mt-2', WRAPS)}>{state}</div>}
              <Pairs
                items={[
                  ['Balance', balance(a)],
                  ['Bank date', bankDate(a)],
                  ['Fetched', fetched(a)],
                  ['Transactions to', through(a)],
                ]}
              />
            </>
          )
        }}
      />
    </details>
  )
}

/**
 * Whole minutes (at least 1) until a refresh on request is allowed again, or 0 when it is allowed now (D-B6c).
 * The server's clock decides: the wait is measured from the answer's own as_of and moves on with this page's timer,
 * so a wrong clock on this device cannot unlock the button early or lock it for good.
 */
export function cooldownMinutes(c: Pick<BankConnection, 'refresh_available_at' | 'as_of'>, elapsedMs: number): number {
  if (!c.refresh_available_at) return 0
  const left = Date.parse(c.refresh_available_at) - (Date.parse(c.as_of) + elapsedMs)
  return left > 0 ? Math.max(1, Math.ceil(left / 60_000)) : 0
}

function useCooldownMinutes(c: BankConnection): number {
  const key = `${c.as_of}|${c.refresh_available_at ?? ''}`
  const [tick, setTick] = useState({ key, elapsed: 0 })
  useEffect(() => {
    if (!c.refresh_available_at) return
    const started = Date.now()
    const t = setInterval(() => setTick({ key, elapsed: Date.now() - started }), 1000)
    return () => clearInterval(t)
  }, [key, c.refresh_available_at])
  return cooldownMinutes(c, tick.key === key ? tick.elapsed : 0)
}

/** Starts a new approval and sends the browser to the bank. */
function useReconnect(id: string) {
  return useMutation({ meta: { what: 'The reconnection of a bank' }, mutationFn: async () => goToBank((await reconnect(id)).authorization_url) })
}
const reconnectError = (e: unknown) => (e ? bankProblem(e, 'Your bank could not be opened') : undefined)

const ApplicationsLink = ({ className }: { className?: string }) => (
  <Button asChild variant="outline" className={className}>
    <Link to="/settings/bank-applications">Bank applications</Link>
  </Button>
)

/** One bank Ledger fetches, or one that never finished connecting: its state, its problem with the one action, its dates and accounts. */
export function ConnectionCard({ b, canWrite, onAsk }: { b: Bank; canWrite: boolean; onAsk: Ask }) {
  const { c, d, need } = b
  const qc = useQueryClient()
  const announce = useAnnounce()
  const day = useDay()
  const now = useNow()
  const online = useOnline()
  const headingId = useId()
  const waitId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const [opened, setOpened] = useState<{ o: Opened; trigger: HTMLElement | null }>()
  const name = c.institution.name
  const busy = need === 'running'
  const wait = useCooldownMinutes(c)

  const invalidate = () => qc.invalidateQueries({ queryKey: connectionsKey })
  const doRefresh = useMutation({
    mutationKey: refreshKey,
    meta: { what: 'The refresh of a bank' },
    mutationFn: (id: string) => refresh(id),
    onSuccess: async (fresh) => {
      announce(outcomeText(fresh), fresh.last_refresh_run?.outcome === 'succeeded' || fresh.refresh_running ? 'polite' : 'assertive')
      await invalidate()
    },
    onError: invalidate, // the message under the band is an alert and takes the focus
  })
  const doReconnect = useReconnect(c.id)

  // The button that was pressed can leave with its band when the state changes: the focus then goes to the bank's name.
  const pressed = useRef(false)
  useEffect(() => {
    if (!pressed.current) return
    if (document.activeElement === null || document.activeElement === document.body) heading.current?.focus()
    if (!busy) pressed.current = false
  }, [busy, need])

  // slim: beside the bank's name the button is its icon on a phone (the name stays for screen readers); in a band it keeps its words.
  const refreshButton = (label: string, { primary = false, slim = false } = {}) => (
    <Button
      variant={primary ? 'default' : 'outline'}
      className={cn(!primary && 'bg-surface text-foreground', slim && '@max-[34rem]:size-11 @max-[34rem]:px-0')}
      disabled={busy || doReconnect.isPending || wait > 0 || !online}
      aria-label={slim ? `${busy ? 'Refreshing…' : label} ${name}` : undefined}
      aria-describedby={wait > 0 ? waitId : undefined}
      onClick={() => {
        pressed.current = true
        doRefresh.mutate(c.id)
      }}
    >
      <RefreshCw aria-hidden className={cn('size-4 shrink-0', busy && 'motion-safe:animate-spin')} />
      <span className={cn(slim && '@max-[34rem]:sr-only')}>{busy ? 'Refreshing…' : label}</span>
    </Button>
  )
  const approve = (label: string) => (
    <Button title="Opens your bank" disabled={!online || busy || doReconnect.isPending} onClick={() => doReconnect.mutate()}>
      {doReconnect.isPending ? 'Opening your bank…' : label}
    </Button>
  )
  const action = (() => {
    if (need === 'application') return <ApplicationsLink className="bg-surface text-foreground" />
    if (!canWrite) return undefined
    if (b.renewDue) return approve('Renew access')
    switch (need) {
      case 'reconnect':
        return approve('Reconnect bank')
      case 'renew':
        return approve('Renew access')
      case 'unfinished':
        return (
          <Button variant="outline" className="bg-surface text-foreground" disabled={!online} onClick={(e) => onAsk(b, e.currentTarget)}>
            Remove entry
          </Button>
        )
      case 'refresh-after-renewal':
        return refreshButton('Refresh now', { primary: true })
      case 'first-fetch':
        return refreshButton('Fetch accounts', { primary: true })
      case 'waiting':
        return refreshButton('Try again')
      case 'refresh':
        return refreshButton(d.kind === 'temporary' || (d.kind === 'ok' && d.partial) ? 'Try again' : 'Refresh now', { primary: true })
    }
    return undefined
  })()
  // The header's Refresh stays whenever the band does not already offer one.
  const headerRefresh = canWrite && c.status === 'active' && d.kind !== 'reconnect' && (!action || need === 'renew' || b.renewDue)
  const menu: MenuAction[] = [
    { key: 'details', label: 'Connection details', onSelect: (trigger) => setOpened({ o: { what: 'bank' }, trigger }) },
    ...(canWrite && need !== 'unfinished'
      ? [{ key: 'disconnect', label: 'Disconnect', destructive: true, onSelect: (t: HTMLElement | null) => onAsk(b, t), ...(busy ? { why: 'Wait for the refresh to end.' } : !online ? { why: 'Not available offline.' } : {}) }]
      : []),
  ]

  // Beside the button that was pressed, not under the facts.
  const message = reconnectError(doReconnect.error) ?? (doRefresh.isError && !busy ? refreshProblem(doRefresh.error) : undefined)
  const ended = d.kind === 'reconnect'
  const run = c.last_refresh_run
  const next = c.schedule?.next_attempt_at
  const manyFetches = new Set(reported(c).map((a) => a.freshness.last_success_at)).size > 1
  const facts = (
    <dl className="grid gap-x-6 gap-y-3 @min-[17rem]:grid-cols-2 @min-[40rem]:grid-cols-4">
      <Fact
        label={manyFetches ? 'Oldest fetch' : 'Fetched'}
        sub={
          run && run.outcome !== 'succeeded' && triedSince(run.finished_at, b.fetchedAt) ? (
            <>
              tried <RelativeTime value={run.finished_at} />
            </>
          ) : undefined
        }
      >
        {b.fetchedAt ? <RelativeTime value={b.fetchedAt} /> : 'Not yet'}
      </Fact>
      <Fact label={reported(c).length > 1 ? 'Oldest bank date' : 'Bank date'}>{b.bankDate ? <DateText value={b.bankDate} /> : reported(c).length > 0 ? 'Not given' : 'None yet'}</Fact>
      {c.consent_valid_until && (
        <Fact label={ended ? 'Access' : 'Access until'} soon={c.consent_expires_soon} sub={ended ? undefined : accessLeft(c, now)}>
          {ended ? 'Ended' : <DateText value={day(c.consent_valid_until)} />}
        </Fact>
      )}
      <Fact label="Next fetch">{ended ? 'After you reconnect' : busy ? 'Running now' : !next ? 'Not planned' : Date.parse(next) > now ? <TimeLeft value={next} /> : 'Due now'}</Fact>
    </dl>
  )
  const account = opened && opened.o.what !== 'bank' ? c.accounts.find((a) => a.id === (opened.o as { id: string }).id) : undefined
  const sheet = { focusInstead: backTo(opened?.trigger), onClose: () => setOpened(undefined) }

  return (
    <article aria-labelledby={headingId} data-bank={need} data-connection-status={c.status} className="overflow-clip rounded-card border border-border bg-surface shadow-card">
      <div className={cn('@container space-y-4 py-4 sm:py-5', LEAD)}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-3">
          <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-secondary text-label font-semibold text-secondary-foreground @max-[14rem]:hidden">
            {initials(name)}
          </span>
          <div className="min-w-[min(9rem,100%)] flex-1">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
              <h2 id={headingId} ref={heading} tabIndex={-1} className="scroll-my-4 rounded-sm text-heading font-semibold [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                {name}
              </h2>
              <span className={WRAPS}>
                <BankPill b={b} />
              </span>
              {c.environment === 'sandbox' && (
                <span className={WRAPS}>
                  <Chip>Sandbox, simulated bank</Chip>
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
              {countryName(c.institution.country)}
              {SEP}
              {MODE[c.mode]}
              {SEP}
              <span className="inline-block max-w-full">{c.application}</span>
            </p>
          </div>
          {(c.status === 'active' || c.status === 'reconnect_required') && <div className="order-2 w-full @min-[60rem]:order-none @min-[60rem]:w-[54%]">{facts}</div>}
          <div className="flex items-center justify-end gap-1.5 @min-[60rem]:min-w-[11.75rem]">
            {headerRefresh && refreshButton('Refresh', { slim: true })}
            <ActionsMenu id={'bank-' + c.id} name={name} actions={menu} className="lg:size-9" />
          </div>
          {(message || (need !== 'running' && need !== 'none')) && (
            <div className="order-1 flex w-full flex-col gap-2">
              {need !== 'running' && need !== 'none' && <Problem b={b} action={action} canWrite={canWrite} />}
              <FormError message={message} className={BELOW_MESSAGE} />
            </div>
          )}
        </div>
        {wait > 0 && !busy && canWrite && (
          <p id={waitId} className="text-xs text-muted-foreground">
            {run?.outcome === 'succeeded' ? 'Refreshed just now.' : 'The bank was asked just now.'} You can refresh again in {wait} min{b.planned ? '; Ledger also fetches by itself.' : '.'}
          </p>
        )}
        {busy && (
          <p role="status" className="text-small text-muted-foreground">
            Asking the bank. This can take a minute; nothing below changes until it ends.
          </p>
        )}
      </div>
      <Accounts b={b} onOpen={(o, trigger) => setOpened({ o, trigger })} />
      {opened?.o.what === 'bank' && <BankDetails b={b} {...sheet} />}
      {opened?.o.what === 'account' && account && <AccountDetails a={account} bank={name} {...sheet} />}
      {opened?.o.what === 'organise' && account && <OrganiseSheet a={account} {...sheet} />}
    </article>
  )
}

/** Below 34rem of card the action takes the row beside the menu, and below 14rem a row of its own (a phone at 200 % text). */
const ROW_ACTION = 'max-w-full @max-[34rem]:min-h-11 @max-[34rem]:flex-1 @max-[14rem]:basis-full @max-[14rem]:px-2'

function OffRow({ b, canWrite, onDisconnect, onDelete }: { b: Bank; canWrite: boolean; onDisconnect: Ask; onDelete: Ask }) {
  const { c } = b
  const online = useOnline()
  const day = useDay()
  const doReconnect = useReconnect(c.id)
  const [trigger, setTrigger] = useState<HTMLElement | null>()
  const never = !c.consent_granted_at
  const words = doReconnect.isPending ? 'Opening your bank…' : never ? 'Connect' : 'Reconnect bank'
  return (
    <li data-bank="off" className={cn('@container space-y-3 py-3.5', LEAD)}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
        <div className="min-w-[min(12rem,100%)] flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h3 className="text-sm font-semibold [overflow-wrap:anywhere]">{c.institution.name}</h3>
            {!never && (
              <span className={WRAPS}>
                <BankPill b={b} />
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {never ? (
              'Removed before it ever connected. No accounts, nothing stored.'
            ) : b.appOff ? (
              b.onlyAppOff ? (
                <>
                  Its bank application <Mono>{c.application}</Mono> is turned off: nothing new is fetched until it is turned on again.
                  {c.accounts.length > 0 && ' Its last balances still count.'}
                </>
              ) : (
                <>
                  {/* Disconnected by the person, so left out of the totals like every disconnected bank (ADR-0112). */}
                  {c.accounts.length > 0 && `${plural(c.accounts.length, 'account')} kept, not counted. `}
                  Its bank application <Mono>{c.application}</Mono> is turned off, so this bank cannot be reconnected{canWrite ? '. Turn it on first.' : ' until it is turned on again.'}
                </>
              )
            ) : (
              <>
                {c.accounts.length > 0 ? plural(c.accounts.length, 'account') + ' kept, not counted' : 'No accounts were fetched'}
                {b.fetchedAt && (
                  <>
                    {SEP}fetched <DateText value={day(b.fetchedAt)} />
                  </>
                )}
                {b.bankDate && (
                  <>
                    {SEP}bank date <DateText value={b.bankDate} />
                  </>
                )}
              </>
            )}
          </p>
        </div>
        <div className="flex min-w-0 items-center gap-2 @max-[34rem]:w-full @max-[14rem]:flex-wrap">
          {b.appOff ? (
            <ApplicationsLink className={ROW_ACTION} />
          ) : (
            canWrite && (
              <Button variant="outline" title="Opens your bank" aria-label={`${words} ${c.institution.name}`} className={ROW_ACTION} disabled={!online || doReconnect.isPending} onClick={() => doReconnect.mutate()}>
                {words}
              </Button>
            )
          )}
          <ActionsMenu id={'bank-' + c.id} name={c.institution.name} className="ml-auto lg:size-9" actions={[
              { key: 'details', label: 'Connection details', onSelect: (t) => setTrigger(t) },
              // Only the application is off: the bank is still connected in Ledger, and can be disconnected (C-BANK-NOAPP-1).
              ...(canWrite && b.onlyAppOff
                ? [{ key: 'disconnect', label: 'Disconnect', destructive: true, onSelect: (t: HTMLElement | null) => onDisconnect(b, t), why: online ? undefined : 'Not available offline.' }]
                : []),
              ...(canWrite
                ? [
                    {
                      key: 'delete',
                      label: never ? 'Delete entry…' : 'Delete bank and data…',
                      destructive: true,
                      apart: true,
                      // Its stored status is still active, so the server would refuse.
                      why: b.onlyAppOff ? 'Only a disconnected bank can be deleted. Disconnect it first.' : undefined,
                      onSelect: (t: HTMLElement | null) => onDelete(b, t),
                    },
                  ]
                : []),
            ]} />
        </div>
      </div>
      <FormError message={reconnectError(doReconnect.error)} className={BELOW_MESSAGE} />
      {trigger !== undefined && <BankDetails b={b} focusInstead={backTo(trigger)} onClose={() => setTrigger(undefined)} />}
    </li>
  )
}

/** The id of the Not connected heading: a bank that was just disconnected moves under it, and the focus with it. */
export const NOT_CONNECTED = 'not-connected'

/** Banks that fetch nothing by choice, after the ones that do: one card, one row each, never in the error colour. */
export function NotConnected({ banks, canWrite, onDisconnect, onDelete, notices }: { banks: Bank[]; canWrite: boolean; onDisconnect: Ask; onDelete: Ask; notices?: ReactNode }) {
  if (banks.length === 0) return null
  return (
    <Card role="region" aria-labelledby={NOT_CONNECTED} className="overflow-clip">
      <div className={cn('flex flex-wrap items-center gap-2.5 py-4', LEAD)}>
        <IconBox icon={Unplug} />
        <div className="min-w-[min(10rem,100%)] flex-1">
          <h2 id={NOT_CONNECTED} tabIndex={-1} className="rounded-sm text-heading font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            Not connected <span className="ml-1 font-medium text-muted-foreground">{banks.length}</span>
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">Nothing new is fetched. What was stored stays, with its dates{canWrite && ', until you delete it'}.</p>
        </div>
      </div>
      {notices}
      <ul className="divide-y divide-border border-t border-border">
        {banks.map((b) => (
          <OffRow key={b.c.id} b={b} canWrite={canWrite} onDisconnect={onDisconnect} onDelete={onDelete} />
        ))}
      </ul>
    </Card>
  )
}

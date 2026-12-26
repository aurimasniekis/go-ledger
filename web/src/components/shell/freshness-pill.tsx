import type { ComponentType } from 'react'
import { Link } from '@tanstack/react-router'
import { CircleCheck, CircleHelp, History, Landmark, OctagonX, PowerOff, Unplug, WifiOff } from 'lucide-react'
import { cn } from '@/lib/utils'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { parseBankDate, parseFetchedAt, readFreshness } from '@/lib/freshness'
import { relativeTime, relativeTimeSpoken } from '@/lib/relative-time'
import { useReportingZone } from '@/lib/reporting-zone'
import { useNow } from '@/components/relative-time'
import { useConnections } from '@/features/banking/api'
import { onlyApplicationOff } from '@/features/banking/application-off'
import { connectionFreshness, noAccounts } from '@/features/banking/diagnosis'
import type { BankAccount, BankConnection, FreshnessState } from '@/features/banking/types'

// The FreshnessPill (spec v2 3.3, C-UI-AUDIT-ANSWERS 1): the state of the bank data in the shell, worst first, with the
// two clocks kept apart: our fetch ("fetched 18 h ago") and the bank's own date ("oldest bank date 2026-11-14"). The
// word "Fresh" is never used here: a fresh fetch with an old bank date is called out instead.

export type PillTone = 'fresh' | 'stale' | 'error' | 'neutral'

export interface PillReading {
  /** Which rule chose the wording; tests and the data attribute use it. */
  state: 'fresh' | 'stale' | 'old-bank-date' | 'bank-date-unknown' | 'failed' | 'reconnect' | 'app-off' | 'disconnected' | 'never' | 'no-accounts' | 'offline' | 'none' | 'unknown'
  tone: PillTone
  /** The first clause: all a phone shows. */
  short: string
  /** The rest of the sentence on desktop ("oldest bank date 2026-11-14"), if any. */
  detail?: string
  /** The whole sentence in plain words, relative times spelled out (for logs and tests; the link's name is its visible text). */
  spoken: string
}

const counted = (c: BankConnection) => c.accounts.filter((a) => !a.no_longer_reported)

/**
 * The bank's own date for an account: the latest reference date among its balances (booked first when it has one).
 * Fails closed (C-UI-S2B-3): undefined, meaning unknown, when no balance has a date or any date does not parse
 * ("2026-02-30"), so an account whose bank date cannot be read never counts as fresh.
 */
export function accountBankDate(a: BankAccount): string | undefined {
  const balances = a.balances ?? []
  if (balances.some((b) => !!b.reference_date && parseBankDate(b.reference_date) === undefined)) return undefined
  const dates = balances.map((b) => b.reference_date).filter((d): d is string => !!d)
  const booked = balances.filter((b) => b.type === 'booked').map((b) => b.reference_date).filter((d): d is string => !!d)
  const pick = booked.length ? booked : dates
  return pick.length ? [...pick].sort().at(-1) : undefined
}

const oldest = (xs: string[]) => (xs.length ? [...xs].sort()[0] : undefined)

/** The oldest fetch behind the pill's reading: over the banks and accounts it speaks of, or none when nothing was fetched. */
export function oldestFetchOf(all: BankConnection[]): string | undefined {
  const banks = all.filter((c) => c.status === 'active' || c.status === 'reconnect_required' || onlyApplicationOff(c))
  return oldest(banks.flatMap((c) => counted(c).map((a) => a.freshness.last_success_at)).filter((t): t is string => parseFetchedAt(t ?? undefined) !== undefined))
}
const ofBanks = (n: number, total: number) => (total > 1 ? `${n} of ${total} banks` : 'Bank data')

/**
 * Reads the connections into the pill's wording. Pure: the clock, the zone and the network state are arguments.
 * Only the banks Ledger still fetches count, and those whose application is off. A bank the person disconnected and an entry
 * that never finished connecting are not a fault of the bank data, so they never colour the pill (C-UI-CONN-1): with nothing
 * else it says that no bank is being fetched, as Bank connections does. A bank whose application is off (the server's
 * no_provider) still counts in Balance but no longer updates, so the pill must not read as fresh (C-UI-CONN-2).
 * A bank that reports no account (see noAccounts) does not count either; with nothing else counted it says "No accounts".
 * Worst first: offline, then reconnect needed (reconnect_required), then a failed refresh, then an application off, then stale,
 * then a fresh fetch with a bank date more than 3 days behind it, then an account whose bank date is missing or cannot be
 * read (never fresh: it fails closed), then never fetched, then fresh.
 */
export function pillReading(all: BankConnection[], { online, now, timeZone }: { online: boolean; now: number; timeZone: string }): PillReading {
  const connections = all.filter((c) => (c.status === 'active' || c.status === 'reconnect_required') && !noAccounts(c))
  const appOff = all.filter(onlyApplicationOff)
  const fetches = [...connections, ...appOff].flatMap((c) => counted(c).map((a) => a.freshness.last_success_at)).filter((t): t is string => parseFetchedAt(t ?? undefined) !== undefined)
  if (!online) {
    const newest = fetches.length ? [...fetches].sort().at(-1)! : undefined
    return newest
      ? { state: 'offline', tone: 'neutral', short: 'Offline', detail: `data from ${relativeTime(newest, now)}`, spoken: `Offline. Data from ${relativeTimeSpoken(newest, now)}` }
      : { state: 'offline', tone: 'neutral', short: 'Offline', spoken: 'Offline' }
  }
  const total = connections.length + appOff.length
  if (total === 0) {
    if (all.some(noAccounts)) return { state: 'no-accounts', tone: 'neutral', short: 'No accounts', spoken: 'No accounts' }
    const short = all.length ? 'No bank is being fetched' : 'No bank connected'
    return { state: all.length ? 'disconnected' : 'none', tone: 'neutral', short, spoken: short }
  }
  // Each bank's freshness as Bank connections and Accounts read it (features/banking/diagnosis).
  const is = (state: FreshnessState) => connections.filter((c) => connectionFreshness(c) === state)
  const reconnect = is('reconnect_required')
  if (reconnect.length) {
    const detail = total > 1 ? `${reconnect.length} of ${total} banks` : undefined
    return { state: 'reconnect', tone: 'error', short: 'Reconnect needed', detail, spoken: `Reconnect needed${detail ? ': ' + detail : ''}` }
  }
  const failed = is('failed')
  if (failed.length) {
    const detail = total > 1 ? `${failed.length} of ${total} banks` : undefined
    return { state: 'failed', tone: 'error', short: 'Bank refresh failed', detail, spoken: `Bank refresh failed${detail ? ': ' + detail : ''}` }
  }
  if (appOff.length) {
    const detail = total > 1 ? `${appOff.length} of ${total} banks` : undefined
    return { state: 'app-off', tone: 'stale', short: 'Application off', detail, spoken: `Application off${detail ? ': ' + detail : ''}` }
  }
  const accounts = connections.flatMap(counted)
  const bankDates = accounts.map(accountBankDate).filter((d): d is string => !!d)
  const stale = is('stale')
  if (stale.length) {
    const short = `${ofBanks(stale.length, total)} stale`
    const old = oldest(bankDates)
    const detail = old ? `oldest bank date ${old}` : undefined
    return { state: 'stale', tone: 'stale', short, detail, spoken: detail ? `${short}. Oldest bank date ${old}` : short }
  }
  const never = is('never_refreshed')
  const oldestFetch = oldest(fetches)
  // Each account's bank date against its own fetch, in the reporting zone. An unknown date is handled below: never fresh.
  const lagging = accounts.filter((a) => {
    const date = accountBankDate(a)
    return date !== undefined && readFreshness(a.freshness.last_success_at ?? undefined, date, timeZone) !== 'fresh'
  })
  if (lagging.length && oldestFetch) {
    // The warning leads (C-UI-S2B-2): a phone shows only this clause, so it must never be the reassuring fetch time.
    const old = oldest(lagging.map(accountBankDate).filter((d): d is string => !!d))!
    const short = `${accounts.length > 1 ? 'Oldest bank date' : 'Bank date'} ${old}`
    return {
      state: 'old-bank-date',
      tone: 'stale',
      short,
      detail: `fetched ${relativeTime(oldestFetch, now)}`,
      spoken: `${short}. Bank data fetched ${relativeTimeSpoken(oldestFetch, now)}`,
    }
  }
  // Fail closed (C-UI-S2B-3): a fetched account with no bank date, or one that does not parse, is not fresh.
  const unknownDate = connections.filter((c) => connectionFreshness(c) !== 'never_refreshed').flatMap(counted).filter((a) => accountBankDate(a) === undefined)
  if (unknownDate.length && oldestFetch) {
    const detail = `${accounts.length > 1 ? `${unknownDate.length} of ${accounts.length} accounts · ` : ''}fetched ${relativeTime(oldestFetch, now)}`
    return {
      state: 'bank-date-unknown',
      tone: 'stale',
      short: 'Bank date unknown',
      detail,
      spoken: `Bank date unknown${accounts.length > 1 ? ` for ${unknownDate.length} of ${accounts.length} accounts` : ''}. Bank data fetched ${relativeTimeSpoken(oldestFetch, now)}`,
    }
  }
  if (never.length === total || !oldestFetch) return { state: 'never', tone: 'neutral', short: 'Not fetched yet', spoken: 'Bank data not fetched yet' }
  if (never.length) {
    const short = `${never.length} of ${total} banks not fetched yet`
    return { state: 'never', tone: 'neutral', short, spoken: short }
  }
  const short = `Bank data fetched ${relativeTime(oldestFetch, now)}`
  return { state: 'fresh', tone: 'fresh', short, spoken: `Bank data fetched ${relativeTimeSpoken(oldestFetch, now)}` }
}

const ICON: Record<PillReading['state'], ComponentType<{ className?: string; 'aria-hidden'?: boolean }>> = {
  fresh: CircleCheck,
  stale: History,
  'old-bank-date': History,
  'bank-date-unknown': CircleHelp,
  failed: OctagonX,
  reconnect: OctagonX,
  'app-off': PowerOff,
  disconnected: Unplug,
  never: CircleHelp,
  'no-accounts': Landmark,
  offline: WifiOff,
  none: CircleHelp,
  unknown: CircleHelp,
}
const TONE: Record<PillTone, string> = {
  fresh: 'text-status-paid',
  stale: 'text-status-stale',
  error: 'text-status-error',
  neutral: 'text-muted-foreground',
}

// A wrapped line never breaks a date at its hyphens ("2026-11-" / "14").
const keepDates = (text: string) =>
  text.split(/(\d{4}-\d{2}-\d{2})/).map((part, i) =>
    i % 2 ? (
      <span key={i} className="whitespace-nowrap">
        {part}
      </span>
    ) : (
      part
    ),
  )

/** The pill as drawn: a link to Bank connections. compact shows the first clause only (phones). */
export function FreshnessPillView({ reading, compact = false, className }: { reading: PillReading; compact?: boolean; className?: string }) {
  const Icon = ICON[reading.state]
  return (
    <Link
      to="/connections"
      data-freshness={reading.state}
      title="Open bank connections"
      className={cn(
        'inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-xl border border-border bg-surface px-3 text-xs font-medium shadow-card hover:bg-muted lg:min-h-10',
        // The state wraps instead of being cut off, so it reads at 200% text (WCAG 1.4.4, 1.4.10). The desktop pill stays on
        // one line while the top bar has room for it.
        compact ? 'py-2 text-left whitespace-normal' : 'py-1 text-left',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        className,
      )}
    >
      <Icon aria-hidden className={cn('size-4 shrink-0', TONE[reading.tone])} />
      {/* The name is the visible text (WCAG 2.5.3); on a phone the rest of the sentence stays in it, visually hidden.
          On a desktop with no room for both, the detail moves under the state. */}
      <span className="flex min-w-0 flex-wrap gap-x-1.5">
        <span className="min-w-0 break-words">{compact ? reading.short : keepDates(reading.short)}</span>
        {reading.detail && <span className={compact ? 'sr-only' : 'min-w-0 break-words text-muted-foreground'}> · {compact ? reading.detail : keepDates(reading.detail)}</span>}
      </span>
    </Link>
  )
}

/**
 * The shell's pill: hidden without connections:read (spec v2 3.3). Reads GET /bank-connections through the Connections
 * page's own query, so a refresh or reconnect there updates it, and the bank dates of each connection's accounts.
 */
export function FreshnessPill({ compact = false, className }: { compact?: boolean; className?: string }) {
  const me = useMe()
  const allowed = holds(me.data?.grants, 'connections:read')
  if (!allowed) return null
  return <AllowedPill compact={compact} className={className} />
}

function AllowedPill({ compact, className }: { compact: boolean; className?: string }) {
  const list = useConnections()
  const online = useOnline()
  const now = useNow()
  const timeZone = useReportingZone()
  if (!list.data) {
    if (online && list.isPending) return null
    const reading: PillReading = online
      ? { state: 'unknown', tone: 'neutral', short: 'Bank state not read', spoken: 'Bank data state could not be loaded' }
      : { state: 'offline', tone: 'neutral', short: 'Offline', spoken: 'Offline' }
    return <FreshnessPillView reading={reading} compact={compact} className={className} />
  }
  return <FreshnessPillView reading={pillReading(list.data, { online, now, timeZone })} compact={compact} className={className} />
}

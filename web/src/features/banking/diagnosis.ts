import { accountBankDate } from '@/components/shell/freshness-pill'
import { BANK_DATE_LAG_DAYS, bankDateLagDays } from '@/lib/freshness'
import { onlyApplicationOff } from './application-off'
import type { BankAccount, BankConnection, BankError, FreshnessState } from './types'

/**
 * What a connection needs from the user, decided from what the server says and nothing else. The two
 * failures people confuse are kept apart on purpose:
 *  - reconnect: the bank consent ended or was withdrawn. Retrying cannot help; only approving again at the bank does.
 *  - temporary: the bank or provider could not be reached (or asked for a pause). Retrying later can help; the consent is fine.
 * A permanent refusal is a third thing: neither a reconnect nor a retry will change it.
 */
export type Diagnosis =
  | { kind: 'pending' }
  | { kind: 'consent_failed'; error: BankError | null }
  | { kind: 'reconnect'; error: BankError | null }
  | { kind: 'disconnected' }
  | { kind: 'temporary'; error: BankError; rateLimited: boolean; nextAttemptAt: string | null }
  | { kind: 'rejected'; error: BankError }
  | { kind: 'reconnected'; lastRefreshedAt: string | null }
  | { kind: 'ok'; partial: boolean }

export function diagnose(c: BankConnection): Diagnosis {
  switch (c.status) {
    case 'pending':
      return { kind: 'pending' }
    case 'failed':
      return { kind: 'consent_failed', error: c.last_error }
    case 'reconnect_required':
      return { kind: 'reconnect', error: c.last_error }
    case 'disconnected':
      return { kind: 'disconnected' }
  }
  const run = c.last_refresh_run
  const err = run?.error
  if (err && run.outcome !== 'succeeded') {
    // A refresh that began before the current consent was granted speaks for the old access, whatever error it met first
    // (a run keeps only that one, and may have been refused later, after the renewal): the user has reconnected since.
    // The card says so, offers a refresh, and does not call the data fresh until one succeeds.
    if (c.consent_granted_at && Date.parse(run.started_at) < Date.parse(c.consent_granted_at)) {
      return { kind: 'reconnected', lastRefreshedAt: lastRefreshedAt(c) }
    }
    if (err.kind === 'reconnect_required') return { kind: 'reconnect', error: err }
    if (err.kind === 'permanent') return { kind: 'rejected', error: err }
    const next = c.schedule && ['backoff', 'rate_limited', 'budget_exhausted'].includes(c.schedule.state) ? c.schedule.next_attempt_at : null
    return { kind: 'temporary', error: err, rateLimited: err.kind === 'rate_limited', nextAttemptAt: next }
  }
  if (leftFromOldAccess(c)) return { kind: 'reconnected', lastRefreshedAt: lastRefreshedAt(c) }
  return { kind: 'ok', partial: run?.outcome === 'partial' }
}

/**
 * A run that has not finished says nothing yet, while the accounts keep what they met before it. On an active connection
 * an old refusal, or a failure on an account with no success since the current consent, still belongs to the access from
 * before the renewal: the bank reads as renewed meanwhile, as its accounts do, never as "Refresh failed".
 */
function leftFromOldAccess(c: BankConnection): boolean {
  const run = c.last_refresh_run
  const granted = c.consent_granted_at
  if (c.status !== 'active' || !granted || (run?.outcome !== 'running' && run?.outcome !== 'interrupted')) return false
  return c.accounts.some((a) => {
    const f = a.freshness
    if (a.no_longer_reported || (f.state !== 'failed' && f.state !== 'reconnect_required')) return false
    return f.state === 'reconnect_required' || f.last_error?.kind === 'reconnect_required' || !f.last_success_at || Date.parse(f.last_success_at) < Date.parse(granted)
  })
}

/** How long a run counts as running: the server's own lease, after which another run may replace it. */
export const REFRESH_LEASE_MS = 30 * 60_000

/**
 * Whether a refresh is going on, by the one rule every screen uses. A run stored as running for longer than the lease has
 * died with its process: it counts as not running, so it can hide nothing. Its age is measured on the server's own clock.
 */
export function refreshRunning(c: BankConnection): boolean {
  if (!c.refresh_running) return false
  const run = c.last_refresh_run
  return !(run?.outcome === 'running' && Date.parse(c.as_of) - Date.parse(run.started_at) >= REFRESH_LEASE_MS)
}

/** The newest successful refresh across a connection's accounts, or null when none ever succeeded. */
export function lastRefreshedAt(c: BankConnection): string | null {
  let best: string | null = null
  for (const a of c.accounts) {
    const t = a.freshness.last_success_at
    if (t && (best === null || Date.parse(t) > Date.parse(best))) best = t
  }
  return best
}

/** What one account's badge says. An account failure never claims a reconnect unless its error kind says so. */
export type AccountState = 'fresh' | 'stale' | 'never' | 'reconnect' | 'temporary' | 'rejected' | 'disconnected'

/**
 * An account's old failure is superseded when it belongs to the access from before the current consent and the
 * connection is active again: the user has reconnected since. Decided per account, so a running refresh or an account
 * that is no longer reported (and keeps its old error) is judged by its own last attempt.
 */
export function accountSuperseded(a: BankAccount, c: BankConnection): boolean {
  return supersededByRenewal(a.freshness, a.freshness.last_error?.kind, c)
}

/** What any reading of an account says about its freshness: the bank account's, the outlook's or a transaction's. */
interface Clocks {
  state: FreshnessState
  last_success_at: string | null
  last_attempt_at: string | null
}

export function supersededByRenewal(f: Clocks, errorKind: string | null | undefined, c: BankConnection): boolean {
  if (c.status !== 'active' || !c.consent_granted_at || !f.last_attempt_at) return false
  const refused = f.state === 'reconnect_required' || errorKind === 'reconnect_required'
  // Any other failure is superseded only where the bank itself reads as renewed, so the two never differ.
  if (!refused) return f.state === 'failed' && diagnose(c).kind === 'reconnected'
  // The account is being fetched right now on an active connection: the consent is good, and the old refusal stays only
  // until the refresh ends (the attempt is stamped before the old error is cleared).
  if (refused && refreshRunning(c)) return true
  // A run that began before the renewal speaks for the old access, also for an account it reached afterwards: the bank
  // reads as renewed, so its accounts do too.
  if (diagnose(c).kind === 'reconnected') return true
  return Date.parse(f.last_attempt_at) < Date.parse(c.consent_granted_at)
}

/** Whether the bank's access has ended or was withdrawn, so only approving it again helps: no end date applies to it. */
export function accessEnded(c: BankConnection): boolean {
  const d = diagnose(c)
  if (d.kind === 'reconnected') return false
  return c.needs_reconnect || d.kind === 'reconnect' || c.freshness === 'reconnect_required' || (c.freshness === 'failed' && c.last_error?.kind === 'reconnect_required')
}

/**
 * The freshness every screen shows for an account: the server's state, read with the bank's access as Bank connections
 * reads it. A refresh refused for want of access is "reconnect needed", never only "failed"; after a renewal that old
 * failure no longer applies, and until a refresh succeeds the data is stale. `c` is undefined while the connection is
 * not known (loading, or no connections:read): then only the account's own facts speak.
 */
export function shownFreshness(f: Clocks, errorKind: string | null | undefined, c: BankConnection | undefined): FreshnessState {
  if (f.state === 'disconnected') return f.state
  if (c && supersededByRenewal(f, errorKind, c)) return f.last_success_at ? 'stale' : 'never_refreshed'
  if (c && accessEnded(c)) return 'reconnect_required'
  return f.state === 'failed' && errorKind === 'reconnect_required' ? 'reconnect_required' : f.state
}

/** Whether anything was ever fetched from the bank: the latest refresh succeeded, or an account, reported or not, has a success. */
const wasFetched = (c: BankConnection) => c.last_refresh_run?.outcome === 'succeeded' || lastRefreshedAt(c) !== null

/**
 * A bank that was fetched and reports no account (none, or none any more), with nothing wrong with its access or its latest
 * refresh. It reads "No accounts": neither current nor "not fetched yet", and beside other banks it is not counted.
 */
export function noAccounts(c: BankConnection): boolean {
  return c.status === 'active' && reported(c).length === 0 && diagnose(c).kind === 'ok' && wasFetched(c)
}

/** The same reading for a whole bank, for the top bar and the Banks card on Accounts. Ask noAccounts first. */
export function connectionFreshness(c: BankConnection): FreshnessState {
  if (accessEnded(c)) return 'reconnect_required'
  const d = diagnose(c)
  if (d.kind === 'reconnected') return lastRefreshedAt(c) ? 'stale' : 'never_refreshed'
  // With no reported account nothing else tells that the latest refresh failed, and a bank fetched before is not "not fetched yet".
  if ((d.kind === 'temporary' || d.kind === 'rejected') && c.status === 'active' && reported(c).length === 0 && wasFetched(c)) return 'failed'
  return c.freshness
}

export function accountState(a: BankAccount, superseded = false): AccountState {
  const f = a.freshness
  // After a reconnect the old "reconnect needed" no longer applies, but nothing has been refreshed yet: stale, never fresh
  // (or "never refreshed" when no refresh ever succeeded).
  if (superseded) return f.last_success_at ? 'stale' : 'never'
  switch (f.state) {
    case 'fresh':
      return 'fresh'
    case 'stale':
      return 'stale'
    case 'never_refreshed':
      return 'never'
    case 'reconnect_required':
      return 'reconnect'
    case 'disconnected':
      return 'disconnected'
    case 'failed':
      return f.last_error?.kind === 'permanent' ? 'rejected' : f.last_error?.kind === 'reconnect_required' ? 'reconnect' : 'temporary'
  }
}

export const BALANCE_LABEL: Record<string, string> = { booked: 'Booked', available: 'Available', expected: 'Expected', other: 'Other' }

/** What a bank needs, from the person or from nobody: the page's order, its band and its one action follow from it. */
export type Need =
  | 'reconnect' // approve access again at the bank
  | 'application' // access ended, but its bank application is off: that comes first
  | 'renew' // access ends within 14 days
  | 'refresh-after-renewal'
  | 'first-fetch'
  | 'refresh'
  | 'unfinished' // never connected: remove the entry
  | 'refused' // the provider refused the request: nothing here repairs it
  | 'waiting' // Ledger tries again by itself
  | 'running'
  | 'old-bank-date'
  | 'bank-date-unknown'
  | 'no-accounts'
  | 'none'
  | 'off' // disconnected, or its application is off

/** How current the fetched data is, apart from what the bank needs: access can end soon while the data is behind too. */
export type DataState = 'current' | 'behind' | 'refused' | 'running' | 'old-bank-date' | 'bank-date-unknown' | 'no-accounts'

export interface Bank {
  c: BankConnection
  d: Diagnosis
  need: Need
  data: DataState
  /** The oldest successful fetch and the oldest bank date over the accounts the bank still reports. */
  fetchedAt?: string
  bankDate?: string
  /** The largest number of days a bank date is behind its own fetch. */
  lagDays: number
  /** The bank application this bank was connected with is not in force, so it can be neither fetched nor reconnected. */
  appOff: boolean
  /**
   * The bank reads as disconnected only because its application is off: its stored status is still active. The server
   * reports no_provider for exactly these connections, at once and also with background refresh off.
   */
  onlyAppOff: boolean
  /** Ledger has a next fetch planned, so it goes on by itself. */
  planned: boolean
  /** Access ends soon or has ended while the last refresh is what the bank's card is about: the renewal is offered beside it. */
  renewDue: boolean
}

const oldest = (v: (string | null | undefined)[]) => v.filter((x): x is string => !!x).sort()[0]

/** The accounts the bank still reports. */
export const reported = (c: BankConnection) => c.accounts.filter((a) => !a.no_longer_reported)

/**
 * Reads one bank. `appsOn` are the names of the bank applications in force, undefined while they are not known (then only
 * the scheduler tells that one is off). `refreshing` is a refresh this page has asked for and not heard back from.
 */
export function readBank(c: BankConnection, { appsOn, zone, refreshing = false }: { appsOn?: string[]; zone: string; refreshing?: boolean }): Bank {
  const d = diagnose(c)
  const live = reported(c)
  const lags = live.map((a) => bankDateLagDays(a.freshness.last_success_at ?? undefined, accountBankDate(a), zone))
  const onlyAppOff = onlyApplicationOff(c)
  const appOff = onlyAppOff || (!!appsOn && !appsOn.includes(c.application))
  const planned = !!c.schedule?.next_attempt_at
  const running = c.status === 'active' && (refreshRunning(c) || refreshing)

  const data: DataState = (() => {
    if (running) return 'running'
    if (d.kind === 'rejected') return 'refused'
    if (d.kind !== 'ok' || (d.partial && live.length > 0)) return 'behind'
    // No accounts is the bank's answer only once something was fetched; otherwise nothing was fetched yet.
    if (live.length === 0) return noAccounts(c) ? 'no-accounts' : 'behind'
    if (c.freshness !== 'fresh') return 'behind'
    if (lags.some((l) => l !== undefined && l > BANK_DATE_LAG_DAYS)) return 'old-bank-date'
    // Fails closed, like the top-bar pill: a balance whose date is missing or unreadable is never called current.
    if (lags.some((l) => l === undefined)) return 'bank-date-unknown'
    return 'current'
  })()

  const need: Need = (() => {
    if (d.kind === 'disconnected') return 'off'
    if (d.kind === 'pending' || d.kind === 'consent_failed') return 'unfinished'
    if (running) return 'running'
    if (d.kind === 'reconnect') return appOff ? 'application' : 'reconnect'
    if (d.kind === 'reconnected') return 'refresh-after-renewal'
    if (d.kind === 'temporary') return d.nextAttemptAt ? 'waiting' : 'refresh'
    if (d.kind === 'rejected') return 'refused'
    if (c.consent_expires_soon) return 'renew'
    if (d.partial && data !== 'no-accounts') return planned ? 'waiting' : 'refresh'
    if (data === 'behind') return live.length === 0 ? 'first-fetch' : 'refresh'
    return data === 'current' ? 'none' : (data as 'old-bank-date' | 'bank-date-unknown' | 'no-accounts')
  })()

  // The run's own finish time, when its last refresh succeeded; the connection's last good refresh is the last fallback.
  const finishedRun = c.last_refresh_run?.outcome === 'succeeded' ? (c.last_refresh_run.finished_at ?? undefined) : undefined
  return {
    c,
    d,
    need,
    data,
    fetchedAt: oldest(live.map((a) => a.freshness.last_success_at)) ?? finishedRun ?? lastRefreshedAt(c) ?? undefined,
    bankDate: oldest(live.map(accountBankDate)),
    lagDays: Math.max(0, ...lags.map((l) => l ?? 0)),
    appOff,
    onlyAppOff,
    planned,
    renewDue: c.consent_expires_soon && (need === 'waiting' || need === 'refresh' || need === 'refused'),
  }
}

const ORDER: Need[] = ['reconnect', 'application', 'renew', 'refresh-after-renewal', 'first-fetch', 'refresh', 'unfinished', 'refused', 'waiting', 'running', 'old-bank-date', 'bank-date-unknown', 'no-accounts', 'none', 'off']
/**
 * Banks that need the person first, then by name: what to do is always at the top. Among the banks that are off, one
 * whose application is off comes before a disconnected one: it still counts and can be repaired.
 */
const place = (b: Bank) => ORDER.indexOf(b.renewDue ? 'renew' : b.need) + (b.need === 'off' && !b.onlyAppOff ? 0.5 : 0)
export const byNeed = (a: Bank, b: Bank) => place(a) - place(b) || a.c.institution.name.localeCompare(b.c.institution.name)

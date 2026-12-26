// The two clocks of bank data (spec v2 3.3, C-UI-AUDIT-ANSWERS 1): our fetch (when Ledger last asked the bank) and the
// bank's own date for the figure. They are worded separately, and "Fresh" is shown only when the fetch is fresh and the
// bank date is at most three days older than the fetch.
//
// The lag compares calendar dates in the reporting time zone (GET /me reporting.timezone; UTC when it is not known): the
// fetch instant's date in that zone minus the bank date. Dates are whole days, so this is calendar arithmetic, never money.
//
// Both inputs come from the server and are checked here: an instant that does not parse, or a bank date that is not a
// real YYYY-MM-DD calendar date, never throws and never counts as fresh (fail closed).

/**
 * The words while the bank state is not known (features/banking/application-off): never a guessed reason. The accounts_
 * ones are for a transaction whose account is not there yet, so its bank cannot be named either.
 */
export const UNKNOWN_REASON = {
  loading: { label: 'Bank state loading', note: 'Nothing new is fetched. The reason is still loading.' },
  unreadable: { label: 'Bank state not read', note: 'Nothing new is fetched. The bank connections could not be read, so the reason is not known.' },
  accounts_loading: { label: 'Bank state loading', note: 'Nothing new is fetched. The reason is still loading.' },
  accounts_unreadable: { label: 'Bank state not read', note: 'Nothing new is fetched. The accounts could not be read, so the reason is not known.' },
} as const

export type FetchState = 'fresh' | 'stale' | 'failed' | 'reconnect' | 'disconnected' | 'application_off' | 'bank_loading' | 'bank_unreadable' | 'never'

import { calendarDateIn } from '@/lib/zone'

const DAY = 86_400_000

/** The fetch instant in ms, or undefined when it is missing or does not parse. */
export function parseFetchedAt(fetchedAt: string | undefined): number | undefined {
  if (!fetchedAt) return undefined
  const ms = Date.parse(fetchedAt)
  return Number.isNaN(ms) ? undefined : ms
}

/** The bank date as UTC midnight in ms, or undefined unless it is a real calendar date written YYYY-MM-DD. */
export function parseBankDate(bankDate: string | undefined): number | undefined {
  if (!bankDate || !/^\d{4}-\d{2}-\d{2}$/.test(bankDate)) return undefined
  const ms = Date.parse(bankDate + 'T00:00:00Z')
  // Date.parse rolls some impossible dates over (2026-02-30); the round trip catches them.
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== bankDate) return undefined
  return ms
}

/**
 * How many whole days the bank date is behind the fetch, by calendar date in the reporting time zone (UTC when none is
 * given). Negative values count as 0. Undefined when either value is missing or not valid: the lag is unknown, not zero.
 */
export function bankDateLagDays(fetchedAt: string | undefined, bankDate: string | undefined, timeZone?: string): number | undefined {
  const fetched = parseFetchedAt(fetchedAt)
  const bank = parseBankDate(bankDate)
  if (fetched === undefined || bank === undefined) return undefined
  const fetchDay = parseBankDate(calendarDateIn(fetched, timeZone))!
  return Math.max(0, Math.round((fetchDay - bank) / DAY))
}

/** The bank-date lag after which the date is called out ("N days old") and "Fresh" is withheld (decision UI-3). */
export const BANK_DATE_LAG_DAYS = 3

/**
 * Why a fetch in the fresh state is or is not shown as Fresh:
 *  fresh         the fetch time is valid and the bank date (when there is one) is within the allowed lag;
 *  old-bank-date the bank date is more than BANK_DATE_LAG_DAYS behind the fetch;
 *  no-fetch-time the fetch time is missing or not valid;
 *  bad-bank-date a bank date was given but is not a valid date.
 * Any state other than 'fresh' is not fresh, whatever the dates say.
 */
export type FreshReading = 'fresh' | 'old-bank-date' | 'no-fetch-time' | 'bad-bank-date'

export function readFreshness(fetchedAt: string | undefined, bankDate: string | undefined, timeZone?: string): FreshReading {
  if (parseFetchedAt(fetchedAt) === undefined) return 'no-fetch-time'
  if (bankDate === undefined) return 'fresh'
  const lag = bankDateLagDays(fetchedAt, bankDate, timeZone)
  if (lag === undefined) return 'bad-bank-date'
  return lag <= BANK_DATE_LAG_DAYS ? 'fresh' : 'old-bank-date'
}

/**
 * The state words are chosen by. bank_loading and bank_unreadable replace only "Fresh": a fetch that would not read as
 * fresh anyway (an old bank date, say) is a known fact and keeps its own words.
 */
export function shownState(state: FetchState, fetchedAt: string | undefined, bankDate: string | undefined, timeZone?: string): FetchState {
  const unknown = state === 'bank_loading' || state === 'bank_unreadable'
  return unknown && readFreshness(fetchedAt, bankDate, timeZone) !== 'fresh' ? 'fresh' : state
}

/** True only when the fetch is fresh, its time is valid and the bank date (if any) is valid and within the allowed lag. */
export function isFresh(state: FetchState, fetchedAt: string | undefined, bankDate: string | undefined, timeZone?: string): boolean {
  return state === 'fresh' && readFreshness(fetchedAt, bankDate, timeZone) === 'fresh'
}

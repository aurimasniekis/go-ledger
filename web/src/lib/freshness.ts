// The two clocks of bank data (spec v2 3.3, C-UI-AUDIT-ANSWERS 1): our fetch (when Ledger last asked the bank) and the
// bank's own date for the figure. They are worded separately, and "Fresh" is shown only when the fetch is fresh and the
// bank date is at most three days older than the fetch.
//
// The lag compares calendar dates in UTC until the reporting time zone is decided (an open decision): the fetch
// instant's UTC date minus the bank date. Dates are whole days, so this is calendar arithmetic, never money.

export type FetchState = 'fresh' | 'stale' | 'failed' | 'reconnect' | 'disconnected' | 'never'

/** How many whole days the bank date is behind the fetch, by UTC calendar date. Negative values count as 0. */
export function bankDateLagDays(fetchedAt: string, bankDate: string): number {
  const fetchDay = Date.parse(new Date(fetchedAt).toISOString().slice(0, 10) + 'T00:00:00Z')
  const bankDay = Date.parse(bankDate + 'T00:00:00Z')
  if (Number.isNaN(fetchDay) || Number.isNaN(bankDay)) return 0
  return Math.max(0, Math.round((fetchDay - bankDay) / 86_400_000))
}

/** The bank-date lag after which the date is called out ("N days old") and "Fresh" is withheld (decision UI-3). */
export const BANK_DATE_LAG_DAYS = 3

/** True only when the fetch is fresh and the bank date is within the allowed lag. */
export function isFresh(state: FetchState, fetchedAt: string | undefined, bankDate: string | undefined): boolean {
  if (state !== 'fresh' || !fetchedAt) return false
  return bankDate === undefined || bankDateLagDays(fetchedAt, bankDate) <= BANK_DATE_LAG_DAYS
}

// The Transactions screen's model (spec v2 6.3, ADR-0098): which filter pill is on, the words a row shows, and the day
// groups of the phone feed. Nothing here touches an amount: every figure is the server's (ADR-0005).
import { MONTH_NAMES } from '@/lib/format'
import { initials } from './accounts-model'
import type { BankTransaction, TransactionCounts, TxSearch } from './types'

/**
 * What the transaction list API offers beyond filters by account, date, status, reporting, direction and match state.
 * The S5-API slice (decision C-UI-S5-API-1) adds the counts, the transfer and category filters, the text search and the
 * amount order; until it is merged these stay off and the screen shows none of those controls, rather than counting
 * pages in the browser or sending filters the server does not apply. Per-row fields (transfer_mark, category,
 * commitment_name) need no switch: the screen shows them whenever the server sends them.
 */
export const TX_LIST_FEATURES = {
  counts: false,
  transferFilters: false,
  search: false,
  categoryFilter: false,
  amountSort: false,
} as const
export type TxListFeatures = { [K in keyof typeof TX_LIST_FEATURES]: boolean }

export type PillKey = 'all' | 'pending' | 'review' | 'unmatched' | 'own' | 'possible'

export interface Pill {
  key: PillKey
  label: string
  /** The search this pill shows: the other filters (account, dates, direction, text) stay. */
  apply: (s: TxSearch) => TxSearch
  /** The server's count for it, when the counts endpoint is there. */
  count: (c: TransactionCounts) => number | null
  /** Needs commitments:read (the match state is hidden without it). */
  match?: boolean
  /** Needs the transfer filters of S5-API. */
  transfer?: boolean
}

/** The search without the pill's own filters (status, match state, transfer). */
export function withoutPill(s: TxSearch): TxSearch {
  const rest = { ...s }
  delete rest.status
  delete rest.match
  delete rest.transfer
  return rest
}
const base = withoutPill

export const PILLS: readonly Pill[] = [
  { key: 'all', label: 'All', apply: base, count: (c) => c.total },
  { key: 'pending', label: 'Pending', apply: (s) => ({ ...base(s), status: 'pending' }), count: (c) => c.pending },
  { key: 'review', label: 'To review', apply: (s) => ({ ...base(s), match: 'suggested' }), count: (c) => c.suggested, match: true },
  { key: 'unmatched', label: 'Not matched', apply: (s) => ({ ...base(s), match: 'unmatched' }), count: (c) => c.unmatched, match: true },
  { key: 'own', label: 'Own transfers', apply: (s) => ({ ...base(s), transfer: 'own_transfer' }), count: (c) => c.own_transfer, transfer: true },
  { key: 'possible', label: 'Possible transfers', apply: (s) => ({ ...base(s), transfer: 'possible' }), count: (c) => c.possible_own_transfer, transfer: true },
]

/** The pill the address shows, or none when it holds a filter no pill stands for (status=booked from an older link, say). */
export function activePill(s: TxSearch): PillKey | null {
  const set = [s.status, s.match, s.transfer].filter(Boolean).length
  if (set === 0) return 'all'
  if (set > 1) return null
  if (s.status === 'pending') return 'pending'
  if (s.match === 'suggested') return 'review'
  if (s.match === 'unmatched') return 'unmatched'
  if (s.transfer === 'own_transfer') return 'own'
  if (s.transfer === 'possible') return 'possible'
  return null
}

/** The pills this person and this server can use. */
export function visiblePills(canMatch: boolean, features: TxListFeatures): Pill[] {
  return PILLS.filter((p) => (!p.match || canMatch) && (!p.transfer || features.transferFilters))
}

/** Filters in force beyond the pill and the sort (for "Clear" and the phone's Filters button). */
export function refinements(s: TxSearch): number {
  return [s.account, s.from, s.to, s.reported, s.direction, s.category, s.q].filter(Boolean).length
}

/** Who the row is about: the counterparty, else the bank text, else honest words when the text is hidden or missing. */
export function payee(t: Pick<BankTransaction, 'counterparty' | 'description' | 'bank_text_redacted' | 'date'>): string {
  if (t.bank_text_redacted) return 'Bank text hidden'
  return t.counterparty || t.description || 'No bank text'
}

/** The avatar's letters: from the payee, or "?" when there is no text to take them from. */
export function payeeInitials(t: Pick<BankTransaction, 'counterparty' | 'description' | 'bank_text_redacted' | 'date'>): string {
  if (t.bank_text_redacted || (!t.counterparty && !t.description)) return '?'
  return initials(payee(t))
}

/** "17 NOV 2026" from an ISO calendar date: the phone feed's day heading, never through a locale formatter. */
export function dayHeading(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!m) return iso
  const month = MONTH_NAMES[Number(m[2]) - 1]
  return month ? `${Number(m[3])} ${month.slice(0, 3).toUpperCase()} ${m[1]}` : iso
}

/** Consecutive transactions of one date, in the server's order (the feed never re-sorts). */
export function byDay<T extends { date: string }>(items: readonly T[]): { date: string; items: T[] }[] {
  const out: { date: string; items: T[] }[] = []
  for (const t of items) {
    const last = out.at(-1)
    if (last && last.date === t.date) last.items.push(t)
    else out.push({ date: t.date, items: [t] })
  }
  return out
}

/** The words of the list's order, for the caption and the "14 loaded · newest first" line. */
export function orderWords(s: TxSearch): string {
  switch (s.order) {
    case 'oldest':
      return 'oldest first'
    case 'amount_asc':
      return 'smallest amount first, per currency'
    case 'amount_desc':
      return 'largest amount first, per currency'
    default:
      return 'newest first'
  }
}

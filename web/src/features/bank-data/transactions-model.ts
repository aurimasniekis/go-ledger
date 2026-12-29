// The Transactions screen's model (spec v2 6.3, ADR-0098): which filter pill is on, the words a row shows, and the day
// groups of the phone feed. Nothing here touches an amount: every figure is the server's (ADR-0005).
import { hideFigures } from '@/lib/format'
import { isULID } from '@/lib/ulid'
import { initials } from './accounts-model'
import { NO_CATEGORY } from './address-ids'
import { merchantFilter } from './merchant-filter'
import type { BankTransaction, Presentation, TransactionCounts, TxKind, TxSearch } from './types'

export type PillKey = 'all' | 'pending' | 'review' | 'unmatched' | 'own' | 'possible'

export interface Pill {
  key: PillKey
  label: string
  /** The search this pill shows: the other filters (account, dates, direction, text) stay. */
  apply: (s: TxSearch) => TxSearch
  /** The server's count for it (GET /transactions/counts). */
  count: (c: TransactionCounts) => number | null
  /** Needs commitments:read (the match state is hidden without it). */
  match?: boolean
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
  { key: 'own', label: 'Own transfers', apply: (s) => ({ ...base(s), transfer: 'left_out' }), count: (c) => c.own_transfer_left_out },
  { key: 'possible', label: 'Possible transfers', apply: (s) => ({ ...base(s), transfer: 'possible' }), count: (c) => c.possible_own_transfer },
]

/** The pill the address shows, or none when it holds a filter no pill stands for (status=booked from an older link, say). */
export function activePill(s: TxSearch): PillKey | null {
  const set = [s.status, s.match, s.transfer].filter(Boolean).length
  if (set === 0) return 'all'
  if (set > 1) return null
  if (s.status === 'pending') return 'pending'
  if (s.match === 'suggested') return 'review'
  if (s.match === 'unmatched') return 'unmatched'
  if (s.transfer === 'left_out') return 'own'
  if (s.transfer === 'possible') return 'possible'
  return null
}

/** The pills this person can use. */
export function visiblePills(canMatch: boolean): Pill[] {
  return PILLS.filter((p) => !p.match || canMatch)
}

/** Filters in force beyond the pill and the sort (for "Clear" and the phone's Filters button). */
export function refinements(s: TxSearch, can: { search: boolean; category: boolean; merchant?: boolean }): number {
  // Only what is applied counts: the account, category and merchant ids the server would refuse are never sent, and the text
  // search and the category filter are never sent without their grant.
  return [isULID(s.account) ? s.account : undefined, s.from, s.to, s.reported, s.direction, can.category && (isULID(s.category) || s.category === NO_CATEGORY) && s.category, can.category && isULID(s.label) && s.label, can.category && s.origin, s.type, can.search && s.q, merchantFilter(s, can)].filter(Boolean).length
}

type Named = Pick<BankTransaction, 'counterparty' | 'description' | 'bank_text_redacted' | 'date'> & { presentation?: Pick<Presentation, 'title'> }

/** What the row is about: its title, else the counterparty or the bank text, else honest words when the text is hidden or missing. */
export function payee(t: Named): string {
  const title = t.presentation?.title
  if (title) return title.origin === 'fallback' ? hideFigures(title.value) : title.value
  if (t.bank_text_redacted) return 'Bank text hidden'
  return hideFigures(t.counterparty || t.description || '') || 'No bank text'
}

/** The tile's letters: from the title, or "?" when there is no text to take them from. */
export function payeeInitials(t: Named): string {
  if (!t.presentation?.title && (t.bank_text_redacted || (!t.counterparty && !t.description))) return '?'
  return initials(payee(t))
}

export const KIND_WORDS: Record<TxKind, string> = {
  purchase: 'Purchase',
  refund: 'Refund',
  fee: 'Fee',
  cash: 'Cash',
  own_transfer: 'Own transfer',
  transfer: 'Transfer',
  income: 'Income',
  interest: 'Interest',
}

export type SortedBy = 'user' | 'rule' | 'model' | 'asked' | 'waiting' | null
/** Who sorted a transaction into its category, or where the assistant stands with it. */
export function sortedBy(p: Presentation): SortedBy {
  if (p.category) return p.category.origin
  if (p.question || p.reading === 'asked') return 'asked'
  return p.reading === 'waiting' ? 'waiting' : null
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
/** "Today", "Yesterday" or the weekday of an ISO date, against today's date in the reporting timezone. */
export function dayName(iso: string, today?: string): string {
  const at = Date.parse(iso + 'T00:00:00Z')
  if (Number.isNaN(at)) return ''
  const days = today ? (Date.parse(today + 'T00:00:00Z') - at) / 86_400_000 : NaN
  return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : WEEKDAYS[new Date(at).getUTCDay()]!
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

/**
 * The words of the list's order, for the caption and the "14 of 48 · newest first" line. The amount order is the signed
 * amount within each currency (ADR-0099, C-UI-S5-SORT-1): high to low puts money in first and the largest payment last,
 * so it is never called "largest first".
 */
export function orderWords(s: TxSearch): string {
  switch (s.order) {
    case 'oldest':
      return 'oldest first'
    case 'amount_asc':
      return 'amount low to high (money out first), per currency'
    case 'amount_desc':
      return 'amount high to low (money in first), per currency'
    default:
      return 'newest first'
  }
}

// The monthly view's rows, groups and filter counts (spec v2 6.4, S3). Counting and grouping rows only: every money
// figure on the screen is a server field, passed through as the decimal string it arrived as (ADR-0005).

import { MONTH_NAMES } from '@/lib/format'
import type { MonthIncome, MonthStretch } from '@/features/estimate/types'
import type { MonthItem, MonthTotals, PaymentStatus } from './types'

/** A row of the list: one of the month's own occurrences, or one of an earlier month planned into it (carried in). */
export interface MonthRow {
  item: MonthItem
  carried: boolean
}

export type Group = 'overdue' | 'upcoming' | 'paid' | 'not_recorded' | 'cancelled'
export type Filter = 'all' | 'overdue' | 'upcoming' | 'paid' | 'not_recorded'

export const GROUPS: { group: Group; label: string }[] = [
  { group: 'overdue', label: 'Overdue' },
  { group: 'upcoming', label: 'Upcoming' },
  { group: 'paid', label: 'Paid' },
  { group: 'not_recorded', label: 'Not recorded' },
  { group: 'cancelled', label: 'Cancelled' },
]

export const FILTERS: { filter: Filter; label: string }[] = [
  { filter: 'all', label: 'All' },
  { filter: 'overdue', label: 'Overdue' },
  { filter: 'upcoming', label: 'Upcoming' },
  { filter: 'paid', label: 'Paid' },
  { filter: 'not_recorded', label: 'Not recorded' },
]

const GROUP_OF: Record<PaymentStatus, Group> = {
  overdue: 'overdue',
  due: 'upcoming',
  upcoming: 'upcoming',
  partially_paid: 'upcoming',
  paid: 'paid',
  not_recorded: 'not_recorded',
  cancelled: 'cancelled',
}

/**
 * Where a row is listed. A partly paid occurrence whose remainder is overdue is one of the server's overdue_count, so
 * it is listed under Overdue (its pill says Partly paid, overdue); otherwise the status decides.
 */
export function groupOf(i: MonthItem): Group {
  if (i.payment.status === 'partially_paid' && i.payment.timing === 'overdue') return 'overdue'
  return GROUP_OF[i.payment.status] ?? 'upcoming'
}

/** The month's own rows, then the carried-in ones, each narrowed by the bucket filter when there is one. */
export function monthRows(items: MonthItem[], carried: MonthItem[] | undefined, visible?: (i: MonthItem) => boolean): MonthRow[] {
  const keep = (i: MonthItem) => (visible ? visible(i) : true)
  return [...items.filter(keep).map((item) => ({ item, carried: false })), ...(carried ?? []).filter(keep).map((item) => ({ item, carried: true }))]
}

/** The count on each filter pill: exactly the number of rows the list shows with that filter on. */
export function filterCounts(rows: MonthRow[]): Record<Filter, number> {
  const n = { all: rows.length, overdue: 0, upcoming: 0, paid: 0, not_recorded: 0 }
  for (const r of rows) {
    const g = groupOf(r.item)
    if (g !== 'cancelled') n[g]++
  }
  return n
}

const byDue = (a: MonthRow, b: MonthRow) =>
  a.item.due_date.localeCompare(b.item.due_date) || (a.item.commitment_name || '').localeCompare(b.item.commitment_name || '') || a.item.id.localeCompare(b.item.id)

/** The groups the list shows for a filter, in the fixed order, each sorted by due date; empty groups are left out. */
export function groupedRows(rows: MonthRow[], filter: Filter): { group: Group; label: string; rows: MonthRow[] }[] {
  return GROUPS.filter((g) => filter === 'all' || g.group === filter)
    .map((g) => ({ ...g, rows: rows.filter((r) => groupOf(r.item) === g.group).sort(byDue) }))
    .filter((g) => g.rows.length > 0)
}

/** The rows of one stretch from salary to salary; without a stretch, those that belong to none of them. */
export interface SalaryGroup {
  key: string
  currency: string | null
  stretch: MonthStretch | null
  /** The stretch after it, which names the days before the first salary. */
  next: MonthStretch | null
  rows: MonthRow[]
}

/**
 * The rows by the salary they come after, in the server's stretches. The days before today and the days after it are two
 * stretches at the server (a past one has no standing); without a salary between them they are shown as one, with the
 * standing of the later one.
 */
export function salaryGroups(income: MonthIncome, rows: MonthRow[], filter: Filter, lead?: string): SalaryGroup[] {
  const shown = rows.filter((r) => filter === 'all' || groupOf(r.item) === filter)
  const placed = new Set<string>()
  const out: SalaryGroup[] = []
  for (const c of [...income.currencies].sort((a, b) => Number(b.currency === lead) - Number(a.currency === lead))) {
    const joined: MonthStretch[] = []
    for (const s of c.stretches) {
      const before = joined.at(-1)
      if (before?.past && s.starts_with.length === 0) {
        joined[joined.length - 1] = { ...s, from: before.from, starts_with: before.starts_with, occurrence_ids: [...before.occurrence_ids, ...s.occurrence_ids] }
      } else joined.push(s)
    }
    joined.forEach((s, n) => {
      const ids = new Set(s.occurrence_ids)
      const own = shown.filter((r) => ids.has(r.item.id) && r.item.amount.currency === c.currency)
      own.forEach((r) => placed.add(r.item.id))
      if (own.length > 0 || filter === 'all') out.push({ key: c.currency + s.from, currency: c.currency, stretch: s, next: joined[n + 1] ?? null, rows: own.sort(byDue) })
    })
  }
  const rest = shown.filter((r) => !placed.has(r.item.id)).sort(byDue)
  if (rest.length > 0) out.push({ key: 'rest', currency: null, stretch: null, next: null, rows: rest })
  return out
}

/** The currency the tiles show: the reporting currency when the month has it, otherwise the first the server lists. */
export function tileCurrency(reporting: string | null | undefined, totals: MonthTotals[]): string | undefined {
  if (reporting && totals.some((t) => t.currency === reporting)) return reporting
  return totals[0]?.currency
}

const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** The date block of a row: "12" over "Nov". */
export function dateBlock(iso: string): { day: string; month: string } {
  return { day: String(Number(iso.slice(8, 10))), month: SHORT[Number(iso.slice(5, 7)) - 1] ?? iso.slice(5, 7) }
}

/** "October" for "2026-10". */
export function monthNameOf(m: string): string {
  return MONTH_NAMES[Number(m.slice(5, 7)) - 1] ?? m
}

/**
 * The sub-line of the Paid tile, "2 of 6": the month's own rows in this currency the server marks paid, of the
 * server's occurrence_count for the currency. A count of rows, never money.
 */
export function paidOf(items: MonthItem[], t: MonthTotals): string {
  const paid = items.filter((i) => i.amount.currency === t.currency && i.payment.status === 'paid').length
  return `${paid} of ${t.occurrence_count}`
}

/** The sub-line of the Carried in tile: "1 from October, overdue", "2 from September and October". */
export function carriedText(carried: MonthItem[] | undefined, currency: string): string {
  const rows = (carried ?? []).filter((i) => i.amount.currency === currency)
  if (rows.length === 0) return 'Nothing carried in'
  const months = [...new Set(rows.map((i) => i.month))].sort().map(monthNameOf)
  const from = months.length > 1 ? months.slice(0, -1).join(', ') + ' and ' + months[months.length - 1] : months[0]
  const overdue = rows.every((i) => groupOf(i) === 'overdue')
  return `${rows.length} from ${from}${overdue ? ', overdue' : ''}`
}

/**
 * The commitments whose occurrences this month are settled by a bank match: paid, with bank evidence, and not by a
 * status you set. A partly paid row, or one whose bank payment is in another currency (not counted), is not paid by it.
 * Counted by commitment, so a commitment with two such occurrences in the month counts once ("1 commitment").
 */
export function bankPaidCount(items: MonthItem[]): number {
  return new Set(items.filter((i) => i.payment.status === 'paid' && i.payment.bank_evidence_count > 0 && !i.payment.override?.applied).map((i) => i.commitment_id)).size
}

/** A paid override over payments that do not cover the amount: the row still says what the payments show ("10.00 of 25.00"). */
export const overriddenShort = (i: MonthItem) => {
  const p = i.payment
  return !!p.override?.applied && p.override.status === 'paid' && p.derived_status === 'partially_paid'
}

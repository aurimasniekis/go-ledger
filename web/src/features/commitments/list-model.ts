// The Commitments list's model (spec v2 6.7, ADR-0102): which commitments a pill shows, and the occurrence facts a row
// borrows from the server. Every date here comes from the server: the definitions' own start and end dates, the reporting
// "today" of GET /me, and the occurrences it generated. Nothing computes a due date on the client.

import type { MonthItem } from '@/features/month/types'
import type { Commitment } from './types'

export type Show = 'active' | 'ended' | 'all'

export const SHOWS: readonly { key: Show; label: string }[] = [
  { key: 'active', label: 'Active' },
  { key: 'ended', label: 'Ended' },
  { key: 'all', label: 'All' },
]

export const isShow = (v: unknown): v is Show => v === 'active' || v === 'ended' || v === 'all'

type Dated = Pick<Commitment, 'start_date' | 'end_date'>

/**
 * Ended: the last day it applies (inclusive) is before the reporting today. A commitment that has not started yet is
 * active. Without a today (GET /me not loaded) nothing is called ended, so nothing is hidden on a guess.
 */
export function isEnded(c: Partial<Dated>, today: string | undefined): boolean {
  return !!today && !!c.end_date && c.end_date < today
}

/** Not started yet: its first day is after the reporting today. */
export function notStarted(c: Partial<Dated>, today: string | undefined): boolean {
  return !!today && !!c.start_date && c.start_date > today
}

type Listed = Partial<Dated> & { id?: string }

/**
 * Ended but still owing this month (C-UI-S8-3): this month's occurrence is overdue, due, upcoming or partly paid. Such a
 * commitment is listed in Active as well as under Ended, because an outstanding obligation belongs in the default view.
 * Without this month's statuses (`month` undefined: pending or failed) nothing is known to be owed.
 */
export function endedOwing(c: Listed, today: string | undefined, month: Map<string, MonthItem> | undefined): boolean {
  return isEnded(c, today) && !!c.id && isUnpaid(month?.get(c.id))
}

/**
 * The pill counts, from exactly the commitments GET /commitments returned. Ended + the live ones = all; Active also counts
 * the ended ones that still owe this month (`endedOwing`, counted under Ended too), so the labels say so when it is not 0.
 */
export function showCounts(items: readonly Listed[], today: string | undefined, month?: Map<string, MonthItem>): Record<Show, number> & { endedOwing: number } {
  const ended = items.filter((c) => isEnded(c, today)).length
  const owing = items.filter((c) => endedOwing(c, today, month)).length
  return { active: items.length - ended + owing, ended, all: items.length, endedOwing: owing }
}

export function shown<T extends Listed>(items: readonly T[], show: Show, today: string | undefined, month?: Map<string, MonthItem>): T[] {
  if (show === 'all') return [...items]
  if (show === 'ended') return items.filter((c) => isEnded(c, today))
  return items.filter((c) => !isEnded(c, today) || endedOwing(c, today, month))
}

const NOT_YET_DUE = new Set(['upcoming', 'due', 'partially_paid'])
// Still owed: an occurrence with one of these statuses needs paying, so its pill is never hidden behind "Ended" (C-UI-S8-2).
const UNPAID = new Set(['overdue', 'due', 'upcoming', 'partially_paid'])

/** Whether this month's occurrence is still owed (overdue, due, upcoming or partly paid). */
export const isUnpaid = (m: MonthItem | undefined): m is MonthItem => !!m && UNPAID.has(m.payment.status)

/**
 * Owed and past its due date: overdue, or partly paid with its unpaid remainder overdue (the server's `timing`). These rows
 * lead the default order, and their date column shows this due date, never the next future one (C-UI-S8-3).
 */
export const isPastDue = (m: MonthItem | undefined): m is MonthItem =>
  isUnpaid(m) && (m.payment.status === 'overdue' || m.payment.timing === 'overdue')

/**
 * The date a row's "Next due" column shows (C-UI-S8-3): this month's occurrence when it is past due; for an ended
 * commitment, this month's occurrence while it is still owed (and nothing otherwise); else the next due in the window.
 */
export function dueShown(c: Listed, today: string | undefined, next: Map<string, MonthItem> | undefined, month: Map<string, MonthItem> | undefined): { item: MonthItem; pastDue: boolean } | undefined {
  const m = c.id ? month?.get(c.id) : undefined
  if (isPastDue(m)) return { item: m, pastDue: true }
  if (isEnded(c, today)) return isUnpaid(m) ? { item: m, pastDue: false } : undefined
  const n = c.id ? next?.get(c.id) : undefined
  return n ? { item: n, pastDue: false } : undefined
}

/**
 * Next due per commitment (C-UI-S8-1: until GET /commitments carries a server-computed next_due, which then replaces this): its earliest occurrence in the server's range read that is not yet due or due today (the same
 * statuses Home's "Next due" uses). Occurrences come ordered by due date, but the order is not relied on.
 */
export function nextDueBy(range: readonly MonthItem[] | undefined): Map<string, MonthItem> {
  const out = new Map<string, MonthItem>()
  for (const i of range ?? []) {
    if (!NOT_YET_DUE.has(i.payment.status)) continue
    const had = out.get(i.commitment_id)
    if (!had || i.due_date < had.due_date) out.set(i.commitment_id, i)
  }
  return out
}

/**
 * This month's occurrence per commitment, from the month summary. A schedule gives at most one occurrence a month; if
 * a server ever returns more, the one that needs attention first wins (overdue, then the earliest due date).
 */
export function thisMonthBy(items: readonly MonthItem[] | undefined): Map<string, MonthItem> {
  const out = new Map<string, MonthItem>()
  for (const i of items ?? []) {
    const had = out.get(i.commitment_id)
    const rank = (x: MonthItem) => (x.payment.status === 'overdue' ? 0 : 1)
    if (!had || rank(i) < rank(had) || (rank(i) === rank(had) && i.due_date < had.due_date)) out.set(i.commitment_id, i)
  }
  return out
}

export type SortKey = 'next' | 'name'
export interface Sort {
  key: SortKey
  dir: 'asc' | 'desc'
}
/** The default order: by next due, the soonest first (Monarch, Copilot and YNAB order recurring items by date). */
export const DEFAULT_SORT: Sort = { key: 'next', dir: 'asc' }

type Sortable = Pick<Commitment, 'id' | 'name'> & Partial<Dated>

/**
 * The list's order. By next due (C-UI-S8-3): owing rows first. Rows past due this month (`isPastDue`) lead, the oldest
 * due date first whichever way the dates run; then the rows with a date (`dueShown`: the next due in the window, or an
 * ended commitment's occurrence still owed), earliest first or latest first when descending; then the ones with nothing
 * due in it ("Not before"); then the ended ones that owe nothing. Those groups keep their place whichever way the dates
 * run. By name: alphabetical, either way. Ties keep the order GET /commitments returned. Without the next due dates or
 * this month's statuses (pending or failed), "by next due" uses what it has and keeps the recorded order otherwise.
 */
export function sortCommitments<T extends Sortable>(
  rows: readonly T[],
  sort: Sort,
  next: Map<string, MonthItem> | undefined,
  today: string | undefined,
  month?: Map<string, MonthItem>,
): T[] {
  const sign = sort.dir === 'asc' ? 1 : -1
  const keyed = rows.map((r, i) => {
    const d = dueShown(r, today, next, month)
    const group = d?.pastDue ? 0 : d ? 1 : isEnded(r, today) ? 3 : 2
    return { r, i, group, date: d?.item.due_date }
  })
  keyed.sort((a, b) => {
    if (sort.key === 'name') return sign * a.r.name.localeCompare(b.r.name, 'en', { sensitivity: 'base' }) || a.i - b.i
    if (a.group !== b.group) return a.group - b.group
    if (a.date && b.date && a.date !== b.date) return (a.group === 0 ? 1 : sign) * (a.date < b.date ? -1 : 1)
    return a.i - b.i
  })
  return keyed.map((x) => x.r)
}

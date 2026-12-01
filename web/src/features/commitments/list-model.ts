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

/** The pill counts: a split of exactly the commitments GET /commitments returned, so active + ended = all. */
export function showCounts(items: readonly Partial<Dated>[], today: string | undefined): Record<Show, number> {
  const ended = items.filter((c) => isEnded(c, today)).length
  return { active: items.length - ended, ended, all: items.length }
}

export function shown<T extends Partial<Dated>>(items: readonly T[], show: Show, today: string | undefined): T[] {
  if (show === 'all') return [...items]
  return items.filter((c) => isEnded(c, today) === (show === 'ended'))
}

const NOT_YET_DUE = new Set(['upcoming', 'due', 'partially_paid'])
// Still owed: an occurrence with one of these statuses needs paying, so its pill is never hidden behind "Ended" (C-UI-S8-2).
const UNPAID = new Set(['overdue', 'due', 'upcoming', 'partially_paid'])

/** Whether this month's occurrence is still owed (overdue, due, upcoming or partly paid). */
export const isUnpaid = (m: MonthItem | undefined): m is MonthItem => !!m && UNPAID.has(m.payment.status)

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
 * The list's order. By next due: commitments with a next due date in the window (earliest first, or latest first when
 * descending), then the ones with nothing due in it ("Not before"), then the ended ones; those two groups keep their
 * place whichever way the dates run. By name: alphabetical, either way. Ties keep the order GET /commitments returned.
 * Without the next due dates (pending or failed), "by next due" keeps the recorded order apart from putting ended ones last.
 */
export function sortCommitments<T extends Sortable>(rows: readonly T[], sort: Sort, next: Map<string, MonthItem> | undefined, today: string | undefined): T[] {
  const sign = sort.dir === 'asc' ? 1 : -1
  const indexed = rows.map((r, i) => ({ r, i }))
  const group = (r: T) => (isEnded(r, today) ? 2 : next?.get(r.id) ? 0 : 1)
  indexed.sort((a, b) => {
    if (sort.key === 'name') return sign * a.r.name.localeCompare(b.r.name, 'en', { sensitivity: 'base' }) || a.i - b.i
    const g = group(a.r) - group(b.r)
    if (g !== 0) return g
    const da = next?.get(a.r.id)?.due_date
    const db = next?.get(b.r.id)?.due_date
    if (da && db && da !== db) return sign * (da < db ? -1 : 1)
    return a.i - b.i
  })
  return indexed.map((x) => x.r)
}

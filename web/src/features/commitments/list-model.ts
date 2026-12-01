// The Commitments list's model (spec v2 6.7, ADR-0100): which commitments a pill shows, and the occurrence facts a row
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

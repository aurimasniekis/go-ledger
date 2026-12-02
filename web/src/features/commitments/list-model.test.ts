import { describe, expect, it } from 'vitest'
import { item, payment } from '@/features/month/fixtures'
import { dueShown, isEnded, isPastDue, isUnpaid, nextDueBy, notStarted, showCounts, shown, sortCommitments, thisMonthBy } from './list-model'

const today = '2026-11-30'

describe('commitments list model', () => {
  it('calls a commitment ended only after its inclusive last day, and never without a today', () => {
    expect(isEnded({ end_date: '2026-11-29' }, today)).toBe(true)
    expect(isEnded({ end_date: '2026-11-30' }, today)).toBe(false)
    expect(isEnded({ end_date: null }, today)).toBe(false)
    expect(isEnded({ end_date: '2020-01-01' }, undefined)).toBe(false)
    expect(notStarted({ start_date: '2026-12-01' }, today)).toBe(true)
    expect(notStarted({ start_date: '2026-11-30' }, today)).toBe(false)
  })

  it('splits exactly the list it is given, so active + ended = all', () => {
    const items = [{ end_date: null }, { end_date: '2026-01-31' }, { end_date: '2027-01-01', start_date: '2027-01-01' }, {}]
    expect(showCounts(items, today)).toEqual({ active: 3, ended: 1, all: 4, endedOwing: 0 })
    expect(shown(items, 'ended', today)).toEqual([items[1]])
    expect(shown(items, 'active', today)).toHaveLength(3)
    expect(shown(items, 'all', today)).toHaveLength(4)
  })

  it('lists an ended commitment that still owes this month in Active as well as under Ended, and counts it in both (C-UI-S8-3)', () => {
    const items = [{ id: 'live' }, { id: 'owes', end_date: '2026-11-20' }, { id: 'done', end_date: '2026-11-20' }, { id: 'none', end_date: '2026-10-31' }]
    const month = thisMonthBy([
      item('a', { commitment_id: 'owes', due_date: '2026-11-10', payment: payment({ status: 'overdue' }) }),
      item('b', { commitment_id: 'done', due_date: '2026-11-10', payment: payment({ status: 'paid' }) }),
    ])
    expect(showCounts(items, today, month)).toEqual({ active: 2, ended: 3, all: 4, endedOwing: 1 })
    expect(shown(items, 'active', today, month).map((c) => c.id)).toEqual(['live', 'owes'])
    expect(shown(items, 'ended', today, month).map((c) => c.id)).toEqual(['owes', 'done', 'none'])
    // Without this month's statuses nothing is known to be owed.
    expect(shown(items, 'active', today, undefined).map((c) => c.id)).toEqual(['live'])
  })

  it('shows the past-due occurrence as the date of an overdue row, never the next future one (C-UI-S8-3)', () => {
    const month = thisMonthBy([
      item('m1', { commitment_id: 'c1', due_date: '2026-11-01', payment: payment({ status: 'overdue' }) }),
      item('m2', { commitment_id: 'c2', due_date: '2026-11-05', payment: payment({ status: 'partially_paid', timing: 'overdue' }) }),
      item('m3', { commitment_id: 'c3', due_date: '2026-11-30', payment: payment({ status: 'partially_paid', timing: 'due' }) }),
    ])
    const next = nextDueBy([
      item('n1', { commitment_id: 'c1', due_date: '2026-12-01', payment: payment({ status: 'upcoming' }) }),
      item('n3', { commitment_id: 'c3', due_date: '2026-11-30', payment: payment({ status: 'partially_paid', timing: 'due' }) }),
    ])
    expect(dueShown({ id: 'c1' }, today, next, month)).toMatchObject({ pastDue: true, item: { id: 'm1', due_date: '2026-11-01' } })
    expect(dueShown({ id: 'c2' }, today, next, month)).toMatchObject({ pastDue: true, item: { id: 'm2' } })
    expect(dueShown({ id: 'c3' }, today, next, month)).toMatchObject({ pastDue: false, item: { id: 'n3' } })
    expect(isPastDue(month.get('c3'))).toBe(false)
    // An ended commitment shows its owed occurrence; with nothing owed, no date.
    expect(dueShown({ id: 'c3', end_date: '2026-11-29' }, today, next, month)).toMatchObject({ pastDue: false, item: { id: 'm3' } })
    expect(dueShown({ id: 'c9', end_date: '2026-11-29' }, today, next, month)).toBeUndefined()
  })

  it('takes the earliest not-yet-due occurrence per commitment as next due', () => {
    const range = [
      item('a', { commitment_id: 'c1', due_date: '2026-12-02', payment: payment({ status: 'paid' }) }),
      item('b', { commitment_id: 'c1', due_date: '2027-01-02', payment: payment({ status: 'upcoming' }) }),
      item('c', { commitment_id: 'c1', due_date: '2026-12-20', payment: payment({ status: 'partially_paid' }) }),
      item('d', { commitment_id: 'c2', due_date: '2026-11-30', payment: payment({ status: 'due' }) }),
      item('e', { commitment_id: 'c3', due_date: '2026-11-29', payment: payment({ status: 'overdue' }) }),
    ]
    const m = nextDueBy(range)
    expect(m.get('c1')?.id).toBe('c')
    expect(m.get('c2')?.id).toBe('d')
    expect(m.has('c3')).toBe(false)
  })

  it("prefers an overdue occurrence for this month's status", () => {
    const m = thisMonthBy([
      item('a', { commitment_id: 'c1', due_date: '2026-11-02', payment: payment({ status: 'paid' }) }),
      item('b', { commitment_id: 'c1', due_date: '2026-11-20', payment: payment({ status: 'overdue' }) }),
    ])
    expect(m.get('c1')?.id).toBe('b')
  })

  it('calls overdue, due, upcoming and partly paid occurrences unpaid, and nothing else', () => {
    for (const s of ['overdue', 'due', 'upcoming', 'partially_paid'] as const) expect(isUnpaid(item('a', { payment: payment({ status: s }) }))).toBe(true)
    for (const s of ['paid', 'cancelled', 'not_recorded'] as const) expect(isUnpaid(item('a', { payment: payment({ status: s }) }))).toBe(false)
    expect(isUnpaid(undefined)).toBe(false)
  })

  it('orders by next due: dated first, then nothing in the window, then ended; ties keep the recorded order', () => {
    const rows = [
      { id: 'n1', name: 'No date one' },
      { id: 'e', name: 'Ended', end_date: '2026-01-31' },
      { id: 'late', name: 'Late' },
      { id: 'n2', name: 'No date two' },
      { id: 'early', name: 'Early' },
    ]
    const next = nextDueBy([
      item('x', { commitment_id: 'late', due_date: '2026-12-20', payment: payment({ status: 'upcoming' }) }),
      item('y', { commitment_id: 'early', due_date: '2026-12-01', payment: payment({ status: 'upcoming' }) }),
    ])
    const ids = (s: Parameters<typeof sortCommitments>[1], n = next as Map<string, never> | undefined) => sortCommitments(rows, s, n, today).map((r) => r.id)
    expect(ids({ key: 'next', dir: 'asc' })).toEqual(['early', 'late', 'n1', 'n2', 'e'])
    // Latest first reverses the dates only; "nothing in the window" and ended stay after them.
    expect(ids({ key: 'next', dir: 'desc' })).toEqual(['late', 'early', 'n1', 'n2', 'e'])
    // Without the next due dates: recorded order, ended last.
    expect(sortCommitments(rows, { key: 'next', dir: 'asc' }, undefined, today).map((r) => r.id)).toEqual(['n1', 'late', 'n2', 'early', 'e'])
    expect(ids({ key: 'name', dir: 'asc' })).toEqual(['early', 'e', 'late', 'n1', 'n2'])
    expect(ids({ key: 'name', dir: 'desc' })).toEqual(['n2', 'n1', 'late', 'e', 'early'])
  })

  it('puts owing rows first: past due (oldest first, either way), then by next due; ended rows that owe take their date (C-UI-S8-3)', () => {
    const rows = [
      { id: 'up9', name: 'Upcoming 9th' },
      { id: 'none', name: 'Nothing in window' },
      { id: 'phone', name: 'Phone bill' },
      { id: 'gone', name: 'Gone', end_date: '2026-10-31' },
      { id: 'gym', name: 'Old gym', end_date: '2026-11-20' },
      { id: 'clean', name: 'Cleaning', end_date: '2026-11-29' },
      { id: 'up12', name: 'Upcoming 12th' },
    ]
    const month = thisMonthBy([
      item('p', { commitment_id: 'phone', due_date: '2026-11-03', payment: payment({ status: 'overdue' }) }),
      item('g', { commitment_id: 'gym', due_date: '2026-11-01', payment: payment({ status: 'overdue' }) }),
      item('c', { commitment_id: 'clean', due_date: '2026-11-30', payment: payment({ status: 'partially_paid', timing: 'due' }) }),
    ])
    const next = nextDueBy([
      item('n9', { commitment_id: 'up9', due_date: '2026-12-09', payment: payment({ status: 'upcoming' }) }),
      item('n12', { commitment_id: 'up12', due_date: '2026-12-12', payment: payment({ status: 'upcoming' }) }),
      item('np', { commitment_id: 'phone', due_date: '2026-12-03', payment: payment({ status: 'upcoming' }) }),
    ])
    const ids = (dir: 'asc' | 'desc') => sortCommitments(rows, { key: 'next', dir }, next, today, month).map((r) => r.id)
    expect(ids('asc')).toEqual(['gym', 'phone', 'clean', 'up9', 'up12', 'none', 'gone'])
    expect(ids('desc')).toEqual(['gym', 'phone', 'up12', 'up9', 'clean', 'none', 'gone'])
  })
})

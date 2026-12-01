import { describe, expect, it } from 'vitest'
import { item, payment } from '@/features/month/fixtures'
import { isEnded, nextDueBy, notStarted, showCounts, shown, thisMonthBy } from './list-model'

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
    expect(showCounts(items, today)).toEqual({ active: 3, ended: 1, all: 4 })
    expect(shown(items, 'ended', today)).toEqual([items[1]])
    expect(shown(items, 'active', today)).toHaveLength(3)
    expect(shown(items, 'all', today)).toHaveLength(4)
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
})

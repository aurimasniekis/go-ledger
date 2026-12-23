import { describe, expect, it } from 'vitest'
import { ageLabel, canPlanLater, isMonth, isZeroAmount, monthLabel, shiftMonth, utcStamp } from './month'
import { item, payment } from './fixtures'

describe('month helpers', () => {
  it('validates and shifts months across year ends', () => {
    expect(isMonth('2026-11')).toBe(true)
    expect(isMonth('2026-13')).toBe(false)
    expect(isMonth(undefined)).toBe(false)
    expect(shiftMonth('2026-01', -1)).toBe('2025-12')
    expect(shiftMonth('2026-12', 1)).toBe('2027-01')
    expect(shiftMonth('2026-11', 14)).toBe('2028-01')
  })
  it('labels and stamps deterministically', () => {
    expect(monthLabel('2026-02')).toBe('February 2026')
    expect(utcStamp('2026-11-21T12:00:05Z')).toBe('2026-11-21 12:00 UTC')
  })
  it('words ages', () => {
    expect(ageLabel(0, 30_000)).toBe('just now')
    expect(ageLabel(0, 60_000)).toBe('1 min ago')
    expect(ageLabel(0, 3 * 3600_000)).toBe('3 h ago')
    expect(ageLabel(0, 2 * 86400_000)).toBe('2 days ago')
  })
  it('recognises zero amounts by text', () => {
    for (const z of ['0', '0.00', '0.']) expect(isZeroAmount(z)).toBe(true)
    for (const n of ['0.01', '10.00', '00']) expect(isZeroAmount(n)).toBe(false)
  })
})

describe('canPlanLater', () => {
  const state = (over: Parameters<typeof payment>[0]) => item('a', { payment: payment(over) })
  it('is not offered for a "not recorded" occurrence, which the server refuses to plan (ADR-0042)', () => {
    expect(canPlanLater(state({ status: 'not_recorded', derived_status: 'not_recorded', timing: 'not_recorded' }))).toBe(false)
    expect(canPlanLater(state({ status: 'partially_paid', derived_status: 'partially_paid', timing: 'not_recorded', paid_amount: { amount: '4.00', currency: 'EUR' }, outstanding_amount: { amount: '6.00', currency: 'EUR' } }))).toBe(false)
  })
  it('is offered for an overdue and for an upcoming occurrence', () => {
    expect(canPlanLater(state({ status: 'overdue', derived_status: 'overdue', timing: 'overdue' }))).toBe(true)
    expect(canPlanLater(state({ status: 'upcoming', derived_status: 'upcoming', timing: 'upcoming' }))).toBe(true)
  })
  it('is not offered once paid, cancelled or with nothing outstanding', () => {
    expect(canPlanLater(state({ status: 'paid', derived_status: 'paid', timing: null, outstanding_amount: { amount: '0.00', currency: 'EUR' } }))).toBe(false)
    expect(canPlanLater(state({ status: 'cancelled', derived_status: 'cancelled', timing: null }))).toBe(false)
    expect(canPlanLater(state({ status: 'due', derived_status: 'due', timing: 'due', outstanding_amount: { amount: '0.00', currency: 'EUR' } }))).toBe(false)
  })
})

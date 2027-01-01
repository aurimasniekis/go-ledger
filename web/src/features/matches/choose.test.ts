import { describe, expect, it } from 'vitest'
import { amountBetween } from '@/lib/amounts'
import { tx } from '@/features/bank-data/fixtures'
import { canTakePayment, decidedBefore, nearest, paymentOf, paymentOfMatch, whyNot } from './choose'
import { match, occurrence } from './fixtures'
import type { PaymentMatch } from './types'

const eur = (amount: string) => ({ amount, currency: 'EUR' })

describe('the order of the payments', () => {
  const pay = (id: string, amount: string, date: string) => ({ id, amount: eur(amount), date })
  const order = (list: ReturnType<typeof pay>[]) => nearest(list, eur('12.99'), '2026-11-14').map((p) => p.id)

  it('puts the same amount first, although it is days further away than small purchases and nobody rejected it before', () => {
    expect(order([pay('coffee', '2.40', '2026-11-14'), pay('lunch', '11.00', '2026-11-14'), pay('exact', '12.99', '2026-11-21'), pay('tram', '1.80', '2026-11-15')])[0]).toBe('exact')
  })
  it('then a price within a tenth, then the rest by date', () => {
    expect(order([pay('far', '40.00', '2026-11-01'), pay('near', '40.00', '2026-11-13'), pay('dearer', '13.99', '2026-11-20'), pay('exact', '12.990', '2026-11-25')])).toEqual(['exact', 'dearer', 'near', 'far'])
  })
  it('puts the nearer of two equal amounts first', () => {
    expect(order([pay('late', '12.99', '2026-11-20'), pay('soon', '12.99', '2026-11-12')])).toEqual(['soon', 'late'])
  })
})

describe('why a payment cannot be chosen', () => {
  const t = paymentOf(tx('t1'))
  it('can be chosen when it is booked and pays nothing, also after a rejection', () => {
    expect(whyNot(t, [])).toBeUndefined()
    expect(whyNot(t, [{ occurrence_id: 'o1', state: 'rejected' }], 'o1')).toBeUndefined()
    expect(whyNot(t, [{ occurrence_id: 'o2', state: 'suggested' }], 'o1')).toBeUndefined()
  })
  it('says what it pays already', () => {
    expect(whyNot(t, [{ occurrence_id: 'o1', state: 'confirmed' }], 'o1')).toBe('It pays this already.')
    expect(whyNot(t, [{ occurrence_id: 'o2', state: 'confirmed', commitment_name: 'Gym', due_date: '2026-11-03' }], 'o1')).toBe('Already assigned: it pays Gym, due 2026-11-03.')
    expect(whyNot(t, [{ occurrence_id: 'o2', state: 'confirmed' }])).toBe('Already assigned to another payment due.')
    expect(whyNot(t, [{ occurrence_id: 'o1', state: 'suggested' }], 'o1')).toMatch(/confirm the suggestion instead/)
  })
  it.each([
    ['replaced', { superseded_by: 't9', countable: false }, /Replaced by its booked entry/],
    ['no longer reported', { countable: false, freshness: { ...tx('t').freshness, reported: false } }, /no longer reports it/],
    ['money in', { amount: eur('12.99') }, /Money that came in/],
  ])('%s', (_, over, why) => {
    expect(whyNot(paymentOf(tx('t1', over)), [], 'o1')).toMatch(why)
  })
  it('a payment pending at the bank can be chosen, and money in that is pending cannot', () => {
    expect(whyNot(paymentOf(tx('t1', { booking_status: 'pending', countable: false })), [], 'o1')).toBeUndefined()
    expect(whyNot(paymentOf(tx('t1', { booking_status: 'pending', countable: false, amount: eur('12.99') })), [], 'o1')).toMatch(/Money that came in/)
    expect(whyNot(paymentOf(tx('t1', { booking_status: 'pending', countable: false, freshness: { ...tx('t').freshness, reported: false } })), [], 'o1')).toMatch(/no longer reports it/)
  })
  it('says the same of the transaction a match carries', () => {
    const of = (over: object) => whyNot(paymentOfMatch({ ...match('a').transaction!, ...over }, false), [], 'occ-a')
    expect(of({})).toBeUndefined()
    expect(of({ booking_status: 'pending', countable: false })).toBeUndefined()
    expect(of({ no_longer_reported_at: '2026-11-25T00:00:00Z', countable: false })).toMatch(/no longer reports it/)
  })
})

it('names the latest closed decision on the pair, who made it and when', () => {
  const by = { kind: 'user', user_id: 'me', via: 'session' as const }
  const rejected = match('a', { state: 'rejected', decided_by: by, decided_at: '2026-11-20T10:00:00Z' })
  const unmatched: PaymentMatch = match('b', { state: 'rejected', decided_by: by, decided_at: '2026-11-25T23:30:00Z', history: [{ action: 'unmatched', state: 'rejected', amount: eur('10.00'), by, reason: null, at: '2026-11-25T23:30:00Z' }] })
  expect(decidedBefore([rejected], 'me', 'UTC')).toBe('You rejected this on 2026-11-20.')
  // The day is the one of the reporting timezone.
  expect(decidedBefore([unmatched, rejected], 'me', 'Europe/Vilnius')).toBe('You unmatched this on 2026-11-26.')
  expect(decidedBefore([match('a')], 'me', 'UTC')).toBeUndefined()
})

it('offers the choice only for an occurrence that still needs a payment', () => {
  const o = (status: string, over = {}) => ({ ...occurrence('a'), payment: { status }, ...over })
  expect(['upcoming', 'overdue', 'partially_paid', 'not_recorded'].map((s) => canTakePayment(o(s)))).toEqual([true, true, true, true])
  expect(canTakePayment(o('paid'))).toBe(false)
  expect(canTakePayment(o('upcoming', { cancelled_at: '2026-11-01T00:00:00Z' }))).toBe(false)
})

it('works out a difference exactly, also past what a number can hold, and never across currencies', () => {
  expect(amountBetween(eur('0.30'), eur('0.1'))).toEqual(eur('0.20'))
  expect(amountBetween(eur('90071992547409.93'), eur('90071992547409.92'))).toEqual(eur('0.01'))
  expect(amountBetween(eur('1'), { amount: '1', currency: 'USD' })).toBeUndefined()
})

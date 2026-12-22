import { describe, expect, it } from 'vitest'
import type { Change } from '@/lib/sheet-form'
import { carryOver, chosen, holds, toDraft, type Draft } from './conflict'
import { commitment } from './fixtures'
import { toValues } from './form-model'

const rent = commitment({ match_tolerance: { amount: '1.00', currency: 'EUR' } })
const form = toDraft(toValues(rent))
const change = (member: keyof Draft, value: unknown, had: Draft['money']) => ({ member, text: '', mine: { value, text: '', had } }) as Change<Draft>
const eur = (tolerance?: string, amount = '800.00') => ({ amount, currency: 'EUR', tolerance })

describe('the person’s values beside the form', () => {
  it('is not in the form under another currency, even with the same number', () => {
    const c = change('tolerance', '1.00', eur('1.00'))
    expect(holds(c, form)).toBe(true)
    expect(holds(c, { ...form, money: { amount: '800.00', currency: 'SEK' } })).toBe(false)
  })

  it('brings the tolerance carried in an amount, also in the same currency', () => {
    const c = change('money', eur('0.50', '810.00'), eur('0.50', '810.00'))
    expect(chosen(c, true, toValues(rent), form)).toEqual({ amount: '810.00', currency: 'EUR', tolerance: '0.50' })
    expect(chosen(c, false, toValues(rent), form)).toEqual({ amount: '800.00', currency: 'EUR', tolerance: '1.00' })
  })

  it('counts an offered tolerance taken back under its own currency as the person’s', () => {
    const was = commitment({ amount: { amount: '9000.00', currency: 'SEK' }, match_tolerance: { amount: '10.00', currency: 'SEK' } })
    const waiting = change('money', { amount: '800.00', currency: 'EUR', tolerance: '10.00' }, { amount: '800.00', currency: 'EUR', tolerance: '10.00' })
    const next = carryOver(was, { ...was, notes: 'theirs', version: 4 }, { money: { amount: '800.00', currency: 'EUR' }, tolerance: '10.00' }, [waiting])
    // The person's, not only the newer number that reads the same.
    expect(next.edits.money).toEqual({ amount: '800.00', currency: 'EUR', tolerance: '10.00' })
  })

  it('keeps the tolerance with the amount while a waiting value is in another currency', () => {
    const waiting = change('money', { amount: '9000.00', currency: 'SEK' }, { amount: '9000.00', currency: 'SEK', tolerance: '' })
    const next = carryOver(rent, { ...rent, notes: 'theirs', version: 4 }, {}, [waiting])
    expect(next.changes.map((c) => c.member)).toEqual(['money', 'notes'])
    expect((next.changes[0]!.mine!.value as Draft['money']).tolerance).toBe('')
    expect(chosen(next.changes[0]!, true, toValues(rent), form)).toEqual({ amount: '9000.00', currency: 'SEK', tolerance: '' })
  })
})

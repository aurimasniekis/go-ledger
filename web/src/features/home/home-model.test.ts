import { describe, expect, it } from 'vitest'
import type { MonthTotals } from '@/features/month/types'
import type { OutlookCurrency } from '@/features/outlook/types'
import { attentionChips, balanceLines, commitmentFigures, earlierOverdue, endOfNextMonth, longDate, nextDue, shortDay } from './home-model'
import { acct, electricity, gym, homeAttention, homeOutlook, hosting, streaming } from './fixtures'

const m = (amount: string) => ({ amount, currency: 'EUR' })

describe('commitmentFigures (F3)', () => {
  it('takes Paid, Upcoming and Overdue from three non-overlapping server fields', () => {
    // Every money field carries its own sentinel value, so a figure read from the wrong (overlapping) field shows up.
    const totals: MonthTotals = { currency: 'EUR', due: m('1.01'), paid: m('2.02'), outstanding: m('3.03'), overdue: m('4.04'), overpaid: m('5.05'),
      occurrence_count: 1, overdue_count: 1, unconverted_evidence_count: 0, planned: m('6.06'), deferred_out: m('7.07'), carried_in: m('8.08'), adjustments: m('9.09') }
    const cur = { ...homeOutlook().currencies[0]!, still_due: m('10.10'), overdue: m('11.11'), upcoming: m('12.12'), balance: m('13.13'), balance_less_still_due: m('14.14') } satisfies OutlookCurrency
    const f = commitmentFigures(totals, cur)
    expect(f).toEqual({ paid: m('2.02'), upcoming: m('12.12'), overdue: m('11.11') })
    // None of them is an overlapping total: the summary's outstanding or overdue, or the outlook's still_due.
    const used = Object.values(f).map((x) => x!.amount)
    for (const overlapping of ['1.01', '3.03', '4.04', '10.10']) expect(used).not.toContain(overlapping)
  })
})

describe('balanceLines (W1)', () => {
  it('is the outlook balance per currency, reporting currency first, and says "oldest" only when dates differ', () => {
    const o = homeOutlook()
    const [eur, gbp] = balanceLines(o, 'EUR')
    expect(eur).toMatchObject({ currency: 'EUR', balance: o.currencies[0]!.balance, accountCount: 2, fetch: 'fresh', bankDate: '2026-11-16', oldest: true })
    expect(gbp).toMatchObject({ currency: 'GBP', balance: o.currencies[1]!.balance, fetch: 'stale', oldest: false })
    expect(balanceLines(o, 'GBP')[0]!.currency).toBe('GBP')
    // Two accounts with the same bank date: no "oldest".
    const same = homeOutlook({ accounts: [acct('a1'), acct('a2')] })
    expect(balanceLines(same, null)[0]!.oldest).toBe(false)
  })
})

describe('attentionChips (W0)', () => {
  it('orders the chips by urgency, needs_review before suggested', () => {
    const chips = attentionChips(homeAttention(), [{ name: 'North Bank', fetchedAt: '2026-11-15T09:00:00Z' }])
    expect(chips.map((c) => c.kind)).toEqual(['needs-review', 'overdue', 'suggested', 'stale-bank', 'consent', 'unmatched', 'suggestions'])
    expect(chips[0]).toMatchObject({ tone: 'error', text: '1 confirmed match lost its bank transaction' })
    expect(chips[1]!.text).toBe('2 overdue · 65.00 EUR')
    expect(chips[2]).toMatchObject({ tone: 'upcoming', text: '2 payment matches to review' })
  })
  it('leaves out a chip whose member is null or zero', () => {
    const zero = homeAttention({ matches: { suggested: 0, needs_review: 0 }, suggestions_pending: 0, alerts_open: [{ kind: 'duplicate_payment', count: 0 }],
      connections: { needs_action: 0, consent_expiring: 0 }, unmatched_outgoing: { count: 0, since: '2026-10-19' }, overdue: [{ currency: 'EUR', count: 0, amount: m('0.00') }] })
    expect(attentionChips(zero)).toEqual([])
    const none = homeAttention({ matches: null, suggestions_pending: null, alerts_open: null, connections: null, unmatched_outgoing: null, overdue: null })
    expect(attentionChips(none, [{ name: 'North Bank' }])).toEqual([])
    expect(attentionChips(homeAttention({ alerts_open: [{ kind: 'duplicate_payment', count: 3 }] })).at(-1)!.text).toBe('3 duplicate payment alerts')
  })
})

describe('the month helpers', () => {
  it('lists a month with overdue occurrences and no row, with the server amount (F1)', () => {
    // November's one overdue occurrence (Server hosting) has its row; October's has none.
    expect(earlierOverdue(homeOutlook(), '2026-11', [hosting])).toEqual([{ month: '2026-10', count: 1, more: false, amounts: [m('45.00')] }])
    const octRow = { ...hosting, id: 'o-oct', month: '2026-10', due_date: '2026-10-12' }
    expect(earlierOverdue(homeOutlook(), '2026-11', [hosting, octRow])).toEqual([])
    // A row that is not overdue (planned, paid) does not stand for an overdue occurrence.
    expect(earlierOverdue(homeOutlook(), '2026-11', [hosting, { ...electricity, month: '2026-10' }])).toEqual([{ month: '2026-10', count: 1, more: false, amounts: [m('45.00')] }])
  })
  it('keeps the rest of a month whose first overdue row is shown: count minus rows, no client-subtracted amount (C2)', () => {
    const o = homeOutlook()
    o.currencies[0] = { ...o.currencies[0]!, overdue_months: [{ month: '2026-10', count: 3, amount: m('89.90') }] }
    const octRow = { ...hosting, id: 'o-oct', month: '2026-10', due_date: '2026-10-12' }
    expect(earlierOverdue(o, '2026-11', [octRow])).toEqual([{ month: '2026-10', count: 2, more: true, amounts: [] }])
    expect(earlierOverdue(o, '2026-11', [])).toEqual([{ month: '2026-10', count: 3, more: false, amounts: [m('89.90')] }])
    // Counts add across currencies, amounts stay per currency; this month's overdue without a row is never dropped.
    o.currencies[1] = { ...o.currencies[1]!, overdue_months: [{ month: '2026-10', count: 1, amount: { amount: '5.00', currency: 'GBP' } }, { month: '2026-11', count: 1, amount: { amount: '7.00', currency: 'GBP' } }] }
    expect(earlierOverdue(o, '2026-11', [])).toEqual([
      { month: '2026-10', count: 4, more: false, amounts: [m('89.90'), { amount: '5.00', currency: 'GBP' }] },
      { month: '2026-11', count: 1, more: false, amounts: [{ amount: '7.00', currency: 'GBP' }] },
    ])
    // Future months are never overdue.
    o.currencies[1] = { ...o.currencies[1]!, overdue_months: [{ month: '2026-12', count: 1, amount: { amount: '7.00', currency: 'GBP' } }] }
    expect(earlierOverdue(o, '2026-11', [octRow]).map((r) => r.month)).toEqual(['2026-10'])
  })
  it('takes the next three not-yet-due occurrences by date, across the month boundary', () => {
    expect(nextDue([gym, streaming, electricity]).map((i) => i.id)).toEqual(['o-elec', 'o-stream', 'o-gym'])
  })
  it('writes calendar text without the locale', () => {
    expect(longDate('2026-11-18')).toBe('Wednesday 18 November 2026')
    expect(shortDay('2026-12-02')).toBe('2 Dec')
    expect(endOfNextMonth('2026-11-18')).toBe('2026-12-31')
    expect(endOfNextMonth('2026-12-31')).toBe('2027-01-31')
  })
})

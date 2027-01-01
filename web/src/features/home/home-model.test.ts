import { describe, expect, it } from 'vitest'
import type { MonthTotals } from '@/features/month/types'
import type { OutlookCurrency } from '@/features/outlook/types'
import {
  attentionChips, balanceCaption, balanceLines, balanceRowLabel, compareLabel, compareParts, incompleteNote, commitmentFigures, earlierOverdue, endOfNextMonth, flowTileProps, isNotYetDue, longDate, nextDue, overdueRows, overdueSince, purposeRows, savingsParts, shortDay, spanLabel,
  staleBanks, uncountedLine,
} from './home-model'
import { account, connection, run } from '@/features/banking/fixtures'
import { acct, electricity, flowCurrency, gym, homeAttention, homeCashFlow, homeOutlook, hosting, streaming } from './fixtures'
import { item, payment } from '@/features/month/fixtures'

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

describe('overdue rows and the server count (C-UI-HOME-OD)', () => {
  // A partly paid occurrence whose remainder is overdue: its pill says Partly paid, it is one of overdue_count, and its
  // amount on Home is the overdue remainder.
  const loan = item('o-loan', {
    commitment_name: 'Car loan', month: '2026-11', due_date: '2026-11-05', amount: m('2318.45'),
    payment: payment({ status: 'partially_paid', derived_status: 'partially_paid', timing: 'overdue', paid_amount: m('1200.00'), outstanding_amount: m('1118.45') }),
  })
  it('lists a partly paid occurrence with an overdue remainder among the overdue rows, by due date', () => {
    expect(overdueRows([hosting, loan], [])).toEqual([loan, hosting])
    // A partly paid occurrence whose remainder is not yet due is not overdue.
    const later = { ...loan, payment: { ...loan.payment, timing: 'due' as const } }
    expect(overdueRows([hosting, later], [])).toEqual([hosting])
  })
  it('is never not yet due while its remainder is overdue, so Upcoming and Next due agree with the server upcoming_count', () => {
    expect(isNotYetDue(loan)).toBe(false)
    // The same occurrence once its remainder is not yet due (timing due) is still a partly paid occurrence to come.
    const later = { ...loan, id: 'o-later', due_date: '2026-11-25', payment: { ...loan.payment, timing: 'due' as const } }
    expect(isNotYetDue(later)).toBe(true)
    expect(nextDue([loan, later, electricity]).map((i) => i.id)).toEqual(['o-elec', 'o-later'])
    expect(nextDue([loan, electricity]).map((i) => i.id)).toEqual(['o-elec'])
  })
  it('names the day of the since only when every overdue occurrence of that month has a row, otherwise the month (C-UI-HOME-OD)', () => {
    const oct = { ...hosting, id: 'o-oct', month: '2026-10', due_date: '2026-10-12' }
    expect(overdueSince('2026-10', [oct], [])).toBe('2026-10-12')
    // A remainder line for November: some of its overdue occurrences have no row, so the month, not the first row's day.
    expect(overdueSince('2026-11', [hosting, loan], [{ month: '2026-11', count: 1, more: true, amounts: [] }])).toBe('2026-11')
    // Only the rows of the month count: a row of another month never gives the day.
    expect(overdueSince('2026-11', [oct], [])).toBe('2026-11')
    expect(overdueSince(undefined, [oct], [])).toBeUndefined()
  })
  it('counts the rows shown against the server overdue_months, so no overdue remainder is missing or double-counted', () => {
    const base = homeOutlook()
    // November's server count is two (Server hosting and the car loan's remainder): both rows shown, nothing left over.
    const o = homeOutlook({ currencies: [{ ...base.currencies[0]!, overdue_months: [{ month: '2026-10', count: 1, amount: m('45.00') }, { month: '2026-11', count: 2, amount: m('1138.45') }] }, base.currencies[1]!] })
    expect(earlierOverdue(o, '2026-11', [hosting, loan])).toEqual([{ month: '2026-10', count: 1, more: false, amounts: [m('45.00')] }])
    // The loan's row is missing: November still owes a line for it, and the server's amount is no longer exact for one row.
    expect(earlierOverdue(o, '2026-11', [hosting])).toEqual([
      { month: '2026-10', count: 1, more: false, amounts: [m('45.00')] },
      { month: '2026-11', count: 1, more: true, amounts: [] },
    ])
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
    const chips = attentionChips(homeAttention(), [{ id: 'c1', name: 'North Bank', fetchedAt: '2026-11-15T09:00:00Z' }])
    expect(chips.map((c) => c.kind)).toEqual(['needs-review', 'overdue', 'suggested', 'stale-bank', 'consent', 'unmatched', 'suggestions'])
    expect(chips[0]).toMatchObject({ tone: 'error', text: 'The bank changed or dropped 1 matched payment' })
    expect(chips[1]).toMatchObject({ text: '2 overdue', amount: { amount: '65.00', currency: 'EUR' } })
    expect(chips[2]).toMatchObject({ tone: 'upcoming', text: '2 payment matches to review' })
  })
  it('words the needs-review chip for suggested and confirmed matches alike, never as paid', () => {
    // needs_review counts open matches, suggested or confirmed, whose bank transaction is gone (ADR-0087), so the copy
    // names neither a state nor a payment: a lost match is not paid (C-UI-S6-1 item 3).
    const one = attentionChips(homeAttention({ matches: { suggested: 1, needs_review: 1, to_review: 1 } }))
    expect(one[0]).toMatchObject({ kind: 'needs-review', tone: 'error', to: '/matches', text: 'The bank changed or dropped 1 matched payment' })
    const many = attentionChips(homeAttention({ matches: { suggested: 0, needs_review: 2, to_review: 2 } }))
    expect(many[0]!.text).toBe('The bank changed or dropped 2 matched payments')
    for (const c of [...one, ...many]) expect(c.text).not.toMatch(/paid|confirmed|pays/i)
  })
  it('leaves out a chip whose member is null or zero', () => {
    const zero = homeAttention({ matches: { suggested: 0, needs_review: 0, to_review: 0 }, suggestions_pending: 0, alerts_open: [{ kind: 'duplicate_payment', count: 0 }],
      connections: { needs_action: 0, consent_expiring: 0 }, unmatched_outgoing: { count: 0, since: '2026-10-19' }, overdue: [{ currency: 'EUR', count: 0, amount: m('0.00') }] })
    expect(attentionChips(zero)).toEqual([])
    const none = homeAttention({ matches: null, suggestions_pending: null, alerts_open: null, connections: null, unmatched_outgoing: null, overdue: null })
    expect(attentionChips(none, [{ id: 'c1', name: 'North Bank' }])).toEqual([])
    expect(attentionChips(homeAttention({ alerts_open: [{ kind: 'duplicate_payment', count: 3 }] })).at(-1)!.text).toBe('3 duplicate payment alerts')
    expect(attentionChips(homeAttention({ alerts_open: [{ kind: 'budget_near', count: 2 }] })).at(-1)!.text).toBe('Budget nearly used: 2 alerts')
    expect(attentionChips(homeAttention({ alerts_open: [{ kind: 'budget_near', count: 2 }] })).at(-1)!.to).toBe('/alerts')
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

describe('flowTileProps (W3, W4: no client money arithmetic)', () => {
  it('passes the server Money objects through untouched: no sum, difference or percentage', () => {
    const cf = homeCashFlow()
    for (const kind of ['in', 'out'] as const) {
      const p = flowTileProps(cf, kind, 'EUR')
      const field = kind === 'in' ? 'money_in' : 'money_out'
      const prev = kind === 'in' ? 'previous_money_in' : 'previous_money_out'
      // The very objects the server sent (identity, not equal copies), one line per currency.
      expect(p.lead!.amount).toBe(cf.currencies[0]![field])
      expect(p.lead!.previous).toBe(cf.currencies[0]![prev])
      expect(p.others).toHaveLength(1)
      expect(p.others[0]!.amount).toBe(cf.currencies[1]![field])
      expect(p.others[0]!.previous).toBe(cf.currencies[1]![prev])
      // Nothing else in the props carries money but this direction's own-transfer amounts and the pair links' own amounts.
      const text = JSON.stringify({ ...p, lead: null, others: null })
      expect(text).not.toMatch(/%|delta|change|net\b|vs /i)
      const amounts = text.match(/\d+\.\d{2}/g) ?? []
      const served = cf.currencies.flatMap((c) => [c.own_transfers_excluded[field].amount, c.possible_own_transfers[field].amount, ...c.possible_own_transfers.pairs.map((pr) => pr.amount.amount)])
      expect(amounts.length).toBeGreaterThan(0)
      expect(amounts.every((a) => served.includes(a))).toBe(true)
    }
  })

  it('draws the weekly bars from the server weeks only: one per week, amounts as sent, per currency (ADR-0094)', () => {
    const cf = homeCashFlow()
    for (const kind of ['in', 'out'] as const) {
      const p = flowTileProps(cf, kind, 'EUR')
      const field = kind === 'in' ? 'money_in' : 'money_out'
      for (const [line, c] of [[p.lead!, cf.currencies[0]!], [p.others[0]!, cf.currencies[1]!]] as const) {
        // One bar per server week, in the server's order, each the very Money object it sent for this direction: no
        // week is summed, split, filled in, scaled or compared here.
        expect(line.weeks.map((w) => w.amount)).toEqual(c.weekly.map((w) => w[field]))
        line.weeks.forEach((w, i) => expect(w.amount).toBe(c.weekly[i]![field]))
        line.previousWeeks.forEach((w, i) => expect(w.amount).toBe(c.previous_weekly[i]![field]))
        expect(line.previousWeeks).toHaveLength(c.previous_weekly.length)
        expect(line.weeks.map((w) => [w.from, w.to])).toEqual(c.weekly.map((w) => [w.from, w.to]))
        expect([...line.weeks, ...line.previousWeeks].every((w) => w.amount.currency === c.currency)).toBe(true)
      }
      // Weeks are named by the days the server cut them to.
      expect(p.lead!.weeks.map((w) => w.label)).toEqual(['1 Nov', '2–8 Nov', '9–15 Nov', '16–18 Nov'])
      expect(p.lead!.previousWeeks.map((w) => w.label)).toEqual(['1–4 Oct', '5–11 Oct', '12–18 Oct'])
      // And by their calendar days, for the bars' width and place: 1 Nov 2026 is a Sunday, 1 Oct 2026 a Thursday.
      expect(p.lead!.weeks.map((w) => [w.days, w.offset])).toEqual([[1, 6], [7, 0], [7, 0], [3, 0]])
      expect(p.lead!.previousWeeks.map((w) => [w.days, w.offset])).toEqual([[4, 3], [7, 0], [7, 0]])
      // Every amount in the weeks is one the server sent in that currency's series.
      const served = cf.currencies.flatMap((c) => [...c.weekly, ...c.previous_weekly].map((w) => w[field].amount))
      const shown = [p.lead!, ...p.others].flatMap((l) => [...l.weeks, ...l.previousWeeks].map((w) => w.amount.amount))
      expect(shown.every((a) => served.includes(a))).toBe(true)
    }
  })

  it('draws no weeks when the server sent none', () => {
    const p = flowTileProps(homeCashFlow({ currencies: [flowCurrency('EUR')] }), 'in')
    expect(p.lead!.weeks).toEqual([])
    expect(p.lead!.previousWeeks).toEqual([])
  })

  it('leads with the reporting currency and keeps every other currency as its own line', () => {
    const p = flowTileProps(homeCashFlow(), 'out', 'GBP')
    expect(p.lead!.currency).toBe('GBP')
    expect(p.others.map((o) => o.currency)).toEqual(['EUR'])
  })

  it('names coverage gaps and stale accounts on both tiles', () => {
    const cf = homeCashFlow({ currencies: [flowCurrency('EUR', { coverage: { accounts: 2, stale_accounts: 1, accounts_without_counterparty_ids: 2, history_starts_after_month_start: 1, history_starts_after_compare_start: 1 } })] })
    for (const kind of ['in', 'out'] as const) {
      expect(flowTileProps(cf, kind).notes.map((n) => n.text.replace(/\s/g, ' '))).toEqual([
        'Booked only',
        '1 account has no history before 1 Nov: its part may be missing',
        'Includes 1 account whose bank data is not current',
      ])
    }
  })

  it('counts coverage per currency, never the largest of them', () => {
    const cov = (stale: number, history: number) => ({ accounts: 3, stale_accounts: stale, accounts_without_counterparty_ids: 3, history_starts_after_month_start: history, history_starts_after_compare_start: 0 })
    const cf = homeCashFlow({ currencies: [flowCurrency('EUR', { coverage: cov(2, 1) }), flowCurrency('GBP', { coverage: cov(1, 0) })] })
    const notes = flowTileProps(cf, 'in', 'EUR').notes
    expect(notes.find((n) => n.key === 'stale')!.text).toBe('Includes 2 EUR accounts and 1 GBP account whose bank data is not current')
    expect(notes.find((n) => n.key === 'history')!.text.replace(/\s/g, ' ')).toBe('1 EUR account has no history before 1 Nov: its part may be missing')
  })

  it('names pending transactions on both tiles without claiming a direction (the server counts them per currency only)', () => {
    const cf = homeCashFlow({ currencies: [flowCurrency('EUR', { excluded: { pending: 2, cancelled: 0, other: 0, superseded: 0, no_longer_reported: 0 } })] })
    for (const kind of ['in', 'out'] as const) {
      expect(flowTileProps(cf, kind).notes[0]).toEqual({ key: 'booked', text: '2 pending EUR transactions not counted' })
    }
  })

  it('keeps the pending count per currency and names each currency, never one total across them (C-UI-S1B-2)', () => {
    const ex = (pending: number) => ({ pending, cancelled: 0, other: 0, superseded: 0, no_longer_reported: 0 })
    const two = homeCashFlow({ currencies: [flowCurrency('EUR', { excluded: ex(1) }), flowCurrency('GBP', { excluded: ex(3) })] })
    // The reporting currency first, as the rows are ordered.
    expect(flowTileProps(two, 'in', 'GBP').notes[0]!.text).toBe('3 pending GBP transactions and 1 pending EUR transaction not counted')
    expect(flowTileProps(two, 'out', 'EUR').notes[0]!.text).toBe('1 pending EUR transaction and 3 pending GBP transactions not counted')
    // A currency with nothing pending is not named.
    const one = homeCashFlow({ currencies: [flowCurrency('EUR', { excluded: ex(1) }), flowCurrency('GBP')] })
    expect(flowTileProps(one, 'in', 'EUR').notes[0]!.text).toBe('1 pending EUR transaction not counted')
  })

  it('counts and links only the pairs whose side for this direction is in the period (a 30 Nov to 1 Dec transfer)', () => {
    const e = (amount: string) => ({ amount, currency: 'EUR' })
    const straddling = { amount: e('100.00'), out: { transaction_id: 'a-out', account_id: 'a1', date: '2026-11-30' }, in: { transaction_id: 'a-in', account_id: 'a2', date: '2026-12-01' } }
    const inside = { amount: e('40.00'), out: { transaction_id: 'b-out', account_id: 'a1', date: '2026-12-01' }, in: { transaction_id: 'b-in', account_id: 'a2', date: '2026-12-02' } }
    const december = { month: '2026-12', as_of: '2026-12-02', period: { from: '2026-12-01', to: '2026-12-02' }, compare_to: { from: '2026-11-01', to: '2026-11-02' } }
    // The server lists every pair with a side in the period, and adds a side to money_in or money_out only when that side
    // is in the period: the 30 Nov outgoing side is not in December's money_out.
    const cf = homeCashFlow({ ...december, currencies: [flowCurrency('EUR', { possible_own_transfers: { count: 4, money_in: e('140.00'), money_out: e('40.00'), pairs: [straddling, inside] } })] })
    const out = flowTileProps(cf, 'out').notes.find((n) => n.key === 'possible')!
    expect(out.text).toBe('Still counted, may be own transfers: 40.00 EUR')
    expect(out.links).toEqual([{ id: 'b-out', label: 'Check the 40.00 EUR transfer, 1 Dec' }])
    const inn = flowTileProps(cf, 'in').notes.find((n) => n.key === 'possible')!
    expect(inn.text).toBe('Still counted, may be own transfers: 140.00 EUR')
    expect(inn.links!.map((l) => l.id)).toEqual(['a-in', 'b-in'])
    // With only the straddling pair, Money out has nothing of its own to check.
    const only = homeCashFlow({ ...december, currencies: [flowCurrency('EUR', { possible_own_transfers: { count: 2, money_in: e('100.00'), money_out: e('0.00'), pairs: [straddling] } })] })
    const notes = flowTileProps(only, 'out').notes
    expect(notes.find((n) => n.key === 'possible')).toBeUndefined()
    expect(flowTileProps(only, 'in').notes.find((n) => n.key === 'possible')!.links!.map((l) => l.id)).toEqual(['a-in'])
  })

  it('notes each direction from its own server amounts: marked transfers left out, possible ones still counted and linked', () => {
    const cf = homeCashFlow({
      currencies: [
        flowCurrency('EUR', {
          own_transfers_excluded: { count: 1, money_in: { amount: '0.00', currency: 'EUR' }, money_out: { amount: '75.00', currency: 'EUR' }, by_assistant: { count: 0, money_in: { amount: '0.00', currency: 'EUR' }, money_out: { amount: '0.00', currency: 'EUR' } } },
          possible_own_transfers: {
            count: 2, money_in: { amount: '40.00', currency: 'EUR' }, money_out: { amount: '40.00', currency: 'EUR' },
            pairs: [{ amount: { amount: '40.00', currency: 'EUR' }, out: { transaction_id: 't-out', account_id: 'a1', date: '2026-11-03' }, in: { transaction_id: 't-in', account_id: 'a2', date: '2026-11-04' } }],
          },
        }),
      ],
    })
    const out = flowTileProps(cf, 'out')
    const inn = flowTileProps(cf, 'in')
    // Only the outgoing side was marked: Money out says so; Money in does not claim anything was left out of it.
    expect(out.notes.find((n) => n.key === 'left-out')).toMatchObject({ text: 'Own transfers left out: 75.00 EUR by you', see: { search: { transfer: 'left_out', from: '2026-11-01' } } })
    expect(inn.notes.find((n) => n.key === 'left-out')).toBeUndefined()
    // The possible pair counts in both directions, and each tile links to its own side, with a label saying what opens.
    for (const [p, id, day] of [[out, 't-out', '3 Nov'], [inn, 't-in', '4 Nov']] as const) {
      const possible = p.notes.find((n) => n.key === 'possible')!
      expect(possible.text).toBe('Still counted, may be own transfers: 40.00 EUR')
      expect(possible.links).toEqual([{ id, label: 'Check the 40.00 EUR transfer, ' + day }])
    }
  })

  it('says whose word left an own transfer out, from the server’s amounts alone', () => {
    const e = (amount: string) => ({ amount, currency: 'EUR' })
    const left = (total: string, ai: string) => ({ count: 2, money_in: e('0.00'), money_out: e(total), by_assistant: { count: 1, money_in: e('0.00'), money_out: e(ai) } })
    const note = (total: string, ai: string) =>
      flowTileProps(homeCashFlow({ currencies: [flowCurrency('EUR', { own_transfers_excluded: left(total, ai) })] }), 'out').notes.find((n) => n.key === 'left-out')!.text
    expect(note('500.00', '500.00')).toBe('Own transfers left out: 500.00 EUR by the assistant')
    expect(note('500.00', '200.00')).toBe('Own transfers left out: 500.00 EUR (200.00 EUR of it by the assistant)')
    expect(note('500.00', '0.00')).toBe('Own transfers left out: 500.00 EUR by you')
  })

  it('carries the incomplete-history count per currency and words it as a caveat on the comparison', () => {
    const cov = (n: number) => ({ accounts: 5, stale_accounts: 0, accounts_without_counterparty_ids: 5, history_starts_after_month_start: 0, history_starts_after_compare_start: n })
    const cf = homeCashFlow({ compare_to: { from: '2026-11-01', to: '2026-11-01' }, currencies: [flowCurrency('EUR', { coverage: cov(4) }), flowCurrency('GBP', { coverage: cov(0) })] })
    const p = flowTileProps(cf, 'out', 'EUR')
    expect(p.lead!.incomplete).toBe(4)
    expect(p.others[0]!.incomplete).toBe(0)
    // "1 Nov" never breaks apart (a no-break space).
    expect(incompleteNote(p.lead!, p.compareFrom)).toBe("May be incomplete: 4 accounts' history starts after 1" + String.fromCharCode(0xa0) + 'Nov')
    expect(incompleteNote({ ...p.lead!, incomplete: 1 }, p.compareFrom)!.replace(/\s/g, ' ')).toBe("May be incomplete: 1 account's history starts after 1 Nov")
    expect(incompleteNote(p.others[0]!, p.compareFrom)).toBeNull()
    // A further currency's line under a lead caveat says only how many of its accounts.
    expect(incompleteNote({ ...p.others[0]!, incomplete: 1 }, p.compareFrom, true)).toBe('May be incomplete (1 account)')
  })

  it('says which accounts and which months the tile and its bars cover', () => {
    const p = flowTileProps(homeCashFlow(), 'in')
    // No-break spaces inside "Nov so far" (it never wraps apart).
    expect(p.caption.replace(/\s/g, ' ')).toBe('all accounts · Nov so far')
    expect(p.caption).not.toContain('Nov so far')
    expect(p.compareLabel).toBe('Same days last month (1–18 Oct)')
    expect(p.barLabels).toEqual(['Nov', 'Oct'])
    expect(p.periodLabel).toBe('Nov so far')
    expect(flowTileProps(homeCashFlow({ partial_month: false }), 'in').periodLabel).toBe('November')
  })

  it('has no lead without any currency', () => {
    expect(flowTileProps(homeCashFlow({ currencies: [] }), 'in').lead).toBeNull()
  })
})

describe('spanLabel', () => {
  it('words the compare_to span', () => {
    expect(spanLabel({ from: '2026-10-01', to: '2026-10-18' }, true)).toBe('1–18 Oct')
    expect(spanLabel({ from: '2026-10-01', to: '2026-10-01' }, true)).toBe('1 Oct')
    expect(spanLabel({ from: '2026-09-01', to: '2026-09-30' }, false)).toBe('September')
    expect(compareLabel({ from: '2026-10-01', to: '2026-10-18' }, true)).toBe('Same days last month (1–18 Oct)')
    expect(compareLabel({ from: '2026-11-01', to: '2026-11-01' }, true)).toBe('Same day last month (1 Nov)')
    expect(compareLabel({ from: '2026-09-01', to: '2026-09-30' }, false)).toBe('Previous month (September)')
    expect(compareParts({ from: '2026-11-01', to: '2026-11-01' }, true)).toEqual({ words: 'Same day last month', span: '1 Nov' })
  })
})

describe('purposes (W1 foot, W2, W7)', () => {
  it('groups by_purpose per purpose in display order, the reporting currency first, with server totals', () => {
    const o = homeOutlook()
    const rows = purposeRows(o, 'GBP')
    expect(rows.map((r) => r.purpose)).toEqual(['day_to_day', 'savings', 'emergency_fund', 'credit_card'])
    const day = rows[0]!
    expect(day.totals).toEqual([o.currencies[1]!.by_purpose![0]!.total, o.currencies[0]!.by_purpose![0]!.total])
    expect(day.accountCount).toBe(3)
    expect(day.noType).toBe(1)
    expect(rows[3]!.label).toBe('Owed on cards')
    const { saved, owed } = savingsParts(rows)
    expect(saved.map((r) => r.label)).toEqual(['Savings', 'Emergency fund'])
    expect(owed.map((r) => r.purpose)).toEqual(['credit_card'])
  })

  it('never counts an account twice when it reports in two currencies', () => {
    const o = homeOutlook()
    const savings = o.currencies[0]!.by_purpose!.find((g) => g.purpose === 'savings')!
    // One of the savings accounts also reports a GBP balance: a second group of the same purpose, with the same account.
    o.currencies[1] = { ...o.currencies[1]!, by_purpose: [...(o.currencies[1]!.by_purpose ?? []), { ...savings, total: { amount: '10.00', currency: 'GBP' }, account_count: 1 }] }
    const row = purposeRows(o).find((r) => r.purpose === 'savings')!
    expect(row.totals).toHaveLength(2)
    expect(row.accountCount).toBe(o.accounts.filter((a) => a.purpose === 'savings' && a.balances.length > 0).length)
  })

  it('words the caption and the foot from the server', () => {
    const o = homeOutlook()
    expect(balanceCaption(o)).toBe('day-to-day accounts')
    expect(balanceCaption(undefined)).toBe('counted accounts')
    // The Outlook card's balance row names the same counted purposes, never "Bank balance" (spec v2 W6).
    expect(balanceRowLabel(o)).toBe('Balance, day-to-day')
    expect(balanceRowLabel({ ...o, balances: { ...o.balances, counted_purposes: ['savings', 'day_to_day'] } })).toBe('Balance, day-to-day and savings')
    expect(balanceRowLabel(undefined)).toBe('Balance, counted accounts')
    expect(uncountedLine(o)).toBe('Savings, emergency fund and cards are not counted.')
    o.accounts = o.accounts.filter((a) => a.purpose !== 'savings' && a.purpose !== 'credit_card')
    o.currencies = o.currencies.map((c) => ({ ...c, by_purpose: c.by_purpose?.filter((g) => g.purpose !== 'savings' && g.purpose !== 'credit_card') }))
    expect(uncountedLine(o)).toBe('Emergency fund is not counted.')
  })
})

describe('staleBanks', () => {
  const freshness = { state: 'stale' as const, stale: true, last_success_at: '2026-11-15T09:00:00Z', last_attempt_at: '2026-11-15T09:00:00Z', last_error_kind: null, last_error_code: null, notice_code: null }
  const outlook = homeOutlook({ accounts: [acct('a3', { connection_id: 'conn-2', institution: 'North Bank', freshness })] })
  const north = (over: Parameters<typeof connection>[0] = {}) => connection({ id: 'conn-2', institution: { id: 'n', name: 'North Bank', country: 'FI' }, freshness: 'stale', accounts: [], ...over })

  it('names a stale bank, but not one whose access has ended: the shared reading says reconnect', () => {
    expect(staleBanks(outlook, [north()])).toHaveLength(1)
    expect(staleBanks(outlook, [north({ status: 'reconnect_required', needs_reconnect: true })])).toEqual([])
  })
  it('hides the chip for a young running refresh only', () => {
    const since = (started_at: string) => north({ refresh_running: true, as_of: '2026-11-21T09:00:00Z', last_refresh_run: run({ outcome: 'running', finished_at: null, started_at }) })
    expect(staleBanks(outlook, [since('2026-11-21T08:30:01Z')])).toEqual([])
    expect(staleBanks(outlook, [since('2026-11-21T08:30:00Z')])).toHaveLength(1)
  })
  it('has no chip for an account the bank no longer reports: it is never fetched again', () => {
    const gone = homeOutlook({ accounts: [acct('a3', { connection_id: 'conn-2', institution: 'North Bank', freshness, counted: false, not_counted_reason: 'no_longer_reported' })] })
    expect(staleBanks(gone, [north()])).toEqual([])
    expect(staleBanks(gone)).toEqual([])
  })
  it('says nothing from an outlook older than the connections', () => {
    const newer = account({ id: 'a3', freshness: { ...account().freshness, last_success_at: '2026-11-21T08:00:00Z' } })
    expect(staleBanks(outlook, [north({ accounts: [newer] })])).toEqual([])
  })
})

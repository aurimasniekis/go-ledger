import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { admin, installApi, none, ok, renderApp, signedIn, type Handler } from '@/test/fake-api'
import { afterB, cameB, estimate, estimateCurrency, estimateIncome, estimateOutlook, eur, income, incomeRoutes, INCOME_GRANTS, lowestToday, NOTICE, outlookItems, payment, salaryB, TODAY } from './fixtures'
import { moves } from './paid-from'
import { estimateMonth, groupName, lastArrived, lowestNow, lowestWords, rangeStart, stretchName } from './model'
import { StretchDays } from './stretch-days'
import type { Estimate, PaidFrom } from './types'

// The notice's swipe asks the element about its pointer, which jsdom does not know.
beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false
})
afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

const routes = (over: Record<string, Handler> = {}) => ({
  ...signedIn(),
  'GET /api/v1/me': ok({ ...admin(INCOME_GRANTS), reporting: { timezone: 'UTC', currency: 'EUR', today: TODAY } }),
  'GET /api/v1/outlook': ok(estimateOutlook()),
  'GET /api/v1/outlook/items': ok(outlookItems()),
  'GET /api/v1/estimate': ok(estimate()),
  'GET /api/v1/bank-connections': ok({ items: [], next_cursor: null }),
  ...incomeRoutes(),
  ...over,
})
const open = async (over: Record<string, Handler> = {}) => {
  const calls = installApi(routes(over))
  renderApp('/outlook')
  const card = within(await screen.findByTestId('made-of-EUR'))
  await waitFor(() => expect(card.getByTestId('sum-overdue')).toHaveTextContent('1 item'))
  return { calls, card, user: userEvent.setup() }
}

describe('the estimate on the outlook', () => {
  it('shows now, what goes out, what comes in and what stands afterwards', async () => {
    const { card } = await open()
    expect(card.getByTestId('sum-now')).toHaveTextContent('640.00 EUR')
    expect(card.getByTestId('sum-overdue')).toHaveTextContent('30.00 EUR')
    expect(card.getByTestId('sum-upcoming')).toHaveTextContent(/1.140\.00 EUR/)
    expect(card.getByTestId('sum-income')).toHaveTextContent(/2.500\.00 EUR/)
    expect(card.getByTestId('sum-income')).toHaveTextContent('about')
    expect(card.getByTestId('sum-afterwards')).toHaveTextContent(/1.970\.00 EUR/)
    expect(card.getByTestId('sum-afterwards')).toHaveTextContent(/Lowest on the way: 520\.00.*on 13 Jan/)
    // What it is not is said beside it, in the server's words.
    expect(screen.getAllByText(NOTICE).length).toBeGreaterThan(0)
  })

  it.each([
    [['Workshops'], 'before Workshops comes'],
    [['Workshops', 'Salary A'], 'before what comes today'],
  ])('says that today is lowest before %j comes, with the mark on the start', async (names, words) => {
    const { card } = await open({ 'GET /api/v1/estimate': ok(lowestToday(names)) })
    const figures = screen.getByTestId('estimate-figures-EUR')
    expect(figures).toHaveTextContent('Lowest, today')
    expect(figures).toHaveTextContent(words)
    expect(card.getByTestId('sum-afterwards')).toHaveTextContent('today, ' + words)
    const [dot, mark] = ['.rounded-full.bg-chart-1', '[data-mark="lowest"]'].map((s) => document.querySelector<HTMLElement>('[data-chart="estimate"] ' + s)!.style)
    expect([mark!.left, mark!.top]).toEqual([dot!.left, dot!.top])
  })

  it('does not say "before" when the end of today is the lowest, after its payments', () => {
    const c = lowestToday(['Workshops']).currencies[0]!
    c.standing!.lowest = { date: TODAY, amount: eur('610.00'), about: false }
    expect([lowestNow(c, TODAY), lowestWords(c, TODAY)]).toEqual(['', '18 days before Salary B'])
    c.standing!.lowest = { date: TODAY, amount: eur('-20.00'), about: false }
    expect(lowestWords(c, TODAY)).toBe('below zero today')
    c.standing!.start = eur('-20.00')
    expect(lowestWords(c, TODAY)).toBe('below zero before Workshops comes')
  })

  it('opens the income to its payments, which end in the same total', async () => {
    const { card, user } = await open()
    const row = within(card.getByTestId('sum-income'))
    row.getByRole('button').focus()
    await user.keyboard('{Enter}')
    expect(row.getAllByRole('listitem').map((x) => within(x).getByRole('link').textContent)).toEqual(['Salary A', 'Salary B'])
    expect(row.getByTestId('together')).toHaveTextContent('2 payments together')
    expect(row.getByTestId('together')).toHaveTextContent(/2.500\.00 EUR/)
  })

  it('shows what the bank booked ahead as lines that open to its days, on the card and on the stretch', async () => {
    const cur = estimateCurrency()
    cur.stretches[0]!.booked_ahead_in = eur('60.00')
    cur.stretches[0]!.booked_ahead_out = eur('20.00')
    cur.days[1]!.booked_ahead_in = eur('60.00')
    cur.days[1]!.booked_ahead_out = eur('20.00')
    const { card, user } = await open({ 'GET /api/v1/estimate': ok(estimate({ ...cur, booked_ahead_in: eur('60.00'), booked_ahead_out: eur('20.00') })) })
    const row = within(card.getByTestId('sum-ahead-in'))
    await user.click(row.getByRole('button'))
    expect(row.getByRole('link', { name: 'Transactions of 13 Jan' })).toHaveAttribute('href', '/transactions?from=2027-01-13&to=2027-01-13&direction=in')
    expect(row.getByTestId('together')).toHaveTextContent('1 day together')
    expect(row.getByTestId('together')).toHaveTextContent('60.00 EUR')
    expect(card.getByTestId('sum-ahead-out')).toHaveTextContent('20.00 EUR')
    const first = screen.getAllByTestId('stretch')[0]!
    expect(first).toHaveTextContent('Booked ahead, in')
    expect(first).toHaveTextContent('Booked ahead, out')
    expect(screen.getAllByTestId('stretch')[1]).not.toHaveTextContent('Booked ahead')
  })

  it('says nothing of money booked ahead when there is none', async () => {
    const { card } = await open()
    expect(card.queryByTestId('sum-ahead-in')).toBeNull()
    expect(card.queryByTestId('sum-ahead-out')).toBeNull()
  })

  it('gives payments planned after the window and planned fees rows of their own', async () => {
    const later = payment('gym', { planned_date: '2027-02-10', date: '2027-02-10' })
    const cur = estimateCurrency()
    cur.stretches[1]!.items[0] = payment('rent', { planned_fees: eur('5.00') })
    const { card, user } = await open({
      'GET /api/v1/outlook': ok(estimateOutlook({ planned_outflows: { total: eur('1130.00'), deferred_in: eur('0.00'), deferred_beyond: eur('45.00'), adjustments: eur('5.00') } })),
      'GET /api/v1/estimate': ok(estimate({ ...cur, planned_later: { total: eur('45.00'), items: [later] } })),
    })
    const beyond = within(card.getByTestId('sum-later'))
    await user.click(beyond.getByRole('button'))
    expect(beyond.getByText('Later, 10 Feb')).toBeInTheDocument()
    expect(beyond.getByTestId('together')).toHaveTextContent('45.00 EUR')
    const fees = within(card.getByTestId('sum-fees'))
    await user.click(fees.getByRole('button'))
    expect(fees.getByRole('link', { name: 'Rent' })).toBeInTheDocument()
    expect(fees.getByTestId('together')).toHaveTextContent('1 fee together')
  })

  it('shows what was booked after the balance, each on its own line', async () => {
    const cur = estimateCurrency()
    const { card } = await open({ 'GET /api/v1/estimate': ok(estimate({ standing: { ...cur.standing!, balance: eur('700.00'), balance_from: '2027-01-09', booked_out: eur('40.00'), recorded_payments: eur('20.00') } })) })
    const since = card.getByTestId('booked-since')
    expect(since).toHaveTextContent('Reported by the bank, 2027-01-09700.00')
    expect(since).toHaveTextContent('Booked since, out')
    expect(since).toHaveTextContent('Payments you recorded since')
    expect(since).not.toHaveTextContent('Booked since, in')
  })

  it('says the lower figure when payments leave before the income of the same day', async () => {
    const cur = estimateCurrency()
    await open({ 'GET /api/v1/estimate': ok(estimate({ standing: { ...cur.standing!, payments_first: { date: '2027-01-15', amount: eur('310.00'), about: false } } })) })
    expect(screen.getAllByTestId('payments-first')[0]).toHaveTextContent(/If the payments of a day leave before its income arrives: 310\.00.*on 15 Jan/)
  })

  it.each([
    ['late', { not_counted: 'late', counts_on: null, counted: eur('0.00') }, /Late, not counted/],
    ['not checked', { not_counted: 'not_checked', counts_on: null, counted: eur('0.00') }, /Not checked since/],
    ['without an account', { not_counted: 'no_account', counts_on: null, counted: eur('0.00'), account: null, account_id: null }, /no account/i],
  ] as const)('names an income that is not counted: %s', async (_, over, words) => {
    await open({ 'GET /api/v1/estimate': ok(estimate({ incomes: [estimateIncome(over), salaryB] })) })
    expect(screen.getAllByText(words).length).toBeGreaterThan(0)
  })

  it('shows the lists without a standing when balances may not be read', async () => {
    const cur = estimateCurrency()
    await open({
      'GET /api/v1/me': ok({ ...admin(INCOME_GRANTS.filter((g) => g !== 'connections:read')), reporting: { timezone: 'UTC', currency: 'EUR', today: TODAY } }),
      'GET /api/v1/outlook': ok({ ...estimateOutlook({ balance: null, balance_less_still_due: null, account_count: 0 }), balances: { shown: false, note: '', stale_after_seconds: null } }),
      'GET /api/v1/estimate': ok(estimate({ standing: null, days: cur.days.map((d) => ({ ...d, end: null })), stretches: cur.stretches.map((s) => ({ ...s, after_payments: null, lowest: null })) }, { balances_shown: false })),
    })
    expect(screen.queryByTestId('sum-now')).toBeNull()
    expect(screen.queryByTestId('sum-afterwards')).toBeNull()
    expect(screen.getByTestId('sum-income')).toHaveTextContent(/2.500\.00 EUR/)
  })

  it('keeps the outlook when the estimate fails', async () => {
    installApi(routes({ 'GET /api/v1/estimate': { status: 400, json: { code: 'invalid', message: 'boom', request_id: 'r' } } }))
    renderApp('/outlook')
    expect(await screen.findByText('The estimate is not loaded')).toBeInTheDocument()
    expect(screen.getByTestId('sum-overdue')).toHaveTextContent('30.00 EUR')
  })

  it('keeps the estimate when a recorded income does not come before the last day shown', async () => {
    const none = { ...estimateCurrency(), incomes: [], income: eur('0.00') }
    const routesOf = (items: unknown[]) => routes({ 'GET /api/v1/estimate': ok(estimate(none)), 'GET /api/v1/expected-incomes': ok({ items, next_cursor: null }) })
    installApi(routesOf([income()]))
    const { unmount } = renderApp('/outlook')
    expect(await screen.findByTestId('sum-income')).toHaveTextContent('None is counted until 31 Jan')
    unmount()
    installApi(routesOf([]))
    renderApp('/outlook')
    expect(await screen.findByText('See the days ahead')).toBeInTheDocument()
    expect(screen.queryByTestId('sum-income')).toBeNull()
  })

  it('estimates nothing for a bucket, which has no balance of its own to go on from', async () => {
    const calls = installApi(routes({ 'GET /api/v1/outlook': ok({ ...estimateOutlook(), slice: { bucket: { id: '01JD3Y4C8V9M2Q7W5R6T0XZB01', name: 'Home', archived: false }, commitment_count: 6, account_count: 1, note: '' } }) }))
    renderApp('/outlook?bucket=01JD3Y4C8V9M2Q7W5R6T0XZB01')
    expect(await screen.findByTestId('sum-upcoming')).toBeInTheDocument()
    expect(screen.queryByTestId('sum-afterwards')).toBeNull()
    expect(calls.some((c) => c.path.endsWith('/estimate'))).toBe(false)
  })

  it('says "about" where a figure rests on an income that varies, and not on an exact one', async () => {
    const c = estimateCurrency()
    c.incomes = [estimateIncome({ amount_kind: 'about' }), { ...salaryB, amount_kind: 'exact' }]
    c.stretches[1]!.about = true
    await open({ 'GET /api/v1/estimate': ok(estimate(c)) })
    const [, a, b] = screen.getAllByTestId('stretch').map((x) => [...x.querySelectorAll('dl > div')].map((d) => d.textContent!.replace(/\s+/g, ' ')))
    expect(a![0]).not.toContain('about')
    expect(a![1]).toMatch(/^Comes inabout /)
    expect(b![0]).toMatch(/^From the stretch beforeabout /)
    expect(b![1]).not.toContain('about')
  })

  it('masks every amount in Ghost mode', async () => {
    localStorage.setItem('ledger.ghost', 'on')
    const { card, user } = await open()
    for (const id of ['sum-overdue', 'sum-upcoming', 'sum-income']) await user.click(within(card.getByTestId(id)).getByRole('button'))
    const text = document.body.textContent + [...document.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label')).join(' ')
    expect(text).not.toMatch(/\d[.,]\d{2}(?!\d)/)
  })
})

describe('names of stretches', () => {
  const s = (name: string, date: string, dated = false) => ({ income_id: name, name, scheduled_date: date, date, name_with_date: dated })
  it('carries the date when one payer has more than one salary in the window', () => {
    expect(stretchName([s('Salary A', '2027-01-15')], undefined, '2027-01-31', TODAY)).toBe('From Salary A')
    expect(stretchName([s('Salary A', '2027-01-15', true)], undefined, '2027-01-31', TODAY)).toBe('From Salary A, 15 Jan')
  })
  it('looks into the next month in the last week of this one', () => {
    expect(estimateMonth('2027-01-24')).toBe('2027-01')
    expect(estimateMonth('2027-01-25')).toBe('2027-02')
  })
  it('is named after the salary that came last, and says until when', () => {
    const both = new Set(['inc-a', 'inc-b'])
    const next = [s('Salary A', '2027-01-15')]
    const first = { starts_with: [], to: '2027-01-14' }
    const came = (...days: Parameters<typeof lastArrived>[0]) => groupName(first, next, TODAY, lastArrived(days, both, 'EUR', TODAY))
    const a = { ...cameB(), income_id: 'inc-a', name: 'Salary A' }
    expect(came()).toEqual({ title: 'Until Salary A', until: null })
    expect(came(cameB())).toEqual({ title: 'From Salary B, 29 Dec', until: 'until Salary A, 15 Jan' })
    expect(came(cameB(), a).title).toBe('From Salary B and Salary A, 29 Dec')
    expect(came(cameB(), { ...a, expected_date: '2026-12-30' }).title).toBe('From Salary B, 29 Dec and Salary A, 30 Dec')
    expect(groupName({ starts_with: [], to: '2027-01-31' }, undefined, TODAY, lastArrived([cameB()], both, 'EUR', TODAY)).until).toBe('until 31 Jan')
    // Not by one that starts no stretch, is in another currency, came only in part or came long ago.
    expect(lastArrived([cameB()], new Set(['inc-a']), 'EUR', TODAY)).toEqual([])
    expect(lastArrived([cameB()], both, 'SEK', TODAY)).toEqual([])
    expect(lastArrived([{ ...cameB(), state: 'expected' }], both, 'EUR', TODAY)).toEqual([])
    expect(lastArrived([cameB()], both, 'EUR', '2027-06-01')).toEqual([])
  })
  it('names a month once', () => expect(rangeStart('2027-01-01', '2027-01-14', TODAY)).toBe('1'))
  it('writes a stretch of one day as that day', () => {
    const text = (from: string, to: string) => render(<StretchDays from={from} to={to} asOf={TODAY} />).container.textContent
    expect(text('2027-01-31', '2027-01-31')).toBe('31 Jan')
    expect(text('2027-01-01', '2027-01-14')).toBe('1 to 14 Jan')
    expect(text('2027-01-31', '2027-02-13')).toBe('31 Jan to 13 Feb')
  })
})

/** The example after Broadband moved to Salary B. */
const moved = (): Estimate => {
  const e = estimate()
  e.currencies[0]!.stretches[1]!.after_payments = eur('770.00')
  e.currencies[0]!.stretches[1]!.payments = eur('850.00')
  return e
}

describe('which salary pays it', () => {
  it('gives the stretches a choice moves and the lowest point it leaves', () => {
    expect(moves(estimate().currencies[0]!, moved().currencies[0]!, TODAY).map((m) => [m.from, m.to])).toEqual([['735.00', '770.00'], ['520.00', '520.00']])
  })

  const sheet = async (name: string, over: Record<string, Handler>) => {
    const env = await open(over)
    await env.user.click(within(env.card.getByTestId('sum-upcoming')).getByRole('button'))
    await env.user.click(env.card.getByRole('button', { name: new RegExp('^(Paid from|By its date).*\\(' + name) }))
    return { ...env, dialog: within(await screen.findByRole('dialog', { name: 'Which salary pays this?' })) }
  }
  const once = (over: Partial<PaidFrom> = {}): PaidFrom => ({ scope: 'once', income_id: 'inc-b', income_name: 'Salary B', pick: null, scheduled_date: '2027-01-29', ...over })
  const every: PaidFrom = { scope: 'every_time', income_id: 'inc-b', income_name: 'Salary B', pick: 'after', scheduled_date: null }
  /** Broadband, with a salary somebody chose. */
  const chosen = (paid_from: PaidFrom) => {
    const e = estimate()
    e.currencies[0]!.stretches[1]!.items[1] = payment('net', { paid_from, salary_date: '2027-01-29' })
    return ok(e)
  }
  const sent = (calls: ReturnType<typeof installApi>) => calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.path.replace('/api/v1/', ''), c.body])

  it('once: shows what changes before it is saved, sends the day, and Undo takes it back', async () => {
    const { calls, dialog, user } = await sheet('Broadband', {
      'GET /api/v1/estimate': (r) => ok(r.query.has('try_occurrence') ? moved() : estimate()),
      'PUT /api/v1/occurrences/o-net/paid-from': ok(once()),
      'DELETE /api/v1/occurrences/o-net/paid-from': none(),
    })
    expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
    await user.click(dialog.getByRole('radio', { name: /^Salary B/ }))
    expect(dialog.getByTestId('salary-after-due')).toHaveTextContent('Due 25 Jan, before this salary comes. The payment still counts on 25 Jan. Only its group changes.')
    await waitFor(() => expect(dialog.getByTestId('what-changes')).toHaveTextContent(/735\.00 to 770\.00/))
    expect(dialog.getByTestId('what-changes')).toHaveTextContent('520.00 EUR, the same')
    expect(dialog.getByTestId('what-changes')).toHaveTextContent('Estimate')
    const tried = calls.filter((c) => c.path.endsWith('/estimate')).at(-1)!.query
    expect(Object.fromEntries([...tried].filter(([k]) => k.startsWith('try_')))).toEqual({ try_occurrence: 'o-net', try_income: 'inc-b', try_day: '2027-01-29' })
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await user.click(await screen.findByRole('button', { name: /^Undo/ }))
    await waitFor(() => expect(sent(calls)).toEqual([['PUT', 'occurrences/o-net/paid-from', { income_id: 'inc-b', scheduled_date: '2027-01-29' }], ['DELETE', 'occurrences/o-net/paid-from', undefined]]))
  })

  it('every time: sends which of the salaries around the due date it is', async () => {
    const { calls, dialog, user } = await sheet('Broadband', { 'PUT /api/v1/commitments/c-net/paid-from': ok(every) })
    await user.click(dialog.getByRole('radio', { name: /^Salary B/ }))
    await user.click(dialog.getByRole('button', { name: 'Every time' }))
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(sent(calls)).toEqual([['PUT', 'commitments/c-net/paid-from', { income_id: 'inc-b', pick: 'after' }]]))
  })

  it('takes a choice for every time back, or sets it aside for one payment', async () => {
    const { calls, dialog, user } = await sheet('Broadband', { 'GET /api/v1/estimate': chosen(every), 'DELETE /api/v1/commitments/c-net/paid-from': none(), 'PUT /api/v1/occurrences/o-net/paid-from': ok(once({ income_id: null })) })
    expect(dialog.getByRole('radio', { name: /^Salary B/ })).toBeChecked()
    expect(dialog.getByRole('button', { name: 'Every time' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(dialog.getByRole('radio', { name: /^By its due date/ }))
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(sent(calls)).toEqual([['DELETE', 'commitments/c-net/paid-from', undefined]]))
  })

  /** Broadband paid every time from the last Salary B before it, which has come. */
  const last: PaidFrom = { scope: 'every_time', income_id: 'inc-b', income_name: 'Salary B', pick: 'on_or_before', scheduled_date: null }
  const fromB = () => {
    const e = estimate()
    const c = e.currencies[0]!
    c.stretches[1]!.items = c.stretches[1]!.items.filter((p) => p.commitment_id !== 'c-net')
    c.stretches[0]!.items.push(payment('net', { paid_from: last, placed_by: 'commitment', salary_date: '2026-12-29' }))
    return ok(e)
  }
  const NET = 'commitments/c-net/paid-from'

  it('every time from a salary that has come: shown as chosen, cleared, and Undo puts it back', async () => {
    const { calls, dialog, user } = await sheet('Broadband', { ...afterB(), 'GET /api/v1/estimate': fromB(), ['DELETE /api/v1/' + NET]: none(), ['PUT /api/v1/' + NET]: ok(last) })
    const radios = dialog.getAllByRole('radio')
    expect(radios.map((r) => r.closest('label')!.textContent)).toEqual([expect.stringMatching(/^By its due date/), expect.stringMatching(/^Salary B, 29 Dec arrived 30 Dec/), expect.stringMatching(/^Salary A, 15 Jan/), expect.stringMatching(/^Salary B, 29 Jan/)])
    expect(radios[1]).toBeChecked()
    expect(dialog.getByRole('button', { name: 'Every time' })).toHaveAttribute('aria-pressed', 'true')
    expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
    await user.click(radios[0]!)
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await user.click(await screen.findByRole('button', { name: /^Undo/ }))
    await waitFor(() => expect(sent(calls)).toEqual([['DELETE', NET, undefined], ['PUT', NET, { income_id: 'inc-b', pick: 'on_or_before' }]]))
  })

  it('every time from a salary that has come: changed to another, and Undo puts it back', async () => {
    const { calls, dialog, user } = await sheet('Broadband', { ...afterB(), 'GET /api/v1/estimate': fromB(), ['PUT /api/v1/' + NET]: ok(last) })
    await user.click(dialog.getByRole('radio', { name: /^Salary A/ }))
    expect(dialog.queryByTestId('salary-after-due')).toBeNull()
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await user.click(await screen.findByRole('button', { name: /^Undo/ }))
    await waitFor(() => expect(sent(calls)).toEqual([['PUT', NET, { income_id: 'inc-a', pick: 'on_or_before' }], ['PUT', NET, { income_id: 'inc-b', pick: 'on_or_before' }]]))
  })

  it('chooses a salary that has come, for every time and for this time', async () => {
    const { calls, dialog, user } = await sheet('Broadband', { ...afterB(), ['PUT /api/v1/' + NET]: ok(last) })
    await user.click(dialog.getByRole('radio', { name: /^Salary B, 29 Dec/ }))
    expect(dialog.queryByTestId('salary-after-due')).toBeNull()
    await waitFor(() => expect(calls.some((c) => c.query.get('try_day') === '2026-12-29')).toBe(true))
    await user.click(dialog.getByRole('button', { name: 'Every time' }))
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(sent(calls)).toEqual([['PUT', NET, { income_id: 'inc-b', pick: 'on_or_before' }]]))
  })

  it('still shows a stored choice that no day fits, so that it can be taken back', async () => {
    const { calls, dialog, user } = await sheet('Broadband', { ...incomeRoutes([{ ...cameB(), state: 'skipped', decision: 'skipped' }]), 'GET /api/v1/estimate': fromB(), ['DELETE /api/v1/' + NET]: none() })
    expect(dialog.getByRole('radio', { name: /^Salary B.*no day of it fits/ })).toBeChecked()
    expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
    await user.click(dialog.getByRole('radio', { name: /^By its due date/ }))
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(sent(calls)).toEqual([['DELETE', NET, undefined]]))
  })

  it('says a refused save and keeps the choice', async () => {
    const { dialog, user } = await sheet('Broadband', { 'PUT /api/v1/occurrences/o-net/paid-from': { status: 422, json: { code: 'validation_failed', message: 'This salary ended.', request_id: 'r' } } })
    await user.click(dialog.getByRole('radio', { name: /^Salary B/ }))
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    expect(await dialog.findByText(/Not saved: This salary ended\./)).toBeInTheDocument()
    expect(dialog.getByRole('radio', { name: /^Salary B/ })).toBeChecked()
  })

  it('can still be saved when what changes cannot be worked out', async () => {
    const { dialog, user } = await sheet('Broadband', { 'GET /api/v1/estimate': (r) => (r.query.has('try_occurrence') ? { status: 400, json: { code: 'invalid', message: 'x', request_id: 'r' } } : ok(estimate())) })
    await user.click(dialog.getByRole('radio', { name: /^Salary B/ }))
    expect(await dialog.findByText(/could not be worked out just now/)).toBeInTheDocument()
    expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled()
  })
})

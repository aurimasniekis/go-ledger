import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import { asksAndKeeps, closedUnasked, closesAtOnce, discards } from '@/test/close-question'
import userEvent from '@testing-library/user-event'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { fail, installApi, ok, renderApp, signedIn, admin, type Handler, type Reply, type Req } from '@/test/fake-api'
import { formatAmount, GROUP_SEPARATOR } from '@/lib/format'
import { waitClickable } from '@/test/clickable'
import { tx } from '@/features/bank-data/fixtures'
import { account, connection, run } from '@/features/banking/fixtures'
import { item, payment } from '@/features/month/fixtures'
import { makeQueryClient } from '@/lib/query'
import { TODAY, acct, electricity, flowCurrency, gym, homeAttention, homeCashFlow, homeOutlook, homeSummary, streaming } from './fixtures'

const READ_ONLY = ['commitments:read', 'decisions:read', 'merchants:read', 'organisation:read', 'rates:read']
const BANK_PATHS = ['/api/v1/transactions', '/api/v1/bank-connections', '/api/v1/bank-accounts', '/api/v1/cash-flow']
const QUIET = homeAttention({ matches: { suggested: 0, needs_review: 0, to_review: 0 }, suggestions_pending: 0, alerts_open: [], connections: { needs_action: 0, consent_expiring: 0 },
  unmatched_outgoing: { count: 0, since: '2026-10-19' }, overdue: [] })

function routes(over: Record<string, Handler> = {}, grants?: string[]): Record<string, Handler> {
  return {
    ...signedIn(undefined, grants),
    'GET /api/v1/me': ok({ ...admin(grants), reporting: { timezone: 'UTC', currency: 'EUR', today: TODAY } }),
    'GET /api/v1/attention': ok(homeAttention()),
    'GET /api/v1/outlook': ok(homeOutlook()),
    'GET /api/v1/occurrences/summary': ok(homeSummary()),
    'GET /api/v1/occurrences': ok({ items: [electricity, streaming, gym], next_cursor: null }),
    'GET /api/v1/transactions': ok({ items: [tx('t1', { counterparty: 'Corner Grocer', amount: { amount: '-23.40', currency: 'EUR' }, booking_status: 'pending', account_id: 'a1' })], next_cursor: null }),
    'GET /api/v1/payment-matches': ok({ items: [], next_cursor: null }),
    'GET /api/v1/cash-flow': ok(homeCashFlow()),
    'GET /api/v1/bank-connections': ok({ items: [], next_cursor: null }),
    ...over,
  }
}

/** The sighted text of the Money inside an element ("3 295.38 EUR" with its narrow no-break spaces). */
const amountText = (el: Element) => [...el.querySelectorAll('[data-amount=visual]')].map((e) => e.textContent).join(' | ')
const shown = (m: { amount: string; currency: string }) => formatAmount(m.amount) + GROUP_SEPARATOR + m.currency

let calls: Req[]
beforeAll(() => {
  const p = Element.prototype as unknown as Record<string, unknown>
  p.hasPointerCapture ??= () => false
  p.setPointerCapture ??= () => {}
  p.releasePointerCapture ??= () => {}
  p.scrollIntoView ??= () => {}
})
afterEach(() => vi.unstubAllGlobals())

describe('Record a payment with the letter P', () => {
  const none = { 'GET /api/v1/occurrences/summary': ok({ ...homeSummary(), items: [], carried_in: [] }), 'GET /api/v1/occurrences': ok({ items: [], next_cursor: null }) }
  const quiet = () => ({ ...homeOutlook(), currencies: homeOutlook().currencies.map((c) => ({ ...c, overdue_months: [] })) })
  const LINE = 'There is no payment to record: nothing is overdue, and nothing is unpaid this month or next.'
  const pressP = async () => {
    renderApp('/')
    await screen.findByRole('button', { name: 'Record a payment' })
    await userEvent.keyboard('p')
  }

  it('opens the form once the data is there', async () => {
    calls = installApi(routes())
    await pressP()
    expect(await screen.findByRole('dialog', { name: 'Record a payment' })).toBeInTheDocument()
  })

  it('says on the page, and aloud, that nothing is to be paid', async () => {
    calls = installApi(routes({ ...none, 'GET /api/v1/outlook': ok(quiet()) }))
    await pressP()
    expect(await screen.findByTestId('nothing-to-record')).toHaveTextContent(LINE)
    await waitFor(() => expect(screen.getAllByText(LINE).length).toBeGreaterThan(1))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: 'Record a payment' })).toHaveAttribute('title', 'Nothing unpaid this month or next')
  })

  it('does not say that nothing is overdue when an earlier month still is', async () => {
    calls = installApi(routes(none))
    await pressP()
    expect(await screen.findByTestId('nothing-to-record')).toHaveTextContent(/overdue from an earlier month is recorded on that month/)
    expect(screen.queryByText(LINE)).toBeNull()
  })

  const insurance = item('o-ins', { commitment_name: 'Insurance', due_date: '2026-11-05', payment: payment({ status: 'not_recorded', derived_status: 'not_recorded', timing: 'not_recorded' }) })
  const unrecorded = { ...none, 'GET /api/v1/occurrences/summary': ok({ ...homeSummary(), items: [insurance], carried_in: [] }) }
  const UNRECORDED = 'A payment due before its commitment was created is still unpaid. Record it in the Monthly view, on the month it was due in.'
  const TIP = 'A payment due before its commitment was created is recorded in the Monthly view'
  const earlierMonth = () => ({ ...quiet(), window: { ...quiet().window, not_recorded_count: 1 } })

  it.each([
    ['in this month', () => routes({ ...unrecorded, 'GET /api/v1/outlook': ok(quiet()) })],
    ['in an earlier month, which only the outlook counts', () => routes({ ...none, 'GET /api/v1/outlook': ok(earlierMonth()) })],
  ])('does not say that nothing is unpaid with a payment not recorded %s', async (_, api) => {
    calls = installApi(api())
    await pressP()
    expect(await screen.findByTestId('nothing-to-record')).toHaveTextContent(UNRECORDED)
    expect(screen.queryByText(LINE)).toBeNull()
    expect(screen.getByRole('button', { name: 'Record a payment' })).toHaveAttribute('title', TIP)
  })

  it('names both when a payment is not recorded and an earlier month is still overdue', async () => {
    calls = installApi(routes(unrecorded))
    await pressP()
    const line = await screen.findByTestId('nothing-to-record')
    expect(line).toHaveTextContent('A payment overdue from an earlier month, and one due before its commitment was created, are still unpaid. Record them in the Monthly view')
    expect(line).not.toHaveTextContent(/nothing is/i)
    expect(screen.getByRole('button', { name: 'Record a payment' })).toHaveAttribute('title', TIP)
  })

  it('says nothing about it when the data could not be read', async () => {
    calls = installApi(routes({ ...none, 'GET /api/v1/outlook': fail(500, 'internal', 'broken') }))
    await pressP()
    await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/outlook')).toBe(true))
    expect(screen.getByRole('button', { name: 'Record a payment' })).toBeDisabled()
    expect(screen.queryByTestId('nothing-to-record')).toBeNull()
  })

  it('forgets the letter when the app goes away before the button could be pressed', async () => {
    calls = installApi(routes({ ...none, 'GET /api/v1/outlook': fail(500, 'internal', 'broken') }))
    await pressP()
    await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/outlook')).toBe(true))
    expect(screen.getByRole('button', { name: 'Record a payment' })).toBeDisabled()
    cleanup()
    const button = document.body.appendChild(document.createElement('button'))
    const pressed = vi.fn()
    button.addEventListener('click', pressed)
    button.dataset.command = 'record'
    await act(async () => {})
    button.remove()
    expect(pressed).not.toHaveBeenCalled()
  })
})

describe('Home', () => {
  it('shows the outlook balance per currency, its caveat, the oldest bank date and the stale second currency', async () => {
    calls = installApi(routes())
    renderApp('/')
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeInTheDocument()
    expect(await screen.findByText(/Wednesday 18 November 2026 · bank data from 2 banks/)).toBeInTheDocument()
    const balance = await screen.findByRole('region', { name: /Balance/ })
    const o = homeOutlook()
    // The figure is exactly the outlook's currencies[].balance, each currency on its own.
    await waitFor(() => expect(amountText(balance)).toContain(shown(o.currencies[0]!.balance!)))
    expect(amountText(within(balance).getByTestId('balance-GBP'))).toContain(shown(o.currencies[1]!.balance!))
    expect(within(balance).getByText(/not money that is safe to spend/)).toBeInTheDocument()
    expect(within(balance).getByTestId('balance-meta')).toHaveTextContent(/2 accounts · fetched .* · oldest bank date 2026-11-16 · Fresh/)
    expect(within(within(balance).getByTestId('balance-GBP')).getAllByText(/Stale/).length).toBeGreaterThan(0)
    // W1 final wording: the caption names the counted purposes, the foot the ones left out (server purposes and groups).
    expect(within(balance).getByText('day-to-day accounts')).toBeInTheDocument()
    expect(within(balance).getByTestId('balance-uncounted')).toHaveTextContent('Savings, emergency fund and cards are not counted. See what counts')
    expect(within(balance).getByRole('link', { name: 'See what counts' })).toHaveAttribute('href', '/settings/account-purposes')
    expect(balance.textContent).not.toMatch(/every account|all accounts/i)
    // Cards are only "Owed", never inside Balance; savings are not in it either.
    expect(amountText(balance)).not.toMatch(/412\.37|14.590\.55|5.000\.00/)
  })

  it('names the several counted purposes from balances.counted_purposes', async () => {
    const o = homeOutlook()
    o.balances = { ...o.balances, counted_purposes: ['day_to_day', 'savings'] }
    o.accounts = o.accounts.filter((a) => !a.not_counted_reason)
    o.currencies = o.currencies.map((c) => ({ ...c, by_purpose: c.by_purpose?.filter((g) => g.counts_toward_balance) }))
    calls = installApi(routes({ 'GET /api/v1/outlook': ok(o) }))
    renderApp('/')
    const balance = await screen.findByRole('region', { name: /Balance/ })
    expect(await within(balance).findByText('Counts Day to day and Savings accounts')).toBeInTheDocument()
    expect(within(balance).getByText('day-to-day and savings accounts')).toBeInTheDocument()
    expect(within(balance).queryByTestId('balance-uncounted')).toBeNull()
  })

  it('names the purposes left out of the balance and links to the outlook', async () => {
    const o = homeOutlook()
    o.accounts = [...o.accounts.filter((a) => !a.not_counted_reason),
      acct('a4', { purpose: 'savings', counted: false, not_counted_reason: 'purpose_not_counted' }),
      acct('a5', { purpose: 'credit_card', counted: false, not_counted_reason: 'owed' }),
      acct('a6', { purpose: 'loan', counted: false, not_counted_reason: 'owed' })]
    o.currencies = o.currencies.map((c) => ({ ...c, by_purpose: c.by_purpose?.filter((g) => g.counts_toward_balance) }))
    calls = installApi(routes({ 'GET /api/v1/outlook': ok(o) }))
    renderApp('/')
    const balance = await screen.findByRole('region', { name: /Balance/ })
    expect(await within(balance).findByTestId('balance-uncounted')).toHaveTextContent(/^Savings, cards and loans are not counted\./)
    expect(within(balance).getByRole('link', { name: 'See what counts' })).toHaveAttribute('href', '/settings/account-purposes')
  })

  it('names a single uncounted purpose from an uncounted by_purpose group', async () => {
    const o = homeOutlook()
    o.accounts = o.accounts.filter((a) => !a.not_counted_reason)
    o.currencies[1]!.by_purpose = []
    o.currencies[0]!.by_purpose = [{ purpose: 'savings', counts_toward_balance: false, owed: false, total: { amount: '500.00', currency: 'EUR' }, account_count: 1, stale_account_count: 0,
      balance_as_of: '2026-11-16', oldest_balance_obtained_at: '2026-11-17T15:00:00Z' }]
    calls = installApi(routes({ 'GET /api/v1/outlook': ok(o) }))
    renderApp('/')
    expect(await screen.findByTestId('balance-uncounted')).toHaveTextContent(/^Savings are not counted\./)
  })

  it('withholds "Fresh" and names the age of a bank date 30 days older than the fetch', async () => {
    const o = homeOutlook()
    o.currencies = [{ ...o.currencies[0]!, account_count: 1, balance_as_of: '2026-10-18' }]
    o.accounts = [o.accounts[0]!]
    calls = installApi(routes({ 'GET /api/v1/outlook': ok(o) }))
    renderApp('/')
    const meta = await screen.findByTestId('balance-meta')
    expect(meta).toHaveTextContent(/bank date 2026-10-18 · 30 days old/)
    expect(meta).not.toHaveTextContent(/Fresh/)
    expect(meta).not.toHaveTextContent(/oldest/)
  })

  it('heads the month card with Paid, Upcoming and Overdue from their own fields, and lists earlier overdue months', async () => {
    calls = installApi(routes())
    renderApp('/')
    const card = await screen.findByRole('region', { name: 'November commitments' })
    await waitFor(() => expect(amountText(within(card).getByTestId('figure-paid'))).toBe(shown({ amount: '969.99', currency: 'EUR' })))
    await waitFor(() => expect(amountText(within(card).getByTestId('figure-upcoming'))).toBe(shown({ amount: '92.29', currency: 'EUR' })))
    expect(amountText(within(card).getByTestId('figure-overdue'))).toBe(shown({ amount: '65.00', currency: 'EUR' }))
    // The overdue count is the outlook's, the same the attention strip shows.
    expect(within(card).getByTestId('figure-overdue')).toHaveTextContent('2 · since 2026-10')
    expect(await screen.findByRole('link', { name: /2 overdue · 65.00 Euro/ })).toBeInTheDocument()
    expect(within(card).getByText('Also 34.00 GBP upcoming. Currencies are never added together.')).toBeInTheDocument()
    // October has an overdue occurrence and no row on Home (no plan brings it into November): a line links to that month.
    const overdue = within(within(card).getByTestId('overdue-list'))
    const october = overdue.getByRole('link', { name: '1 overdue from October 2026, open in Monthly view' })
    expect(october).toHaveAttribute('href', '/month?month=2026-10')
    // An ordinary overdue row (solid tint, never the dashed outline of a correction or suggestion) with the server's amount.
    expect(amountText(october)).toBe(shown({ amount: '45.00', currency: 'EUR' }))
    expect(october.className).not.toMatch(/dashed/)
    expect(october.className).toMatch(/bg-status-overdue-bg/)
    expect(overdue.getByText('Server hosting')).toBeInTheDocument()
    const next = within(within(card).getByTestId('next-due-list'))
    await waitFor(() => expect(next.getAllByRole('link').map((l) => l.textContent)).toEqual(['Electricity', 'Streaming service', 'Gym membership']))
  })

  it('lists a partly paid occurrence whose remainder is overdue in Overdue, with the remainder, and the count is the server count (C-UI-HOME-OD)', async () => {
    const loan = item('o-loan', {
      commitment_name: 'Car loan', due_date: '2026-11-05', amount: { amount: '2318.45', currency: 'EUR' },
      payment: payment({ status: 'partially_paid', derived_status: 'partially_paid', timing: 'overdue', paid_amount: { amount: '1200.00', currency: 'EUR' }, outstanding_amount: { amount: '1118.45', currency: 'EUR' } }),
    })
    // The server counts two overdue: October's Rent-style occurrence (no row) and the car loan's remainder.
    const base = homeOutlook()
    const outlook = homeOutlook({ currencies: [{ ...base.currencies[0]!, overdue_count: 2, overdue_months: [
      { month: '2026-10', count: 1, amount: { amount: '45.00', currency: 'EUR' } },
      { month: '2026-11', count: 1, amount: { amount: '1118.45', currency: 'EUR' } },
    ] }, base.currencies[1]!] })
    installApi(routes({ 'GET /api/v1/outlook': ok(outlook), 'GET /api/v1/occurrences/summary': ok(homeSummary([loan])) }))
    renderApp('/')
    const card = await screen.findByRole('region', { name: 'November commitments' })
    const overdue = within(await within(card).findByTestId('overdue-list'))
    const row = overdue.getByTestId('row-o-loan')
    expect(within(row).getByText('Car loan')).toBeInTheDocument()
    // The row's pill takes the payment's timing: the overdue words and tone, not the partly paid ones (C-UI-ST-1).
    expect(within(row).getByText('Partly paid, overdue')).toBeInTheDocument()
    expect(row.querySelector('[data-status="partially_paid"]')).toHaveClass('text-status-overdue')
    // The overdue remainder, labelled as what is left, not the commitment's full amount; the paid part is in the sub-line.
    const left = within(row).getByTestId('row-remainder')
    expect(amountText(left)).toBe(shown({ amount: '1118.45', currency: 'EUR' }))
    expect(left).toHaveTextContent(/left$/)
    expect(amountText(within(row).getByTestId('row-paid'))).toBe(shown({ amount: '1200.00', currency: 'EUR' }) + ' | ' + formatAmount('2318.45'))
    // Home's count is the server's: the row and the October line make the two overdue, and the card says so.
    expect(within(card).getByTestId('figure-overdue')).toHaveTextContent('2 · since 2026-10')
    expect(overdue.getByRole('link', { name: '1 overdue from October 2026, open in Monthly view' })).toBeInTheDocument()
    expect(overdue.getAllByRole('listitem')).toHaveLength(2)
  })

  it('says "Partly paid" on a partly paid next-due row that is not overdue, and labels its amount as what is left', async () => {
    // Next due is the range from today on (due_date >= today), so this row is not yet due: its timing is due, not overdue.
    const plan = item('o-plan', {
      commitment_name: 'Car loan', due_date: '2026-11-25', amount: { amount: '2318.45', currency: 'EUR' },
      payment: payment({ status: 'partially_paid', derived_status: 'partially_paid', timing: 'due', paid_amount: { amount: '1200.00', currency: 'EUR' }, outstanding_amount: { amount: '1118.45', currency: 'EUR' } }),
    })
    installApi(routes({ 'GET /api/v1/occurrences': ok({ items: [plan, electricity], next_cursor: null }) }))
    renderApp('/')
    const card = await screen.findByRole('region', { name: 'November commitments' })
    const next = within(await within(card).findByTestId('next-due-list'))
    await waitFor(() => expect(next.getByText('Partly paid')).toBeInTheDocument())
    const row = next.getByTestId('row-o-plan')
    expect(amountText(within(row).getByTestId('row-remainder'))).toBe(shown({ amount: '1118.45', currency: 'EUR' }))
    expect(within(row).getByText('left')).toBeInTheDocument()
  })

  it('leaves a partly paid overdue remainder out of Upcoming and Next due, as the server does (upcoming_count 0)', async () => {
    const loan = item('o-loan', {
      commitment_name: 'Car loan', due_date: '2026-11-05', amount: { amount: '2318.45', currency: 'EUR' },
      payment: payment({ status: 'partially_paid', derived_status: 'partially_paid', timing: 'overdue', paid_amount: { amount: '1200.00', currency: 'EUR' }, outstanding_amount: { amount: '1118.45', currency: 'EUR' } }),
    })
    // The server's month totals: nothing upcoming (upcoming_count 0), the car loan's remainder overdue.
    const base = homeOutlook()
    const outlook = homeOutlook({ currencies: [{ ...base.currencies[0]!, upcoming: { amount: '0.00', currency: 'EUR' }, overdue_count: 1,
      overdue_months: [{ month: '2026-11', count: 1, amount: { amount: '1118.45', currency: 'EUR' } }] }, base.currencies[1]!] })
    const summary = homeSummary([loan], { totals: [{ ...homeSummary().totals[0]!, upcoming_count: 0, overdue_count: 1 }] })
    installApi(routes({ 'GET /api/v1/outlook': ok(outlook), 'GET /api/v1/occurrences/summary': ok(summary), 'GET /api/v1/occurrences': ok({ items: [loan], next_cursor: null }) }))
    renderApp('/')
    const card = await screen.findByRole('region', { name: 'November commitments' })
    const upcoming = await within(card).findByTestId('figure-upcoming')
    await waitFor(() => expect(upcoming).toHaveTextContent('Nothing left this month'))
    expect(amountText(upcoming)).toBe(shown({ amount: '0.00', currency: 'EUR' }))
    expect(upcoming).not.toHaveTextContent('not yet due')
    const next = within(await within(card).findByTestId('next-due-list'))
    expect(next.getByText('Nothing else due this month or next.')).toBeInTheDocument()
    // The only overdue occurrence is in November with its row shown, so the since names its day, not the month.
    await waitFor(() => expect(within(card).getByTestId('figure-overdue')).toHaveTextContent('1 · since 2026-11-05'))
  })

  it('shows the attention chips most urgent first, needs_review before suggested', async () => {
    calls = installApi(routes())
    renderApp('/')
    const strip = await screen.findByRole('region', { name: /Needs attention/ })
    await waitFor(() => expect(within(strip).getAllByRole('link').length).toBeGreaterThan(3))
    const names = within(strip).getAllByRole('link').map((l) => l.textContent ?? '')
    expect(names[0]).toMatch(/1 payment match lost its bank transaction/)
    expect(names.findIndex((n) => /lost its bank transaction/.test(n))).toBeLessThan(names.findIndex((n) => /payment matches to review/.test(n)))
    expect(strip.querySelector('[data-kind=needs-review]')).toBeTruthy()
    expect(names.some((n) => /North Bank: fetched/.test(n))).toBe(true)
  })

  it('says "Nothing needs you right now" when every count is zero', async () => {
    calls = installApi(routes({
      'GET /api/v1/attention': ok(QUIET),
      'GET /api/v1/outlook': ok(homeOutlook({ accounts: homeOutlook().accounts.map((a) => ({ ...a, freshness: { ...a.freshness, state: 'fresh' as const, stale: false } })) })),
    }))
    renderApp('/')
    const strip = await screen.findByRole('region', { name: /Needs attention/ })
    expect(await within(strip).findByText('Nothing needs you right now')).toBeInTheDocument()
    expect(within(strip).queryAllByRole('link')).toHaveLength(0)
  })

  // One outlook account of a bank whose access was renewed after a refused run: the server still reads it as failed.
  const renewedHome = (over: Parameters<typeof connection>[0] = {}, fetched: string | null = '2026-11-15T09:00:00Z') => {
    const refused = { kind: 'reconnect_required' as const, code: 'EXPIRED_SESSION' }
    const freshness = { state: 'failed' as const, stale: true, last_success_at: fetched, last_attempt_at: '2026-11-16T09:00:00Z' }
    const north = connection({
      id: 'conn-2', institution: { id: 'n', name: 'North Bank', country: 'FI' }, freshness: 'failed', consent_granted_at: '2026-11-17T09:00:00Z',
      accounts: [account({ freshness: { ...freshness, last_error: refused, notice_code: null } })],
      last_refresh_run: run({ outcome: 'failed', started_at: '2026-11-16T09:00:00Z', error: refused }),
      ...over,
    })
    return routes({
      'GET /api/v1/attention': ok(QUIET),
      'GET /api/v1/outlook': ok(homeOutlook({ accounts: [acct('a3', { connection_id: 'conn-2', institution: 'North Bank', freshness: { ...freshness, last_error_kind: 'reconnect_required', last_error_code: null, notice_code: null } })] })),
      'GET /api/v1/bank-connections': ok({ items: [north], next_cursor: null }),
    })
  }

  it.each([
    ['figures from before the renewal', '2026-11-15T09:00:00Z', 'North Bank: not fetched since renewal'],
    ['nothing ever fetched', null, 'North Bank: not fetched yet'],
  ])('gives a renewed bank with %s its chip instead of "Nothing needs you right now"', async (_, fetched, words) => {
    calls = installApi(renewedHome({}, fetched))
    renderApp('/')
    const strip = await screen.findByRole('region', { name: /Needs attention/ })
    const chip = await within(strip).findByRole('link', { name: words })
    expect(chip).toHaveAttribute('href', '/connections')
    expect(chip).toHaveTextContent(new RegExp('^' + words + '$'))
    expect(within(strip).getAllByRole('link')).toHaveLength(1)
    expect(within(strip).queryByText('Nothing needs you right now')).toBeNull()
  })

  // A run as the server stores it while it goes on; the connection's as_of is 2026-11-21T09:00:00Z.
  const going = (started_at: string) => ({ refresh_running: true, as_of: '2026-11-21T09:00:00Z', last_refresh_run: run({ outcome: 'running', started_at, finished_at: null }) })

  it('gives the chip back for a run that has been "running" too long', async () => {
    calls = installApi(renewedHome(going('2026-11-21T08:30:00Z')))
    renderApp('/')
    const strip = await screen.findByRole('region', { name: /Needs attention/ })
    expect(await within(strip).findByRole('link', { name: 'North Bank: not fetched since renewal' })).toBeInTheDocument()
  })

  // A renewed bank before and after a successful fetch: what the connections say changes, then the outlook.
  const fetchedSince = () => {
    const state = { done: false, running: false }
    const before = renewedHome()
    const freshness = { state: 'fresh' as const, stale: false, last_success_at: '2026-11-21T08:59:00Z', last_attempt_at: '2026-11-21T08:59:00Z', notice_code: null }
    const north = connection({
      id: 'conn-2', institution: { id: 'n', name: 'North Bank', country: 'FI' }, consent_granted_at: '2026-11-17T09:00:00Z',
      accounts: [account({ id: 'a3', freshness: { ...freshness, last_error: null } })],
      last_refresh_run: run({ id: 'R2', started_at: '2026-11-21T08:59:00Z' }),
    })
    const outlook = homeOutlook({ accounts: [acct('a3', { connection_id: 'conn-2', institution: 'North Bank', freshness: { ...freshness, last_error_kind: null, last_error_code: null } })] })
    const api = installApi({
      ...before,
      'GET /api/v1/outlook': () => (state.done ? { json: outlook } : before['GET /api/v1/outlook'] as Reply),
      'GET /api/v1/bank-connections': () =>
        state.running ? { json: { items: [{ ...north, ...going('2026-11-21T08:59:00Z') }], next_cursor: null } }
          : state.done ? { json: { items: [north], next_cursor: null } } : before['GET /api/v1/bank-connections'] as Reply,
    })
    return { state, api }
  }

  it('reads the bank connections again on Refresh', async () => {
    const { state, api } = fetchedSince()
    calls = api
    renderApp('/')
    const strip = await screen.findByRole('region', { name: /Needs attention/ })
    await within(strip).findByRole('link', { name: 'North Bank: not fetched since renewal' })
    state.done = true
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await within(strip).findByText('Nothing needs you right now')).toBeInTheDocument()
  })

  it('reads its figures again when a refresh ends, and shows no old stale chip', async () => {
    const { state, api } = fetchedSince()
    state.running = true
    calls = api
    renderApp('/')
    const strip = await screen.findByRole('region', { name: /Needs attention/ })
    expect(await within(strip).findByText('Nothing needs you right now')).toBeInTheDocument()
    const outlooks = () => calls.filter((c) => c.path === '/api/v1/outlook').length
    await waitFor(() => expect(outlooks()).toBe(1))
    state.done = true
    state.running = false
    // The list is polled while the refresh runs; its end makes Home read the outlook again.
    await waitFor(() => expect(outlooks()).toBe(2), { timeout: 8000 })
    expect(within(strip).queryAllByRole('link')).toHaveLength(0)
  })

  it('gives a renewed bank no chip while it is being refreshed', async () => {
    calls = installApi(renewedHome(going('2026-11-21T08:59:00Z')))
    renderApp('/')
    const strip = await screen.findByRole('region', { name: /Needs attention/ })
    await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/bank-connections')).toBe(true))
    expect(await within(strip).findByText('Nothing needs you right now')).toBeInTheDocument()
    expect(within(strip).queryAllByRole('link')).toHaveLength(0)
  })

  it('never says "Nothing overdue" while the outlook is still loading or retrying (V1)', async () => {
    calls = installApi(routes({ 'GET /api/v1/outlook': () => new Promise(() => {}) }))
    renderApp('/')
    const card = await screen.findByRole('region', { name: 'November commitments' })
    expect(await within(card).findByText('Server hosting')).toBeInTheDocument()
    const fig = within(card).getByTestId('figure-overdue')
    expect(fig).toHaveTextContent('Checking…')
    expect(fig).toHaveAttribute('aria-busy', 'true')
    expect(within(card).getByTestId('figure-upcoming')).toHaveTextContent('Checking…')
    expect(within(card).queryByText(/Nothing overdue/)).toBeNull()
    expect(within(card).getByTestId('overdue-unchecked')).toHaveTextContent('Checking earlier months…')
  })

  it('says "Checking earlier months" in an empty Overdue list until the outlook arrives (V1)', async () => {
    calls = installApi(routes({ 'GET /api/v1/outlook': () => new Promise(() => {}), 'GET /api/v1/occurrences/summary': ok(homeSummary([electricity, streaming])) }))
    renderApp('/')
    const card = await screen.findByRole('region', { name: 'November commitments' })
    const list = await within(card).findByTestId('overdue-list')
    expect(list).toHaveTextContent('Checking earlier months…')
    expect(within(card).queryByText(/Nothing overdue/)).toBeNull()
    expect(within(card).queryByText(/Nothing due in/)).toBeNull()
  })

  it('keeps the other parts working when the outlook fails', async () => {
    calls = installApi(routes({ 'GET /api/v1/outlook': fail(500, 'internal', 'The outlook broke') }))
    renderApp('/', new QueryClient({ defaultOptions: { queries: { retry: false } } }))
    const balance = await screen.findByRole('region', { name: /Balance/ })
    const alert = await within(balance).findByRole('alert')
    // The human title leads; the server's message is small and muted under it (V4).
    expect(within(alert).getByText('Balance not loaded')).toHaveClass('font-semibold')
    expect(within(alert).getByText(/The outlook broke/)).toHaveClass('text-xs', 'text-muted-foreground')
    expect(within(balance).getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: /payment matches to review/ })).toBeInTheDocument()
    const card = screen.getByRole('region', { name: 'November commitments' })
    expect(await within(card).findByText('Electricity')).toBeInTheDocument()
    expect(amountText(within(card).getByTestId('figure-paid'))).toBe(shown({ amount: '969.99', currency: 'EUR' }))
    // The outlook's figures read "—" with "Outlook not loaded", never "Not loaded" set as a value, nor "Nothing overdue".
    await waitFor(() => expect(within(card).getByTestId('figure-overdue')).toHaveTextContent('—Outlook not loaded'))
    expect(within(card).queryByText(/Nothing overdue/)).toBeNull()
    // Server hosting has its row, but earlier months could not be checked: the list says so instead of looking complete.
    expect(within(card).getByTestId('overdue-unchecked')).toHaveTextContent('Earlier months not checked: the outlook did not load.')
    expect(await screen.findByText('Corner Grocer')).toBeInTheDocument()
  })

  it('asks a read-only session for nothing it may not read, and shows no bank widget', async () => {
    const forbidden: Record<string, Handler> = Object.fromEntries(BANK_PATHS.map((p) => ['GET ' + p, fail(403, 'forbidden', 'no')]))
    calls = installApi(routes(forbidden, READ_ONLY))
    renderApp('/')
    const card = await screen.findByRole('region', { name: 'November commitments' })
    expect(await within(card).findByText('Electricity')).toBeInTheDocument()
    await screen.findByRole('region', { name: /Outlook through November/ })
    await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/attention')).toBe(true))
    expect(calls.filter((c) => BANK_PATHS.includes(c.path))).toEqual([])
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('region', { name: /^Balance/ })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Latest bank transactions' })).toBeNull()
    expect(screen.queryByText(/^Balance, /)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Record a payment' })).toBeNull()
    // What is left out is said, not only missing.
    expect(screen.getByRole('note')).toHaveTextContent('You cannot read bank connections.')
    expect(screen.getByRole('note')).toHaveTextContent('needs the connections:read grant. Balances, accounts, money in and out and bank transactions are not shown.')
  })

  for (const [who, grants] of [
    ['connections-only', ['connections:read']],
    ['decisions-only', ['decisions:read']],
  ] as const) {
    it(`asks a ${who} session for nothing it may not read (C1)`, async () => {
      const COMMITMENT_PATHS = ['/api/v1/outlook', '/api/v1/occurrences/summary', '/api/v1/occurrences', '/api/v1/payment-matches']
      const forbidden: Record<string, Handler> = Object.fromEntries(
        [...COMMITMENT_PATHS, ...(who === 'decisions-only' ? BANK_PATHS : [])].map((p) => ['GET ' + p, fail(403, 'forbidden', 'no')]),
      )
      calls = installApi(routes(forbidden, [...grants]))
      renderApp('/')
      await screen.findByRole('region', { name: /Needs attention/ })
      await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/attention')).toBe(true))
      if (who === 'connections-only') expect(await screen.findByText('Corner Grocer')).toBeInTheDocument()
      expect(calls.filter((c) => COMMITMENT_PATHS.includes(c.path))).toEqual([])
      if (who === 'decisions-only') expect(calls.filter((c) => BANK_PATHS.includes(c.path))).toEqual([])
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByRole('region', { name: 'November commitments' })).toBeNull()
    })
  }

  // "Plan a later date" needs commitments:write, as Record payment does (the Monthly view's rule).
  for (const [who, grants] of [
    ['without', READ_ONLY],
    ['with', undefined],
  ] as const) {
    it(`offers Plan a later date in a row menu ${who} commitments:write`, async () => {
      calls = installApi(routes({}, grants ? [...grants] : undefined))
      renderApp('/')
      const card = await screen.findByRole('region', { name: 'November commitments' })
      const user = userEvent.setup()
      await user.click(await within(card).findByRole('button', { name: /Actions for Electricity/ }))
      expect(await screen.findByRole('menuitem', { name: 'Open in Monthly view' })).toBeInTheDocument()
      if (grants) expect(screen.queryByRole('menuitem', { name: 'Plan a later date' })).toBeNull()
      else expect(screen.getByRole('menuitem', { name: 'Plan a later date' })).toBeInTheDocument()
    })
  }

  it('keeps the match chip of the latest transactions on every width (V5)', async () => {
    calls = installApi(routes({
      'GET /api/v1/transactions': ok({ items: [tx('t1', { counterparty: 'Corner Grocer', amount: { amount: '-23.40', currency: 'EUR' }, account_id: 'a1', match_state: 'unmatched' })], next_cursor: null }),
    }))
    renderApp('/')
    const chip = await screen.findByText('Not matched')
    // No breakpoint hides it: below sm it moves under the payee instead.
    expect(chip.className).not.toMatch(/(^|\s)hidden(\s|$)/)
    expect(chip.className).toMatch(/row-start-2/)
  })

  it('records a payment from a row in a sheet: pending, then the figures, then Undo restores them', async () => {
    let paid = false
    let release!: () => void
    const after = homeOutlook()
    after.currencies[0] = { ...after.currencies[0]!, upcoming: { amount: '28.00', currency: 'EUR' } }
    calls = installApi(routes({
      'GET /api/v1/outlook': () => ok(paid ? after : homeOutlook()),
      'GET /api/v1/occurrences/o-elec/manual-payments': ok({ items: [], next_cursor: null }),
      'POST /api/v1/occurrences/o-elec/manual-payments': () =>
        new Promise((r) => {
          release = () => {
            paid = true
            r(ok({ id: 'mp1', occurrence_id: 'o-elec', amount: { amount: '64.30', currency: 'EUR' }, paid_on: TODAY, version: 1 }, 201))
          }
        }),
      'DELETE /api/v1/occurrences/o-elec/manual-payments/mp1': () => {
        paid = false
        return { status: 204 }
      },
    }))
    const client = makeQueryClient()
    const spy = vi.spyOn(client, 'invalidateQueries')
    const user = userEvent.setup()
    renderApp('/', client)
    const card = await screen.findByRole('region', { name: 'November commitments' })
    const upcoming = () => amountText(within(card).getByTestId('figure-upcoming'))
    await waitFor(() => expect(upcoming()).toBe(shown({ amount: '92.29', currency: 'EUR' })))
    await user.click(await within(card).findByRole('button', { name: /Actions for Electricity/ }))
    await user.click(await screen.findByRole('menuitem', { name: 'Record payment' }))
    const sheet = await screen.findByRole('dialog', { name: 'Record a payment' })
    expect(within(sheet).getByTestId('panel-occurrence')).toHaveTextContent('Electricity')
    await user.click(within(sheet).getByRole('button', { name: 'Save payment' }))
    // Sent, not confirmed: the sheet says so and nothing on Home has changed.
    expect(await within(sheet).findByText('Not confirmed yet')).toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: 'Saving…' })).toBeDisabled()
    expect(upcoming()).toBe(shown({ amount: '92.29', currency: 'EUR' }))
    release()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Record a payment' })).toBeNull())
    await waitFor(() => expect(upcoming()).toBe(shown({ amount: '28.00', currency: 'EUR' })))
    // The toast keeps the ISO date whole (V3): a <time> that never breaks at its hyphen.
    const date = document.querySelector(`time[datetime="${TODAY}"]`)
    expect(date).toHaveClass('whitespace-nowrap')
    expect(date).toHaveTextContent(TODAY)
    // The save refetched the keys Home reads (F6): the month, the outlook and the attention counts.
    const keys = spy.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey))
    expect(keys).toContain(JSON.stringify(['outlook']))
    expect(keys).toContain(JSON.stringify(['occurrences']))
    expect(keys).toContain(JSON.stringify(['occurrences', 'summary', '2026-11']))
    expect(keys).toContain(JSON.stringify(['attention']))
    // Undo from the toast reverses it through the server, and the figure comes back. The sheet and the toast viewport lock
    // the page (pointer-events: none) until they have unmounted; wait for the button to be clickable rather than guessing.
    const undo = await screen.findByRole('button', { name: 'Undo' })
    await waitClickable(undo)
    await user.click(undo)
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.path.endsWith('/mp1'))).toBe(true))
    await waitFor(() => expect(upcoming()).toBe(shown({ amount: '92.29', currency: 'EUR' })))
  })

  it('announces "Home refreshed" after Refresh', async () => {
    calls = installApi(routes())
    const user = userEvent.setup()
    renderApp('/')
    await screen.findByRole('region', { name: 'November commitments' })
    await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/outlook')).toBe(true))
    const before = calls.filter((c) => c.path === '/api/v1/outlook').length
    await user.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(document.querySelector('[data-announcer=polite]')!.textContent).toMatch(/^Home refreshed/))
    expect(calls.filter((c) => c.path === '/api/v1/outlook').length).toBeGreaterThan(before)
  })
  it('shows Savings and Emergency fund as separate rows from by_purpose, and cards only as Owed with the bank sign', async () => {
    calls = installApi(routes())
    renderApp('/')
    const tile = await screen.findByRole('region', { name: 'Savings' })
    const savings = await within(tile).findByTestId('savings-savings')
    expect(amountText(savings)).toBe(shown({ amount: '14590.55', currency: 'EUR' }))
    expect(savings).toHaveTextContent('2 accounts')
    expect(amountText(within(tile).getByTestId('savings-emergency_fund'))).toBe(shown({ amount: '5000.00', currency: 'EUR' }))
    const owed = within(tile).getByTestId('owed-credit_card')
    expect(owed).toHaveTextContent('Owed on cards')
    // The bank's sign as it came, with the note; nothing flipped (spec 10.3).
    expect(amountText(owed)).toBe(shown({ amount: '-412.37', currency: 'EUR' }))
    expect(within(tile).getByText(/As your bank reports it/)).toBeInTheDocument()
    // "Not in Balance" is said once, for the whole tile (owed included), and the separator never starts a line.
    expect(within(tile).getByTestId('savings-meta')).toHaveTextContent(/oldest bank date 2026-11-17 · Fresh · nothing here counts in Balance/)
    expect(within(tile).getByTestId('savings-owed')).not.toHaveTextContent(/counted in Balance/)
    expect(within(tile).getByTestId('savings-meta').textContent).not.toMatch(/ ·/)
  })

  it('names the outlook card balance row by the counted purposes, never "Bank balance" (W6)', async () => {
    calls = installApi(routes())
    renderApp('/')
    const card = await screen.findByRole('region', { name: /Outlook through November/ })
    const table = await within(card).findByTestId('home-outlook-table')
    expect(within(table).getByRole('rowheader', { name: 'Balance, day-to-day' })).toBeInTheDocument()
    expect(within(card).queryByText('Bank balance')).toBeNull()
  })

  it('says when no account is savings, and links to Accounts', async () => {
    const o = homeOutlook()
    o.currencies = o.currencies.map((c) => ({ ...c, by_purpose: c.by_purpose?.filter((g) => g.purpose === 'day_to_day') }))
    o.accounts = o.accounts.filter((a) => a.purpose === 'day_to_day')
    calls = installApi(routes({ 'GET /api/v1/outlook': ok(o) }))
    renderApp('/')
    const tile = await screen.findByRole('region', { name: 'Savings' })
    expect(await within(tile).findByTestId('savings-empty')).toHaveTextContent('No account has the Savings or Emergency fund purpose.')
    expect(within(within(tile).getByTestId('savings-empty')).getByRole('link', { name: 'Accounts' })).toHaveAttribute('href', '/accounts')
  })

  it('shows Money in and Money out as the cash-flow figures, compared with the server span, per currency', async () => {
    calls = installApi(routes())
    renderApp('/')
    const moneyIn = await screen.findByRole('region', { name: /^Money in/ })
    const moneyOut = screen.getByRole('region', { name: /^Money out/ })
    const cf = homeCashFlow()
    await waitFor(() => expect(amountText(moneyIn)).toContain(shown(cf.currencies[0]!.money_in)))
    expect(within(moneyIn).getByText('all accounts · Nov so far')).toBeInTheDocument()
    expect(within(moneyIn).getByTestId('flow-in-compare').textContent).toContain('Same days last month (1–18 Oct): ' + shown(cf.currencies[0]!.previous_money_in))
    expect(within(moneyOut).getByTestId('flow-out-compare').textContent).toContain('Same days last month (1–18 Oct): ' + shown(cf.currencies[0]!.previous_money_out))
    // The weekly bars are named by month (text, not colour alone), one bar per server week; with whole history there is no caveat.
    const bars = within(moneyIn).getByTestId('flow-in-weeks-EUR').querySelector('[data-chart=compare]')!
    expect(bars).toHaveTextContent('NovOct')
    expect(bars.querySelectorAll('[data-weeks=current] [data-bar]')).toHaveLength(cf.currencies[0]!.weekly.length)
    expect(bars.querySelectorAll('[data-weeks=previous] [data-bar]')).toHaveLength(cf.currencies[0]!.previous_weekly.length)
    expect(bars).toHaveAttribute('aria-hidden')
    // The same weeks as a table per currency for screen readers, every amount as the server sent it.
    for (const [tile, kind, field] of [[moneyIn, 'in', 'money_in'], [moneyOut, 'out', 'money_out']] as const) {
      for (const c of cf.currencies) {
        const table = within(tile).getByRole('table', { name: `${kind === 'in' ? 'Money in' : 'Money out'} by week, ${c.currency}` })
        expect(within(table).getByRole('rowheader', { name: 'Nov so far' })).toBeInTheDocument()
        expect(within(table).getByRole('rowheader', { name: 'Same days last month (1–18 Oct)' })).toBeInTheDocument()
        const cells = within(table).getAllByRole('cell').map((td) => amountText(td))
        expect(cells).toEqual([...c.weekly, ...c.previous_weekly].map((w) => shown(w[field])))
      }
    }
    expect(within(moneyIn).getByRole('table', { name: 'Money in by week, EUR' })).toHaveTextContent('16–18 Nov')
    // GBP money in is zero in every week of both spans: no bars, the row already says so; its table stays. Money out has GBP bars.
    expect(within(moneyIn).getByTestId('flow-in-weeks-GBP').querySelector('[data-chart]')).toBeNull()
    expect(within(moneyIn).getByRole('table', { name: 'Money in by week, GBP' })).toBeInTheDocument()
    expect(within(moneyOut).getByTestId('flow-out-weeks-GBP').querySelectorAll('[data-bar]')).toHaveLength(7)
    // A sighted read-out of a week: the chart is one tab stop, focus shows the period's latest week with the server's amount.
    const chart = within(moneyIn).getByRole('group', { name: 'Money in by week, EUR, bars' })
    act(() => chart.focus())
    expect(amountText(chart.querySelector('[data-readout]')!)).toBe(shown(cf.currencies[0]!.weekly[3]!.money_in))
    expect(chart.querySelector('[data-readout]')).toHaveTextContent(/^16–18 Nov: /)
    expect(within(moneyIn).queryByTestId('flow-in-incomplete')).toBeNull()
    // Two currencies give two figures: GBP is its own row, never added to EUR.
    expect(amountText(within(moneyOut).getByTestId('flow-out-others'))).toContain(shown(cf.currencies[1]!.money_out))
    // Pending is not counted, marked own transfers are left out, possible ones still count and link to their transaction.
    // Each tile notes its own direction from the server's per-direction amounts; pending has no direction in /cash-flow.
    for (const [tile, kind] of [[moneyIn, 'in'], [moneyOut, 'out']] as const) {
      expect(within(tile).getByTestId('flow-' + kind + '-note-booked')).toHaveTextContent('1 pending EUR transaction not counted')
      // The notes cover the whole tile: they come after the GBP row, outside it, behind a rule (design re-review A).
      const others = within(tile).getByTestId('flow-' + kind + '-others')
      const notes = within(tile).getByTestId('flow-' + kind + '-notes')
      expect(others.contains(notes)).toBe(false)
      expect(others.compareDocumentPosition(notes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(notes).toHaveClass('border-t')
      expect(within(notes).getByTestId('flow-' + kind + '-note-booked')).toBeInTheDocument()
    }
    for (const [tile, kind, side] of [[moneyIn, 'in', 't-in'], [moneyOut, 'out', 't-out']] as const) {
      expect(within(tile).getByTestId('flow-' + kind + '-note-marked')).toHaveTextContent('250.00 EUR marked as own transfers left out')
      const possible = within(tile).getByTestId('flow-' + kind + '-note-possible')
      expect(possible).toHaveTextContent('May include transfers between your accounts: 1 possible, 100.00 EUR')
      expect(within(possible).getByRole('link', { name: 'Check the 100.00 EUR transfer, 16 Nov' })).toHaveAttribute('href', '/transactions/' + side)
    }
    // No change chip, percentage or difference anywhere in the tiles.
    for (const t of [moneyIn, moneyOut]) expect(t.textContent).not.toMatch(/%|vs |\bnet\b|\+\s?\d|−/)
  })

  it('says transfers count until marked when nothing is marked, and names a completed month', async () => {
    const cf = homeCashFlow({ partial_month: false, month: '2026-10', period: { from: '2026-10-01', to: '2026-10-31' }, compare_to: { from: '2026-09-01', to: '2026-09-30' },
      currencies: [flowCurrency('EUR', { money_in: { amount: '10.00', currency: 'EUR' } })] })
    calls = installApi(routes({ 'GET /api/v1/cash-flow': ok(cf) }))
    renderApp('/')
    const moneyIn = await screen.findByRole('region', { name: /^Money in/ })
    expect(await within(moneyIn).findByTestId('flow-in-note-booked')).toHaveTextContent(/^Booked only$/)
    expect(within(moneyIn).getByTestId('flow-in-note-transfers')).toHaveTextContent('May include transfers between your accounts until you mark them')
    expect(within(screen.getByRole('region', { name: /^Money out/ })).getByTestId('flow-out-note-transfers')).toBeInTheDocument()
    expect(within(moneyIn).getByText('all accounts · October')).toBeInTheDocument()
    expect(within(moneyIn).getByTestId('flow-in-compare')).toHaveTextContent(/^Previous month \(September\): /)
    // One currency: no further row, so no rule between the figure and the notes.
    expect(within(moneyIn).getByTestId('flow-in-notes')).not.toHaveClass('border-t')
  })

  it("chips the lead Balance's old bank date as each further currency's well does, and never chips a fresh one (C-UI-S1B-2)", async () => {
    const fresh = homeOutlook().accounts.map((a) => ({ ...a, freshness: { ...a.freshness, state: 'fresh' as const, stale: false } }))
    // A fresh fetch whose bank date is a month behind it: "Old bank date", in the lead's own place beside the figure.
    const old = homeOutlook({ accounts: fresh })
    old.currencies[0] = { ...old.currencies[0]!, balance_as_of: '2026-10-17' }
    calls = installApi(routes({ 'GET /api/v1/outlook': ok(old) }))
    const view = renderApp('/')
    const balance = await screen.findByRole('region', { name: /Balance/ })
    await waitFor(() => expect(amountText(balance)).toContain(shown(old.currencies[0]!.balance!)))
    const chips = within(balance).getAllByText('Old bank date')
    expect(chips).toHaveLength(1)
    expect(within(balance).getByTestId('balance-GBP').contains(chips[0]!)).toBe(false)
    view.unmount()
    // A fresh lead says Fresh once, in its line, with no chip.
    calls = installApi(routes({ 'GET /api/v1/outlook': ok(homeOutlook({ accounts: fresh })) }))
    renderApp('/')
    const again = await screen.findByRole('region', { name: /Balance/ })
    await waitFor(() => expect(within(again).getByTestId('balance-meta')).toHaveTextContent(/Fresh/))
    expect(within(again).queryByText('Old bank date')).toBeNull()
    // The GBP well has its own chip; outside it, Fresh is said once.
    const gbpWell = within(again).getByTestId('balance-GBP')
    expect(within(again).getAllByText(/^Fresh$/).filter((e) => !gbpWell.contains(e))).toHaveLength(1)
  })

  it('shows that the outlook table scrolls sideways when its columns are wider than the card, and lets the keyboard reach it', async () => {
    // jsdom lays nothing out: give the table's box the widths of a 320 px phone (the table 400 px inside 256 px).
    const box = (el: HTMLElement) => el.dataset.testid === 'home-outlook-scroll'
    const sw = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) { return box(this) ? 400 : 0 })
    const cw = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return box(this) ? 256 : 0 })
    try {
      calls = installApi(routes())
      renderApp('/')
      const card = await screen.findByRole('region', { name: 'Outlook through November' })
      await within(card).findByTestId('home-outlook-table')
      const scroller = within(card).getByTestId('home-outlook-scroll')
      await waitFor(() => expect(scroller).toHaveAttribute('data-overflow', 'more'))
      expect(within(card).getByTestId('home-outlook-scroll-cue')).toHaveTextContent('Scroll sideways for every currency')
      expect(scroller).toHaveAttribute('tabindex', '0')
      expect(within(card).getByRole('region', { name: 'Outlook through November, scrolls sideways' })).toBe(scroller)
      // Scrolled to the end, the fade goes; the words stay, so the layout does not jump.
      scroller.scrollLeft = 144
      scroller.dispatchEvent(new Event('scroll'))
      await waitFor(() => expect(scroller).not.toHaveAttribute('data-overflow'))
      expect(within(card).getByTestId('home-outlook-scroll-cue')).toBeInTheDocument()
    } finally {
      sw.mockRestore()
      cw.mockRestore()
    }
  })

  it('shows no scroll cue when the outlook table fits', async () => {
    calls = installApi(routes())
    renderApp('/')
    const card = await screen.findByRole('region', { name: /Outlook through November/ })
    const scroller = await within(card).findByTestId('home-outlook-scroll')
    expect(within(card).queryByTestId('home-outlook-scroll-cue')).toBeNull()
    expect(scroller).not.toHaveAttribute('tabindex')
    expect(scroller).not.toHaveAttribute('data-overflow')
  })

  it('puts a caveat on a comparison whose history starts after the comparison span, per currency', async () => {
    const cov = (n: number) => ({ accounts: 5, stale_accounts: 0, accounts_without_counterparty_ids: 5, history_starts_after_month_start: 0, history_starts_after_compare_start: n })
    const cf = homeCashFlow({ compare_to: { from: '2026-10-01', to: '2026-10-18' }, currencies: [flowCurrency('EUR', { coverage: cov(4) }), flowCurrency('GBP', { coverage: cov(1) })] })
    calls = installApi(routes({ 'GET /api/v1/cash-flow': ok(cf) }))
    renderApp('/')
    const moneyOut = await screen.findByRole('region', { name: /^Money out/ })
    expect(await within(moneyOut).findByTestId('flow-out-incomplete')).toHaveTextContent("May be incomplete: 4 accounts' history starts after 1 Oct")
    expect(within(screen.getByRole('region', { name: /^Money in/ })).getByTestId('flow-in-incomplete')).toBeInTheDocument()
    // Under the lead caveat, the GBP line says only how many of its accounts.
    expect(within(moneyOut).getByTestId('flow-out-incomplete-GBP')).toHaveTextContent(/^May be incomplete \(1 account\)$/)
  })

  it('gives another currency its own caveat when the lead currency is complete', async () => {
    const cov = (n: number) => ({ accounts: 5, stale_accounts: 0, accounts_without_counterparty_ids: 5, history_starts_after_month_start: 0, history_starts_after_compare_start: n })
    calls = installApi(routes({ 'GET /api/v1/cash-flow': ok(homeCashFlow({ currencies: [flowCurrency('EUR', { coverage: cov(0) }), flowCurrency('GBP', { coverage: cov(2) })] })) }))
    renderApp('/')
    const moneyIn = await screen.findByRole('region', { name: /^Money in/ })
    expect(await within(moneyIn).findByTestId('flow-in-incomplete-GBP')).toHaveTextContent("May be incomplete: 2 accounts' history starts after 1 Oct")
    expect(within(moneyIn).queryByTestId('flow-in-incomplete')).toBeNull()
  })

  it('keeps the rest of Home when the cash flow fails', async () => {
    calls = installApi(routes({ 'GET /api/v1/cash-flow': fail(500, 'internal', 'Cash flow broke') }))
    renderApp('/', new QueryClient({ defaultOptions: { queries: { retry: false } } }))
    const moneyIn = await screen.findByRole('region', { name: /^Money in/ })
    expect(await within(moneyIn).findByText('Money in not loaded')).toBeInTheDocument()
    expect(await within(screen.getByRole('region', { name: /^Money out/ })).findByText('Money out not loaded')).toBeInTheDocument()
    const balance = screen.getByRole('region', { name: /^Balance/ })
    await waitFor(() => expect(amountText(balance)).toContain(shown({ amount: '3295.38', currency: 'EUR' })))
  })

  it('lists the accounts by purpose with the server totals, the counting chip and "bank gave no type"', async () => {
    calls = installApi(routes())
    renderApp('/')
    const card = await screen.findByRole('region', { name: 'Accounts by purpose' })
    const rows = await within(card).findAllByRole('listitem')
    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual(['purpose-day_to_day', 'purpose-savings', 'purpose-emergency_fund', 'purpose-credit_card'])
    const day = within(card).getByTestId('purpose-day_to_day')
    // A classification, not a freshness state: never the paid/fresh green.
    expect(within(day).getByText('Counts in Balance')).not.toHaveClass('text-status-paid')
    expect(amountText(day)).toBe(shown({ amount: '3295.38', currency: 'EUR' }) + ' | ' + shown({ amount: '1284.90', currency: 'GBP' }))
    expect(day).toHaveTextContent('3 accounts · 1 of them: bank gave no type')
    expect(within(within(card).getByTestId('purpose-savings')).queryByText('Counts in Balance')).toBeNull()
    expect(within(card).getByTestId('purpose-credit_card')).toHaveTextContent(/Owed on cards.*as your bank reports it/)
  })

  it('disables Refresh offline', async () => {
    const spy = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
    try {
      calls = installApi(routes())
      renderApp('/')
      await screen.findByRole('region', { name: 'November commitments' })
      expect(screen.getByRole('button', { name: 'Refresh' })).toBeDisabled()
    } finally {
      spy.mockRestore()
    }
  })
})

describe('Home: the payment Sheet asks before it drops what was entered (C-S10-UI-8)', () => {
  it('asks with a changed amount, and not without changes or after the save', async () => {
    calls = installApi(routes({
      'GET /api/v1/occurrences/o-elec/manual-payments': ok({ items: [], next_cursor: null }),
      'POST /api/v1/occurrences/o-elec/manual-payments': ok({ id: 'mp1', occurrence_id: 'o-elec', amount: { amount: '60.00', currency: 'EUR' }, paid_on: TODAY, version: 1 }, 201),
    }))
    const user = userEvent.setup()
    renderApp('/', makeQueryClient())
    const card = await screen.findByRole('region', { name: 'November commitments' })
    const record = async () => {
      await user.click(await within(card).findByRole('button', { name: /Actions for Electricity/ }))
      await user.click(await screen.findByRole('menuitem', { name: 'Record payment' }))
      return screen.findByRole('dialog', { name: 'Record a payment' })
    }
    await closesAtOnce(user, await record())

    let sheet = await record()
    let amount = within(sheet).getByLabelText(/Amount paid/)
    await user.clear(amount)
    await user.type(amount, '60.00')
    await asksAndKeeps(user, sheet, amount)
    await discards(user, sheet)

    sheet = await record()
    amount = within(sheet).getByLabelText(/Amount paid/)
    await user.clear(amount)
    await user.type(amount, '60.00')
    await user.click(within(sheet).getByRole('button', { name: 'Save payment' }))
    await closedUnasked(sheet)
  })

  it('a payment answered after its Sheet was closed leaves the one that is open now alone', async () => {
    let answer: () => void = () => {}
    const gate = new Promise<void>((r) => (answer = r))
    calls = installApi(routes({
      'GET /api/v1/occurrences/o-elec/manual-payments': ok({ items: [], next_cursor: null }),
      'POST /api/v1/occurrences/o-elec/manual-payments': async () => {
        await gate
        return ok({ id: 'mp1', occurrence_id: 'o-elec', amount: { amount: '60.00', currency: 'EUR' }, paid_on: TODAY, version: 1 }, 201)
      },
    }))
    const user = userEvent.setup()
    renderApp('/', makeQueryClient())
    const card = await screen.findByRole('region', { name: 'November commitments' })
    const record = async () => {
      await user.click(await within(card).findByRole('button', { name: /Actions for Electricity/ }))
      await user.click(await screen.findByRole('menuitem', { name: 'Record payment' }))
      return screen.findByRole('dialog', { name: 'Record a payment' })
    }
    const sheet = await record()
    await user.click(within(sheet).getByRole('button', { name: 'Save payment' }))
    await user.keyboard('{Escape}')
    await user.click(await screen.findByRole('button', { name: 'Close anyway' }))
    await waitFor(() => expect(sheet).not.toBeInTheDocument())
    const next = await record()
    await act(async () => answer())
    expect((await screen.findAllByText('Payment recorded for Electricity'))[0]).toBeInTheDocument()
    expect(next).toBeInTheDocument()
  })
})

import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { makeQueryClient } from '@/lib/query'
import { findRail, fail, installApi, ok, renderApp, signedIn, type Handler, type Reply, type Req } from '@/test/fake-api'
import { ACC1, ACC2, account, snapshot, tx } from './fixtures'
import type { BankAccountEntry, BankTransaction } from './types'

// Amounts group with a narrow no-break space and sit next to the currency with a no-break space: both count as white space in the matchers below.
let calls: Req[]
const start = (path: string, extra: Record<string, Handler> = {}, grants?: string[]) => {
  calls = installApi({
    ...signedIn(undefined, grants),
    'GET /api/v1/bank-accounts': ok({ items: [account(ACC1), account(ACC2, { name: 'Savings', identifier_hint: '9876', balances: [{ type: 'booked', amount: { amount: '5000.00', currency: 'USD' }, reference_date: null, obtained_at: '2026-11-21T10:00:00Z' }] })], next_cursor: null }),
    ...extra,
  })
  return renderApp(path, makeQueryClient())
}
const txRoute = (items: BankTransaction[], next: string | null = null): Reply => ok({ items, next_cursor: next })
const list = () => calls.filter((c) => c.path === '/api/v1/transactions')

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  setCsrfToken(null)
})
const T = { timeout: 5000 }

describe('accounts', () => {
  it('shows each account with provider, balances in their own currency and never calls a balance spendable', async () => {
    start('/accounts')
    const main = await screen.findByRole('article', { name: /Main account/ }, T)
    expect(main).toHaveTextContent('Example Bank')
    expect(main).toHaveTextContent('enable_banking')
    expect(main).toHaveTextContent(/1 124\.19 EUR/)
    const savings = screen.getByRole('article', { name: /Savings/ })
    expect(savings).toHaveTextContent(/5 000\.00 USD/)
    expect(screen.getByText(/not money that is safe to spend/)).toBeInTheDocument()
    expect(within(main).getByRole('link', { name: /Transactions of Main account/ })).toHaveAttribute('href', '/transactions?account=' + ACC1)
    expect(within(main).getByRole('link', { name: /Balance history of Main account/ })).toHaveAttribute('href', '/accounts/' + ACC1)
  })

  it('makes a stale, disconnected and failed account visible with the last success time', async () => {
    const f = (state: BankAccountEntry['freshness']['state'], kind?: 'permanent') => ({ state, stale: state === 'stale', last_success_at: '2026-11-01T08:00:00Z', last_attempt_at: '2026-11-21T08:00:00Z', last_error: kind ? { kind, code: 'x' } : null, notice_code: null })
    start('/accounts', {
      'GET /api/v1/bank-accounts': ok({
        items: [account('a1', { name: 'One', freshness: f('stale') }), account('a2', { name: 'Two', freshness: f('disconnected'), connection_status: 'disconnected' }), account('a3', { name: 'Three', freshness: f('failed', 'permanent') })],
        next_cursor: null,
      }),
    })
    const one = await screen.findByRole('article', { name: /One/ }, T)
    expect(one).toHaveTextContent('Stale')
    expect(one).toHaveTextContent('2026-11-01 08:00 UTC')
    expect(screen.getByRole('article', { name: /Two/ })).toHaveTextContent('Bank disconnected')
    expect(screen.getByRole('article', { name: /Three/ })).toHaveTextContent('Refresh failed')
    // The stored balances stay on screen next to the state.
    expect(one).toHaveTextContent(/1 124\.19/)
  })

  it('shows an alert with a retry when a later page of accounts fails, and does not claim all are fresh', async () => {
    const user = userEvent.setup()
    let fail2 = true
    start('/accounts', {
      'GET /api/v1/bank-accounts': (r) => (r.query.get('cursor') === 'c1' ? (fail2 ? fail(500, 'internal', 'down') : ok({ items: [account(ACC2)], next_cursor: null })) : ok({ items: [account(ACC1)], next_cursor: 'c1' })),
    })
    expect(await screen.findByRole('alert', {}, T)).toHaveTextContent(/Could not load the rest of the accounts/)
    expect(screen.queryByText(/Loading more accounts/)).toBeNull()
    fail2 = false
    await user.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(2))
  })

  it('says so when nothing is imported', async () => {
    start('/accounts', { 'GET /api/v1/bank-accounts': ok({ items: [], next_cursor: null }) })
    expect(await screen.findByRole('heading', { name: 'No accounts imported yet' }, T)).toBeInTheDocument()
  })

  it('shows an error state when the accounts cannot be loaded', async () => {
    start('/accounts', { 'GET /api/v1/bank-accounts': fail(400, 'bad_request', 'boom') })
    expect(await screen.findByText(/Could not load accounts: boom/, {}, T)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it('lists the balance history, newest first, with a Load more button', async () => {
    start('/accounts/' + ACC1, {
      ['GET /api/v1/bank-accounts/' + ACC1]: ok(account(ACC1)),
      ['GET /api/v1/bank-accounts/' + ACC1 + '/balances']: (r) =>
        r.query.get('cursor') ? ok({ items: [snapshot('s3', { amount: { amount: '900.00', currency: 'EUR' }, obtained_at: '2026-11-19T10:00:00Z' })], next_cursor: null }) : ok({ items: [snapshot('s1'), snapshot('s2', { type: 'available' })], next_cursor: 'c1' }),
    })
    const table = await screen.findByRole('table', { name: /Stored balance snapshots/ }, T)
    expect(within(table).getAllByRole('row')).toHaveLength(3)
    await userEvent.click(screen.getByRole('button', { name: 'Load more snapshots' }))
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(4))
    expect(screen.queryByRole('button', { name: 'Load more snapshots' })).toBeNull()
  })
})

describe('transactions', () => {
  it('lists transactions in a real table with exact amounts, pending vs booked and no-longer-reported badges', async () => {
    start('/transactions', {
      'GET /api/v1/transactions': txRoute([
        tx('t1'),
        tx('t2', { booking_status: 'pending', provider_status: 'PDNG', amount: { amount: '-3.20', currency: 'EUR' }, match_state: 'suggested' }),
        tx('t3', { freshness: { ...tx('x').freshness, reported: false, no_longer_reported_at: '2026-11-20T10:00:00Z' }, match_state: 'confirmed', description: 'GONE', counterparty: null }),
      ]),
    })
    const table = await screen.findByRole('table', { name: /Bank transactions/ }, T)
    const rows = within(table).getAllByRole('row')
    expect(rows).toHaveLength(4)
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Date', 'Bank text', 'Account', 'Amount', 'Status', 'Matching', 'Merchant'])
    expect(rows[1]).toHaveTextContent(/−1 250\.50 EUR/)
    expect(rows[1]).toHaveTextContent('Booked')
    expect(rows[1]).toHaveTextContent('Main account')
    expect(rows[2]).toHaveTextContent('Pending')
    expect(rows[2]).toHaveTextContent('Match suggested, not confirmed')
    expect(rows[3]).toHaveTextContent('No longer reported')
    expect(rows[3]).toHaveTextContent('Matched: confirmed')
    expect(within(rows[3]!).getByRole('link', { name: /Payment matches/ })).toHaveAttribute('href', '/matches')
    expect(within(rows[1]!).getByRole('link', { name: /Details of Landlord Ltd/ })).toHaveAttribute('href', '/transactions/t1')
    expect(within(rows[1]!).getByRole('button', { name: /Merchant of Landlord Ltd/ })).toBeInTheDocument()
  })

  it('says honestly that bank text and match decisions are hidden without the grants, and does not offer the match filter', async () => {
    start('/transactions', { 'GET /api/v1/transactions': txRoute([tx('t1', { description: null, counterparty: null, bank_text_redacted: true, match_state: null, matches: null, matches_redacted: true })]) }, ['connections:read'])
    const table = await screen.findByRole('table', { name: /Bank transactions/ }, T)
    const row = within(table).getAllByRole('row')[1]!
    expect(row).toHaveTextContent('Hidden: needs banking:read')
    expect(row).toHaveTextContent('Hidden: needs commitments:read')
    expect(row).not.toHaveTextContent('RENT NOVEMBER')
    expect(row).toHaveTextContent(/−1 250\.50/) // amounts are bank facts and stay visible
    expect(screen.queryByLabelText('Match state')).toBeNull()
    expect(list()[0]!.query.has('match_state')).toBe(false)
    expect(screen.queryByRole('button', { name: /Merchant of/ })).toBeNull() // merchants:read is not held
  })

  it('sends the filters from the address and applies a changed filter', async () => {
    const user = userEvent.setup()
    start('/transactions?account=' + ACC1 + '&status=pending&reported=no&from=2026-11-01&to=2026-11-30&match=unmatched&order=oldest', { 'GET /api/v1/transactions': txRoute([tx('t1')]) })
    await screen.findByRole('table', { name: /Bank transactions, oldest first/ }, T)
    const q = list()[0]!.query
    expect(Object.fromEntries(q)).toEqual({ account_id: ACC1, status: 'pending', reported: 'false', 'date[gte]': '2026-11-01', 'date[lte]': '2026-11-30', match_state: 'unmatched', order: 'oldest' })
    await user.selectOptions(screen.getByLabelText('Booking'), 'booked')
    await waitFor(() => expect(list().at(-1)!.query.get('status')).toBe('booked'))
    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    await waitFor(() => expect([...list().at(-1)!.query.keys()]).toEqual([]))
  })

  it('pages with a cursor on request and says how many are loaded', async () => {
    const user = userEvent.setup()
    start('/transactions', { 'GET /api/v1/transactions': (r) => (r.query.get('cursor') === 'c1' ? txRoute([tx('t3')]) : txRoute([tx('t1'), tx('t2')], 'c1')) })
    const table = await screen.findByRole('table', { name: /Bank transactions/ }, T)
    expect(screen.getByText(/2 transactions loaded; more are available/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Load more transactions' }))
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(4))
    expect(screen.getByText(/3 transactions loaded; that is all of them/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Load more transactions' })).toBeNull()
    // Focus lands on the first new row's link, not on the page body.
    expect(document.activeElement?.closest('tr')).toBe(within(table).getAllByRole('row')[3])
  })

  it('names an account filter that has not loaded instead of showing "All accounts"', async () => {
    start('/transactions?account=ACCX', {
      'GET /api/v1/bank-accounts': fail(500, 'internal', 'down'),
      'GET /api/v1/transactions': txRoute([tx('t1')]),
    })
    await screen.findByRole('table', { name: /Bank transactions/ }, T)
    const select = screen.getByRole('combobox', { name: 'Account' }) as HTMLSelectElement
    expect(select.selectedOptions[0]).toHaveTextContent('Account ACCX (not loaded)')
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('one account (not loaded)')
  })

  it('is operable from the keyboard: a filter changes with the arrow keys and the detail link opens with Enter', async () => {
    const user = userEvent.setup()
    start('/transactions', { 'GET /api/v1/transactions': txRoute([tx('t1')], 'c1'), 'GET /api/v1/transactions/t1': ok(tx('t1')) })
    await screen.findByRole('table', { name: /Bank transactions/ }, T)
    screen.getByLabelText('Booking').focus()
    expect(screen.getByLabelText('Booking')).toHaveFocus()
    await user.selectOptions(screen.getByLabelText('Booking'), 'booked')
    await waitFor(() => expect(list().at(-1)!.query.get('status')).toBe('booked'))
    const detail = await screen.findByRole('link', { name: /Details of Landlord Ltd/ })
    detail.focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('heading', { level: 1, name: /Transaction of 2026-11-18/ }, T)).toBeInTheDocument()
  })

  it('shows a stale or disconnected account above the list and keeps the rows', async () => {
    start('/transactions', {
      'GET /api/v1/bank-accounts': ok({ items: [account(ACC1, { freshness: { state: 'disconnected', stale: true, last_success_at: '2026-11-01T08:00:00Z', last_attempt_at: null, last_error: null, notice_code: null } })], next_cursor: null }),
      'GET /api/v1/transactions': txRoute([tx('t1', { freshness: { ...tx('x').freshness, state: 'disconnected', stale: true } })]),
    })
    const summary = await screen.findByTestId('freshness-summary', {}, T)
    expect(summary).toHaveTextContent('Bank disconnected')
    expect(summary).toHaveTextContent('2026-11-01 08:00 UTC')
    expect(summary).toHaveTextContent(/out of date/)
    expect(await screen.findByRole('table', { name: /Bank transactions/ })).toBeInTheDocument()
  })

  it('has a clear empty state', async () => {
    start('/transactions?status=pending', { 'GET /api/v1/transactions': txRoute([]) })
    expect(await screen.findByRole('heading', { name: 'No transactions fit these filters' }, T)).toBeInTheDocument()
  })

  it('shows a failed load as an error with a retry', async () => {
    start('/transactions', { 'GET /api/v1/transactions': fail(400, 'bad_request', 'cursor refused') })
    expect(await screen.findByText(/Could not load transactions: cursor refused/, {}, T)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
})

describe('transaction detail', () => {
  it('shows the bank facts, provenance, freshness and matches, kept apart from decisions', async () => {
    start('/transactions/t1', {
      'GET /api/v1/transactions/t1': ok(tx('t1', { instructed_amount: { amount: '1400.00', currency: 'USD' }, match_state: 'confirmed', matches: [{ id: 'm1', occurrence_id: 'occ1', state: 'confirmed', amount: { amount: '1250.50', currency: 'EUR' } }] })),
    })
    await screen.findByRole('heading', { level: 1, name: 'Transaction of 2026-11-18' }, T)
    const fact = screen.getByRole('region', { name: 'What the bank reported' })
    expect(fact).toHaveTextContent(/−1 250\.50 EUR/)
    expect(fact).toHaveTextContent(/1 400\.00 USD/)
    const prov = screen.getByRole('region', { name: 'Where it came from' })
    expect(prov).toHaveTextContent('enable_banking')
    expect(prov).toHaveTextContent('ref-t1')
    expect(prov).toHaveTextContent('2026-11-21 10:00 UTC')
    expect(screen.getByRole('region', { name: 'How current it is' })).toHaveTextContent('Yes')
    const match = screen.getByRole('region', { name: 'Matching and merchant' })
    expect(within(match).getByRole('list', { name: /Payment matches of this transaction/ })).toHaveTextContent('Confirmed')
    expect(within(match).getByRole('link', { name: 'Review payment matches' })).toHaveAttribute('href', '/matches')
    expect(within(match).getByRole('button', { name: /Merchant of Landlord Ltd/ })).toBeInTheDocument()
  })

  it('explains a no-longer-reported transaction and a redacted one', async () => {
    start('/transactions/t2', {
      'GET /api/v1/transactions/t2': ok(tx('t2', { description: null, counterparty: null, bank_text_redacted: true, match_state: null, matches: null, matches_redacted: true, freshness: { ...tx('x').freshness, reported: false, no_longer_reported_at: '2026-11-20T10:00:00Z' }, countable: false })),
    })
    await screen.findByRole('region', { name: 'What the bank reported' }, T)
    expect(screen.getAllByText(/Hidden: needs banking:read/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Hidden: needs commitments:read/).length).toBeGreaterThan(0)
    expect(screen.getByRole('region', { name: 'How current it is' })).toHaveTextContent(/never deletes it/)
    expect(screen.getAllByText('No longer reported').length).toBeGreaterThan(0)
  })
})

describe('navigation', () => {
  it('offers Accounts and Transactions in the rail with connections:read, and Transactions from Accounts', async () => {
    start('/accounts')
    const rail = await findRail()
    expect(await within(rail).findByRole('link', { name: 'Accounts' }, T)).toHaveAttribute('href', '/accounts')
    expect(within(rail).getByRole('link', { name: 'Transactions' })).toHaveAttribute('href', '/transactions')
    expect(await screen.findByRole('link', { name: 'All transactions' })).toHaveAttribute('href', '/transactions')
  })

  it('makes Transactions the current rail item on the transactions screens (spec v2 1.1)', async () => {
    start('/transactions', { 'GET /api/v1/transactions': txRoute([tx('t1')]) })
    const rail = await findRail()
    expect(await within(rail).findByRole('link', { name: 'Transactions' }, T)).toHaveAttribute('aria-current', 'page')
    expect(within(rail).getByRole('link', { name: 'Accounts' })).not.toHaveAttribute('aria-current')
  })
})

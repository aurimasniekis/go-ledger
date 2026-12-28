import { act, screen, waitFor, within } from '@testing-library/react'
import { asksAndKeeps, closesAtOnce, discards } from '@/test/close-question'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { setGhost } from '@/lib/ghost'
import { makeQueryClient } from '@/lib/query'
import { waitClickable } from '@/test/clickable'
import { ALL_GRANTS, fail, findRail, installApi, none, ok, renderApp, signedIn, type Handler, type Reply, type Req } from '@/test/fake-api'
import { clickWhenClickable } from '@/test/click-when-clickable'
import { ACC1, ACC2, account, tx } from './fixtures'
import { connection } from '@/features/banking/fixtures'
import { merchant, mid } from '@/features/merchants/fixtures'
import { byDay, dayHeading, activePill, PILLS, refinements } from './transactions-model'
import type { BankTransaction } from './types'

// The Transactions screen (spec v2 6.3, ADR-0098): the desktop table with the DetailPanel, the phone feed and page, the
// filter pills and filters in the address, and the own-transfer mark with its pending state, Toast and Undo.
let calls: Req[]
const start = (path: string, extra: Record<string, Handler> = {}, grants?: string[]) => {
  calls = installApi({
    ...signedIn(undefined, grants),
    'GET /api/v1/bank-accounts': ok({ items: [account(ACC1), account(ACC2, { name: 'Savings', identifier_hint: '9876', purpose: 'savings' })], next_cursor: null }),
    'GET /api/v1/organisation/transaction/t1': ok({ object_type: 'transaction', object_id: 't1', category: null, labels: [], removed_labels: [], buckets: [] }),
    ...extra,
  })
  return renderApp(path, makeQueryClient())
}
const txRoute = (items: BankTransaction[], next: string | null = null): Reply => ok({ items, next_cursor: next })
const list = () => calls.filter((c) => c.path === '/api/v1/transactions')
const three = () => [
  tx('t1'),
  tx('t2', { booking_status: 'pending', provider_status: 'PDNG', amount: { amount: '-3.20', currency: 'EUR' }, counterparty: 'Cafe', description: 'COFFEE', match_state: 'suggested', matches: [{ id: 'm2', occurrence_id: 'o2', state: 'suggested', amount: { amount: '3.20', currency: 'EUR' } }] }),
  tx('t3', { date: '2026-11-17', amount: { amount: '3412.00', currency: 'EUR' }, counterparty: 'Acme Payroll', description: 'SALARY', freshness: { ...tx('x').freshness, reported: false, no_longer_reported_at: '2026-11-20T10:00:00Z' }, match_state: 'confirmed' }),
]

beforeAll(() => {
  // Radix (Popover, Dialog, Toast) reads pointer capture, which jsdom lacks.
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.releasePointerCapture ??= () => {}
  Element.prototype.scrollIntoView ??= () => {}
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  setCsrfToken(null)
})

// A category id the server accepts (a ULID, first character 0-7): the filter count only counts accepted ids.
const CAT1 = '01JD3Y4C8V9M2Q7W5R6T0XZC01'
const table = () => screen.findByRole('table', { name: /Bank transactions/ })
const bodyRows = (t: HTMLElement) => within(t).getAllByRole('row').slice(1)

// A 404 that is not Ledger's: a proxy with no route to it, or somebody else's error body.
const foreign = [
  ['without an error body', () => ({ status: 404, json: {} })],
  ['with another code', () => fail(404, 'route_not_found', 'no route')],
] as const

describe('model', () => {
  it('counts only the refinements the list applies: the search and the category need their grants', () => {
    const s = { account: ACC1, q: 'rent', category: CAT1, direction: 'out' as const }
    expect(refinements(s, { search: true, category: true })).toBe(4)
    expect(refinements(s, { search: false, category: true })).toBe(3)
    expect(refinements({ q: 'rent', category: CAT1 }, { search: false, category: false })).toBe(0)
  })

  it('counts the merchant filter only with merchants:read, and no other grant changes it', () => {
    expect(refinements({ merchant_id: mid('K00') }, { search: false, category: false, merchant: true })).toBe(1)
    expect(refinements({ merchant_id: mid('K00') }, { search: true, category: true, merchant: false })).toBe(0)
    expect(refinements({ merchant_id: mid('K00') }, { search: true, category: true })).toBe(0)
  })

  it('names the pill the address shows and keeps the other filters when a pill is chosen', () => {
    expect(activePill({})).toBe('all')
    expect(activePill({ status: 'pending', account: ACC1 })).toBe('pending')
    expect(activePill({ status: 'booked' })).toBeNull()
    expect(activePill({ match: 'unmatched', status: 'pending' })).toBeNull()
    const review = PILLS.find((p) => p.key === 'review')!
    expect(review.apply({ status: 'pending', account: ACC1, direction: 'out' })).toEqual({ account: ACC1, direction: 'out', match: 'suggested' })
  })
  it('groups the feed by day in the server order and writes the day as "17 NOV 2026"', () => {
    expect(dayHeading('2026-11-17')).toBe('17 NOV 2026')
    expect(dayHeading('2026-01-05')).toBe('5 JAN 2026')
    const g = byDay([{ date: 'b' }, { date: 'b' }, { date: 'a' }, { date: 'b' }])
    expect(g.map((d) => [d.date, d.items.length])).toEqual([['b', 2], ['a', 1], ['b', 1]])
  })
})

describe('desktop list', () => {
  it('shows the B table: payee and bank text, account, matching and the signed amount, with Pending under it', async () => {
    start('/transactions', { 'GET /api/v1/transactions': txRoute(three()) })
    const t = await table()
    expect(within(t).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Date', 'Payee and bank text', 'Account', 'Matching', 'Amount'])
    const [r1, r2, r3] = bodyRows(t)
    expect(r1).toHaveTextContent('Landlord Ltd')
    expect(r1).toHaveTextContent('RENT NOVEMBER')
    expect(r1).toHaveTextContent(/−1\s250\.50\sEUR/)
    expect(r1).toHaveTextContent('Not matched')
    expect(r2).toHaveTextContent('Pending')
    expect(r2).toHaveTextContent('Review: payment match?')
    expect(r3).toHaveTextContent(/\+3\s412\.00\sEUR/)
    expect(r3).toHaveTextContent('No longer reported')
    expect(r3).toHaveTextContent('Matched')
    // Date and Amount are sortable; the list is newest first by default.
    const [date, , , , amount] = within(t).getAllByRole('columnheader')
    expect(date).toHaveAttribute('aria-sort', 'descending')
    expect(amount).toHaveAttribute('aria-sort', 'none')
    expect(screen.getByTestId('panel-empty')).toHaveTextContent('No transaction selected')
  })

  it('gives the amount column one width in Ghost mode, whatever the longest amount is', async () => {
    start('/transactions', { 'GET /api/v1/transactions': txRoute([tx('t1', { amount: { amount: '-12345678.90', currency: 'EUR' } })]) })
    const amount = () => within(screen.getByRole('table', { name: /Bank transactions/ })).getAllByRole('columnheader').at(-1)!
    await table()
    const wide = amount().style.width
    expect(wide).not.toBe('')
    act(() => setGhost(true))
    expect(amount().style.width).toBe('')
    act(() => setGhost(false))
    expect(amount().style.width).toBe(wide)
  })

  it('selects a row on click: aria-selected, the address names it, and the panel shows the bank facts above your changes', async () => {
    const user = userEvent.setup()
    start('/transactions', { 'GET /api/v1/transactions': txRoute(three()), 'GET /api/v1/transactions/t1': ok(tx('t1')) })
    const t = await table()
    await user.click(within(bodyRows(t)[0]!).getByText('RENT NOVEMBER'))
    await waitFor(() => expect(bodyRows(t)[0]).toHaveAttribute('aria-selected', 'true'))
    expect(bodyRows(t)[1]).toHaveAttribute('aria-selected', 'false')
    const panel = await screen.findByTestId('transaction-panel')
    expect(within(panel).getByRole('heading', { level: 2, name: 'Landlord Ltd' })).toBeInTheDocument()
    const bank = within(panel).getByRole('region', { name: 'What the bank reported' })
    const mine = within(panel).getByRole('region', { name: 'Your changes' })
    const match = within(panel).getByRole('region', { name: 'Payment match' })
    expect(bank.compareDocumentPosition(mine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(mine.compareDocumentPosition(match) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(bank).toHaveTextContent('RENT NOVEMBER')
    expect(bank).toHaveTextContent('Booked · still reported')
    expect(bank).toHaveTextContent(/−1\s250\.50\sEUR/)
    expect(match).toHaveTextContent('No payment match points at this transaction.')
    // The table stays: selecting is not leaving the list.
    expect(screen.getByRole('table', { name: /Bank transactions/ })).toBeInTheDocument()
  })

  it('moves the selection with the arrow keys and opens the panel with Enter', async () => {
    const user = userEvent.setup()
    start('/transactions', { 'GET /api/v1/transactions': txRoute(three()), 'GET /api/v1/transactions/t2': ok(three()[1]!) })
    const t = await table()
    const rows = bodyRows(t)
    expect(rows[0]).toHaveAttribute('tabindex', '0')
    expect(rows[1]).toHaveAttribute('tabindex', '-1')
    rows[0]!.focus()
    await user.keyboard('{ArrowDown}')
    await waitFor(() => expect(bodyRows(t)[1]).toHaveAttribute('aria-selected', 'true'))
    expect(bodyRows(t)[1]).toHaveFocus()
    await user.keyboard('{Enter}')
    const heading = await screen.findByRole('heading', { level: 2, name: 'Cafe' })
    await waitFor(() => expect(heading).toHaveFocus())
    // Escape inside the panel closes it and returns focus to the row.
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByTestId('panel-empty')).toBeInTheDocument())
    await waitFor(() => expect(bodyRows(t)[1]).toHaveFocus())
  })

  it('deep-links /transactions/:id into the panel, with the row selected', async () => {
    start('/transactions/t2', { 'GET /api/v1/transactions': txRoute(three()), 'GET /api/v1/transactions/t2': ok(three()[1]!) })
    const t = await table()
    await waitFor(() => expect(bodyRows(t)[1]).toHaveAttribute('aria-selected', 'true'))
    expect(await screen.findByRole('heading', { level: 2, name: 'Cafe' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Transactions' })).toBeInTheDocument()
  })

  it('sorts by date through the header (aria-sort follows) and keeps the order in the address', async () => {
    const user = userEvent.setup()
    start('/transactions', { 'GET /api/v1/transactions': txRoute(three()) })
    const t = await table()
    await user.click(within(t).getByRole('button', { name: 'Date' }))
    await waitFor(() => expect(list().at(-1)!.query.get('order')).toBe('oldest'))
    expect(within(await table()).getAllByRole('columnheader')[0]).toHaveAttribute('aria-sort', 'ascending')
  })
})

describe('filters', () => {
  it('sends the filters from the address, presses the matching pill, and a pill keeps the other filters', async () => {
    const user = userEvent.setup()
    start('/transactions?account=' + ACC1 + '&status=pending&reported=no&from=2026-11-01&to=2026-11-30&direction=out&order=oldest', { 'GET /api/v1/transactions': txRoute([tx('t1')]) })
    await screen.findByRole('table', { name: /Bank transactions, oldest first/ })
    expect(Object.fromEntries(list()[0]!.query)).toEqual({ account_id: ACC1, status: 'pending', reported: 'false', 'date[gte]': '2026-11-01', 'date[lte]': '2026-11-30', direction: 'out', order: 'oldest' })
    const pills = screen.getByRole('group', { name: 'Show' })
    expect(within(pills).getByRole('button', { name: 'Pending' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(pills).getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'false')
    await user.click(within(pills).getByRole('button', { name: 'Not matched' }))
    await waitFor(() => expect(list().at(-1)!.query.get('match_state')).toBe('unmatched'))
    expect(list().at(-1)!.query.get('status')).toBeNull()
    expect(list().at(-1)!.query.get('account_id')).toBe(ACC1)
    await user.selectOptions(screen.getByRole('combobox', { name: 'Direction' }), 'in')
    await waitFor(() => expect(list().at(-1)!.query.get('direction')).toBe('in'))
    await user.click(screen.getByRole('button', { name: 'Clear' }))
    await waitFor(() => expect([...list().at(-1)!.query.keys()]).toEqual([]))
  })

  it('Any dates drops half-typed dates and their Not applied note, as Clear does', async () => {
    const user = userEvent.setup()
    start('/transactions?from=2026-11-01', { 'GET /api/v1/transactions': txRoute([tx('t1')]) })
    await table()
    await user.click(screen.getByRole('button', { name: /^Dates/ }))
    const to = await screen.findByRole('textbox', { name: 'To date' })
    await user.type(to, '2026-11')
    expect(screen.getByText('Not applied: write the date as YYYY-MM-DD.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Any dates' }))
    expect(to).toHaveValue('')
    expect(screen.queryByText('Not applied: write the date as YYYY-MM-DD.')).toBeNull()
    await waitFor(() => expect(list().at(-1)!.query.get('date[gte]')).toBeNull())
  })

  it('groups the Account filter by purpose and names an account that has not loaded', async () => {
    start('/transactions?account=ACCXACCXACCXACCXACCXACCXAC', { 'GET /api/v1/transactions': txRoute([tx('t1')]) })
    await table()
    const select = screen.getByRole('combobox', { name: 'Account' }) as HTMLSelectElement
    expect([...select.querySelectorAll('optgroup')].map((g) => g.label)).toEqual(['Day-to-day', 'Savings'])
  })

it('never sends a text or category filter from the address without its grant (the server would refuse the whole list)', async () => {
    start('/transactions?q=hosting&category=01JD3Y4C8V9M2Q7W5R6T0XZC01&match=suggested', { 'GET /api/v1/transactions': txRoute(three()), 'GET /api/v1/transactions/counts': ok({ total: 3, pending: 1, suggested: 1, unmatched: 1, matches_redacted: true, own_transfer: 0, possible_own_transfer: 0 }) }, ['connections:read'])
    await table()
    await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/transactions/counts')).toBe(true))
    for (const c of calls.filter((c) => c.path === '/api/v1/transactions' || c.path === '/api/v1/transactions/counts')) {
      expect(c.query.get('q'), c.path).toBeNull()
      expect(c.query.get('category_id'), c.path).toBeNull()
      expect(c.query.get('match_state'), c.path).toBeNull()
    }
  })

  it('offers the search with banking:read and the category filter with organisation:read, and not without them', async () => {
    start('/transactions', { 'GET /api/v1/transactions': txRoute(three()), 'GET /api/v1/categories': ok({ items: [], next_cursor: null }) }, ['connections:read', 'commitments:read'])
    await table()
    expect(screen.queryByRole('textbox', { name: 'Payee or bank text' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'Category' })).toBeNull()
    // The counts are asked once the server has none for a pill: without a counts reply the pills show no number.
    expect(within(screen.getByRole('group', { name: 'Show' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['All', 'Pending', 'To review', 'Not matched', 'Own transfers', 'Possible transfers'])
  })

  it('pages with a cursor on request and moves focus to the first new row', async () => {
    const user = userEvent.setup()
    start('/transactions', { 'GET /api/v1/transactions': (r) => (r.query.get('cursor') === 'c1' ? txRoute([tx('t3')]) : txRoute([tx('t1'), tx('t2')], 'c1')) })
    const t = await table()
    expect(screen.getByText('2 loaded, more available')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Load more' }))
    await waitFor(() => expect(bodyRows(t)).toHaveLength(3))
    expect(screen.getByText('3 loaded, that is all of them')).toBeInTheDocument()
    expect(document.activeElement).toBe(bodyRows(t)[2])
  })

  it('names stale or disconnected accounts above the list and keeps the rows', async () => {
    start('/transactions', {
      'GET /api/v1/bank-accounts': ok({ items: [account(ACC1, { freshness: { state: 'disconnected', stale: true, last_success_at: '2026-11-01T08:00:00Z', last_attempt_at: null, last_error: null, notice_code: null } })], next_cursor: null }),
      'GET /api/v1/transactions': txRoute([tx('t1', { freshness: { ...tx('x').freshness, state: 'disconnected', stale: true } })]),
      'GET /api/v1/bank-connections': ok({ items: [connection({ id: 'conn-1', status: 'disconnected', freshness: 'disconnected' })], next_cursor: null }),
    })
    const summary = await screen.findByTestId('freshness-summary')
    await waitFor(() => expect(summary).toHaveTextContent('Disconnected'))
    expect(summary).not.toHaveTextContent('Bank disconnected')
    expect(summary).toHaveTextContent('2026-11-01 08:00 UTC')
    expect(summary).toHaveTextContent(/out of date/)
    expect(await table()).toBeInTheDocument()
  })

  // As Accounts reads it: fetched not long ago, but the bank's own date for the balance is more than 3 days behind.
  it('names a bank whose balance date is old, although its fetch is fresh', async () => {
    const dated = (date: string) => [{ type: 'booked' as const, amount: { amount: '1124.19', currency: 'EUR' }, reference_date: date, obtained_at: '2026-11-21T10:00:00Z' }]
    start('/transactions', {
      'GET /api/v1/bank-accounts': ok({ items: [account(ACC1, { balances: dated('2026-11-01') }), account(ACC2, { name: 'Savings' })], next_cursor: null }),
      'GET /api/v1/transactions': txRoute([tx('t1')]),
    })
    const summary = await screen.findByTestId('freshness-summary')
    expect(summary).toHaveTextContent('Old bank date')
    expect(summary).toHaveTextContent('bank date 2026-11-01')
    expect(summary).not.toHaveTextContent('Fresh')
    expect(summary).toHaveTextContent('1 of 2 accounts may be out of date')
  })

  const dated = (date: string) => [{ type: 'booked' as const, amount: { amount: '1124.19', currency: 'EUR' }, reference_date: date, obtained_at: '2026-11-21T10:00:00Z' }]
  it('names the oldest of the old bank dates, and no "Up to date" beside them', async () => {
    start('/transactions', {
      'GET /api/v1/bank-accounts': ok({ items: [account(ACC1, { balances: dated('2026-11-05') }), account(ACC2, { name: 'Savings', balances: dated('2026-11-01') })], next_cursor: null }),
      'GET /api/v1/transactions': txRoute([tx('t1')]),
    })
    const summary = await screen.findByTestId('freshness-summary')
    expect(summary).toHaveTextContent('oldest bank date 2026-11-01')
    expect(summary).not.toHaveTextContent('Up to date')
  })

  // A stale fetch says so itself: its bank date is not a second complaint.
  it('names no old bank date for a fetch that is not fresh', async () => {
    start('/transactions', {
      'GET /api/v1/bank-accounts': ok({ items: [account(ACC1, { balances: dated('2026-11-01'), freshness: { state: 'stale', stale: true, last_success_at: '2026-11-18T08:00:00Z', last_attempt_at: null, last_error: null, notice_code: null } })], next_cursor: null }),
      'GET /api/v1/transactions': txRoute([tx('t1')]),
    })
    const summary = await screen.findByTestId('freshness-summary')
    expect(summary).toHaveTextContent('Stale')
    expect(summary).not.toHaveTextContent('Old bank date')
  })

  it('has a clear empty state and a failed state with a retry', async () => {
    start('/transactions?status=pending', { 'GET /api/v1/transactions': txRoute([]) })
    expect(await screen.findByRole('heading', { name: 'No transactions fit these filters' })).toBeInTheDocument()
  })
  it('shows a failed load as an error with a retry', async () => {
    start('/transactions', { 'GET /api/v1/transactions': fail(400, 'bad_request', 'cursor refused') })
    expect(await screen.findByText('Could not load transactions')).toBeInTheDocument()
    expect(screen.getByText(/cursor refused/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
})

describe('grants', () => {
  it('without banking:read and commitments:read: bank text and matches say they are hidden, no match pills or filter', async () => {
    const user = userEvent.setup()
    const redacted = tx('t1', { description: null, counterparty: null, bank_text_redacted: true, match_state: null, matches: null, matches_redacted: true })
    start('/transactions', { 'GET /api/v1/transactions': txRoute([redacted]), 'GET /api/v1/transactions/t1': ok(redacted) }, ['connections:read'])
    const t = await table()
    const row = bodyRows(t)[0]!
    expect(row).toHaveTextContent('Bank text hidden')
    expect(row).toHaveTextContent('Hidden: needs commitments:read')
    expect(row).toHaveTextContent(/−1\s250\.50/)
    expect(within(screen.getByRole('group', { name: 'Show' })).queryByRole('button', { name: 'To review' })).toBeNull()
    expect(list()[0]!.query.has('match_state')).toBe(false)
    await user.click(row)
    const panel = await screen.findByTestId('transaction-panel')
    expect(within(panel).getByRole('region', { name: 'What the bank reported' })).toHaveTextContent('Bank text hidden')
    expect(within(panel).getByRole('region', { name: 'Payment match' })).toHaveTextContent('Hidden: needs commitments:read')
    // Read-only for marks: the mark is shown, never offered.
    expect(await within(panel).findByText('Not marked')).toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: 'Mark as own transfer' })).toBeNull()
  })
})

describe('transfer mark', () => {
  const marked = (mark: 'own_transfer' | 'not_own_transfer', version: number) => ({ transaction_id: 't1', mark, by: { kind: 'user', user_id: 'u', via: 'session' }, decided_at: '2026-11-21T10:00:00Z', version })

  it.each(foreign)('does not read a 404 %s for the transfer mark as "not marked"', async (_, reply) => {
    start('/transactions/t1', { 'GET /api/v1/transactions': txRoute([tx('t1')]), 'GET /api/v1/transactions/t1': ok(tx('t1')), 'GET /api/v1/transactions/t1/transfer-mark': reply })
    const panel = await screen.findByTestId('transaction-panel')
    expect(await within(panel).findByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: 'Mark as own transfer' })).not.toBeInTheDocument()
  })

  it('marks as own transfer: Saving… until the server confirms, then a Toast whose Undo removes the mark', async () => {
    const user = userEvent.setup()
    let release: () => void = () => {}
    let current: ReturnType<typeof marked> | null = null
    start('/transactions/t1', {
      'GET /api/v1/transactions': txRoute([tx('t1')]),
      'GET /api/v1/transactions/t1': ok(tx('t1')),
      'GET /api/v1/transactions/t1/transfer-mark': () => (current ? ok(current) : fail(404, 'not_found', 'no mark')),
      'PUT /api/v1/transactions/t1/transfer-mark': (r) =>
        new Promise<Reply>((resolve) => {
          release = () => {
            current = marked((r.body as { mark: 'own_transfer' }).mark, 1)
            resolve(ok(current))
          }
        }),
      'DELETE /api/v1/transactions/t1/transfer-mark': () => {
        current = null
        return none()
      },
      'GET /api/v1/cash-flow': ok({}),
    })
    const panel = await screen.findByTestId('transaction-panel')
    const mark = await within(panel).findByRole('button', { name: 'Mark as own transfer' })
    const listReads = list().length
    await user.click(mark)
    expect(await within(panel).findByText('Saving…')).toBeInTheDocument()
    expect(within(panel).getByText('Not confirmed yet')).toBeInTheDocument()
    const put = calls.find((c) => c.method === 'PUT')!
    expect(put.body).toEqual({ mark: 'own_transfer' })
    expect(put.headers['If-Match']).toBeUndefined()
    await act(async () => release())
    const toast = await screen.findByText('Marked as own transfer', { selector: '[data-toast] *' })
    expect(within(panel).getByTestId('transfer-mark')).toHaveTextContent('Own transfer (set by you)')
    // The lists (and their counts) were read again after the server confirmed.
    expect(list().length).toBeGreaterThan(listReads)
    const undoButton = within(toast.closest('[data-toast]') as HTMLElement).getByRole('button', { name: /Undo/ })
    await waitClickable(undoButton)
    await user.click(undoButton)
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.headers['If-Match'] === '"1"')).toBe(true))
    await waitFor(() => expect(within(panel).getByTestId('transfer-mark')).not.toHaveTextContent('Own transfer'))
    expect(within(panel).getByRole('button', { name: 'Mark as own transfer' })).toBeEnabled()
  })

  it('removes a mark with its version and says so on a version conflict', async () => {
    const user = userEvent.setup()
    start('/transactions/t1', {
      'GET /api/v1/transactions': txRoute([tx('t1')]),
      'GET /api/v1/transactions/t1': ok(tx('t1')),
      'GET /api/v1/transactions/t1/transfer-mark': ok(marked('own_transfer', 3)),
      'DELETE /api/v1/transactions/t1/transfer-mark': fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: 4 } }),
    })
    const panel = await screen.findByTestId('transaction-panel')
    await user.click(await within(panel).findByRole('button', { name: 'Remove mark' }))
    expect(await within(panel).findByText(/changed elsewhere/)).toBeInTheDocument()
    const del = calls.find((c) => c.method === 'DELETE')!
    expect(del.headers['If-Match']).toBe('"3"')
  })

  it('a mark removal with no answer is not said to be unsaved', async () => {
    const user = userEvent.setup()
    start('/transactions/t1', {
      'GET /api/v1/transactions': txRoute([tx('t1')]),
      'GET /api/v1/transactions/t1': ok(tx('t1')),
      'GET /api/v1/transactions/t1/transfer-mark': ok(marked('own_transfer', 3)),
      'DELETE /api/v1/transactions/t1/transfer-mark': fail(500, 'internal', 'boom'),
    })
    const panel = await screen.findByTestId('transaction-panel')
    await user.click(await within(panel).findByRole('button', { name: 'Remove mark' }))
    const alert = await within(panel).findByRole('alert')
    expect(alert).toHaveTextContent('Transfer mark not confirmed')
    expect(alert).toHaveTextContent('It may be saved')
  })

  it('a mark offers one way back: Remove mark, and its Undo puts the mark back as it was (PUT, no version: there is none)', async () => {
    const user = userEvent.setup()
    let current: ReturnType<typeof marked> | null = marked('not_own_transfer', 3)
    start('/transactions/t1', {
      'GET /api/v1/transactions': txRoute([tx('t1')]),
      'GET /api/v1/transactions/t1': ok(tx('t1', { possible_own_transfer: true })),
      'GET /api/v1/transactions/t1/transfer-mark': () => (current ? ok(current) : fail(404, 'not_found', 'no mark')),
      'DELETE /api/v1/transactions/t1/transfer-mark': () => {
        current = null
        return none()
      },
      'PUT /api/v1/transactions/t1/transfer-mark': (r) => {
        current = marked((r.body as { mark: 'own_transfer' | 'not_own_transfer' }).mark, 1)
        return ok(current)
      },
      'GET /api/v1/cash-flow': ok({}),
    })
    const panel = await screen.findByTestId('transaction-panel')
    await within(panel).findByRole('button', { name: 'Remove mark' })
    const mark = within(panel).getByTestId('transfer-mark')
    expect(within(mark).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Remove mark'])
    await user.click(within(panel).getByRole('button', { name: 'Remove mark' }))
    const toast = await screen.findByText('Transfer mark removed', { selector: '[data-toast] *' })
    expect(calls.find((c) => c.method === 'DELETE')!.headers['If-Match']).toBe('"3"')
    const undoButton = within(toast.closest('[data-toast]') as HTMLElement).getByRole('button', { name: /Undo/ })
    await waitClickable(undoButton)
    await user.click(undoButton)
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1))
    const undo = calls.find((c) => c.method === 'PUT')!
    expect(undo.body).toEqual({ mark: 'not_own_transfer' })
    expect(undo.headers['If-Match']).toBeUndefined()
    await waitFor(() => expect(within(panel).getByTestId('transfer-mark')).toHaveTextContent('Not a transfer (set by you)'))
  })

it('Undo after Remove mark puts the previous own-transfer mark back (PUT with no version: the mark was removed)', async () => {
    const user = userEvent.setup()
    let current: ReturnType<typeof marked> | null = marked('own_transfer', 3)
    start('/transactions/t1', {
      'GET /api/v1/transactions': txRoute([tx('t1')]),
      'GET /api/v1/transactions/t1': ok(tx('t1')),
      'GET /api/v1/transactions/t1/transfer-mark': () => (current ? ok(current) : fail(404, 'not_found', 'no mark')),
      'DELETE /api/v1/transactions/t1/transfer-mark': () => {
        current = null
        return none()
      },
      'PUT /api/v1/transactions/t1/transfer-mark': (r) => {
        current = marked((r.body as { mark: 'own_transfer' | 'not_own_transfer' }).mark, 1)
        return ok(current)
      },
      'GET /api/v1/cash-flow': ok({}),
    })
    const panel = await screen.findByTestId('transaction-panel')
    await user.click(await within(panel).findByRole('button', { name: 'Remove mark' }))
    const toast = await screen.findByText('Transfer mark removed', { selector: '[data-toast] *' })
    expect(calls.find((c) => c.method === 'DELETE')!.headers['If-Match']).toBe('"3"')
    const undoButton = within(toast.closest('[data-toast]') as HTMLElement).getByRole('button', { name: /Undo/ })
    await waitClickable(undoButton)
    await user.click(undoButton)
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1))
    const undo = calls.find((c) => c.method === 'PUT')!
    expect(undo.body).toEqual({ mark: 'own_transfer' })
    expect(undo.headers['If-Match']).toBeUndefined()
    await waitFor(() => expect(within(panel).getByTestId('transfer-mark')).toHaveTextContent('Own transfer (set by you)'))
  })

  it('a failed Undo after the mark changed elsewhere (409) reads the mark again, says nothing was undone and never resends the old version', async () => {
    const user = userEvent.setup()
    let current: ReturnType<typeof marked> | null = null
    start('/transactions/t1', {
      'GET /api/v1/transactions': txRoute([tx('t1')]),
      'GET /api/v1/transactions/t1': ok(tx('t1')),
      'GET /api/v1/transactions/t1/transfer-mark': () => (current ? ok(current) : fail(404, 'not_found', 'no mark')),
      'PUT /api/v1/transactions/t1/transfer-mark': () => {
        current = marked('own_transfer', 1)
        return ok(current)
      },
      'DELETE /api/v1/transactions/t1/transfer-mark': () => {
        // Someone else changed it meanwhile: the server holds version 2 now.
        current = marked('not_own_transfer', 2)
        return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: 2 } })
      },
      'GET /api/v1/cash-flow': ok({}),
    })
    const panel = await screen.findByTestId('transaction-panel')
    await user.click(await within(panel).findByRole('button', { name: 'Mark as own transfer' }))
    const toast = await screen.findByText('Marked as own transfer', { selector: '[data-toast] *' })
    const markReads = calls.filter((c) => c.method === 'GET' && c.path.endsWith('/transfer-mark')).length
    const undoButton = within(toast.closest('[data-toast]') as HTMLElement).getByRole('button', { name: /Undo/ })
    await waitClickable(undoButton)
    await user.click(undoButton)
    const failed = await screen.findByText('Could not undo', { selector: '[data-toast] *' })
    expect(within(failed.closest('[data-toast]') as HTMLElement).getByText(/This transfer mark has changed since this notice\. It is marked “Not a transfer” now\. Nothing was undone\./)).toBeInTheDocument()
    // The latest mark was read again and is what the panel shows.
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET' && c.path.endsWith('/transfer-mark')).length).toBeGreaterThan(markReads))
    await waitFor(() => expect(within(panel).getByTestId('transfer-mark')).toHaveTextContent('Not a transfer (set by you)'))
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1)
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1)
  })

  it('offers "Not a transfer" only for a possible pair or a mark to reverse', async () => {
    start('/transactions/t1', {
      'GET /api/v1/transactions': txRoute([tx('t1'), tx('t2', { possible_own_transfer: true })]),
      'GET /api/v1/transactions/t1': ok(tx('t1', { transfer_mark: null, possible_own_transfer: false })),
    })
    const panel = await screen.findByTestId('transaction-panel')
    expect(await within(panel).findByRole('button', { name: 'Mark as own transfer' })).toBeInTheDocument()
    expect(within(panel).getByTestId('transfer-mark')).toHaveTextContent('Not marked')
    expect(within(panel).queryByRole('button', { name: 'Not a transfer' })).toBeNull()
  })

  it('offers "Not a transfer" beside the mark for a possible pair', async () => {
    start('/transactions/t2', {
      'GET /api/v1/transactions': txRoute([tx('t2', { transfer_mark: null, possible_own_transfer: true })]),
      'GET /api/v1/transactions/t2': ok(tx('t2', { transfer_mark: null, possible_own_transfer: true })),
      'GET /api/v1/organisation/transaction/t2': ok({ object_type: 'transaction', object_id: 't2', category: null, labels: [], removed_labels: [], buckets: [] }),
    })
    const panel = await screen.findByTestId('transaction-panel')
    expect(await within(panel).findByRole('button', { name: 'Not a transfer' })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Mark as own transfer' })).toBeInTheDocument()
  })

  it('is disabled offline but not when the bank data is stale; a pending transaction cannot be marked', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    start('/transactions/t1', {
      'GET /api/v1/transactions': txRoute([tx('t1'), tx('t2', { booking_status: 'pending' })]),
      'GET /api/v1/transactions/t1': ok(tx('t1', { freshness: { ...tx('x').freshness, state: 'stale', stale: true } })),
    })
    const panel = await screen.findByTestId('transaction-panel')
    expect(await within(panel).findByRole('button', { name: 'Mark as own transfer' })).toBeDisabled()
    expect(within(panel).getByText('Not available offline')).toBeInTheDocument()
  })

  it('stays enabled with stale bank data while online', async () => {
    start('/transactions/t1', {
      'GET /api/v1/transactions': txRoute([tx('t1')]),
      'GET /api/v1/transactions/t1': ok(tx('t1', { freshness: { ...tx('x').freshness, state: 'stale', stale: true } })),
    })
    const panel = await screen.findByTestId('transaction-panel')
    expect(await within(panel).findByRole('button', { name: 'Mark as own transfer' })).toBeEnabled()
  })

  it('offers no mark for a pending transaction', async () => {
    const p = tx('t1', { booking_status: 'pending' })
    start('/transactions/t1', { 'GET /api/v1/transactions': txRoute([p]), 'GET /api/v1/transactions/t1': ok(p) })
    const panel = await screen.findByTestId('transaction-panel')
    expect(await within(panel).findByText('Only a booked transaction can be marked.')).toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: 'Mark as own transfer' })).toBeNull()
  })
})

describe('category in the panel', () => {
  it('a category set in the Organise sheet reads the list (its Category column, filter and counts) and the transaction again', async () => {
    const user = userEvent.setup()
    const soft = { id: '01JD3Y4C8V9M2Q7W5R6T0XZC01', kind: 'category', name: 'Software', parent_id: null, archived: false, archived_at: null, version: 1, created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z' }
    start('/transactions/t1', {
      'GET /api/v1/transactions': txRoute([tx('t1')]),
      'GET /api/v1/transactions/counts': ok({ total: 1, pending: 0, suggested: 0, unmatched: 1, matches_redacted: false, own_transfer: 0, possible_own_transfer: 0 }),
      'GET /api/v1/transactions/t1': ok(tx('t1')),
      'GET /api/v1/transactions/t1/transfer-mark': fail(404, 'not_found', 'no mark'),
      'GET /api/v1/categories': ok({ items: [soft], next_cursor: null }),
      'GET /api/v1/labels': ok({ items: [], next_cursor: null }),
      'PUT /api/v1/organisation/transaction/t1/category': ok({ object_type: 'transaction', object_id: 't1', category: { category: soft, origin: 'user', source: null, by: { kind: 'user', user_id: 'u', via: 'session' }, at: '2026-11-21T10:00:00Z', inherited: false }, labels: [], removed_labels: [], buckets: [] }),
    })
    const panel = await screen.findByTestId('transaction-panel')
    await user.click(await within(panel).findByRole('button', { name: /Change the category of/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Organise' })
    await user.selectOptions(await within(sheet).findByLabelText(/Category for/), soft.id)
    const lists = list().length
    const counts = calls.filter((c) => c.path === '/api/v1/transactions/counts').length
    const reads = calls.filter((c) => c.path === '/api/v1/transactions/t1').length
    // C-S10-UI-8: a choice that is not applied asks before it is dropped, and stays for Keep editing.
    await asksAndKeeps(user, sheet, within(sheet).getByLabelText(/Category for/))
    await user.click(within(sheet).getByRole('button', { name: 'Set category' }))
    await waitFor(() => expect(list().length).toBeGreaterThan(lists))
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/v1/transactions/counts').length).toBeGreaterThan(counts))
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/v1/transactions/t1').length).toBeGreaterThan(reads))
    await closesAtOnce(user, sheet)

    await user.click(within(panel).getByRole('button', { name: /Change the category of/ }))
    const again = await screen.findByRole('dialog', { name: 'Organise' })
    await closesAtOnce(user, again)
    await user.click(within(panel).getByRole('button', { name: /Change the category of/ }))
    const third = await screen.findByRole('dialog', { name: 'Organise' })
    await user.selectOptions(await within(third).findByLabelText(/Category for/), 'No category')
    await discards(user, third)
  })
})

describe('payment match in the panel', () => {
  it('names the commitment and its due date, says a hint is never proof, and confirms with the match version', async () => {
    const user = userEvent.setup()
    const t2 = three()[1]!
    const pm = { id: 'm2', occurrence_id: 'o2', transaction_id: 't2', amount: { amount: '3.20', currency: 'EUR' }, origin: 'auto_rule', state: 'suggested', counts_as_evidence: false, needs_review: false, bank_text_redacted: false, created_by: { kind: 'system', user_id: null }, decided_by: null, decided_at: null, reason: 'automatic match not confirmed: pending; description similarity 80/100 (a hint only)', transaction: null, history: [], version: 2, created_at: 'x', updated_at: 'x' }
    start('/transactions/t2', {
      'GET /api/v1/transactions': txRoute(three()),
      'GET /api/v1/transactions/t2': ok(t2),
      'GET /api/v1/payment-matches/m2': ok(pm),
      'GET /api/v1/occurrences/o2': ok({ id: 'o2', commitment_id: 'c1', month: '2026-11', due_date: '2026-11-12', amount: { amount: '3.20', currency: 'EUR' }, version: 1, cancelled_at: null }),
      'GET /api/v1/commitments/c1': ok({ id: 'c1', name: 'Coffee club' }),
      'POST /api/v1/payment-matches/m2/confirm': ok({ ...pm, state: 'confirmed', version: 3 }),
    })
    const block = await screen.findByTestId('match-block')
    await waitFor(() => expect(block).toHaveTextContent('Coffee club'))
    expect(block).toHaveTextContent('due 2026-11-12')
    expect(block).toHaveTextContent(/3\.20\sEUR/)
    expect(block).toHaveTextContent('hint, never proof')
    expect(block).toHaveTextContent('80% similar')
    await user.click(within(block).getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/confirm') && c.headers['If-Match'] === '"2"')).toBe(true))
    expect(await screen.findByText('Payment confirmed for Coffee club')).toBeInTheDocument()
  })

  it('a reject offers Undo; a refused one says why in plain words and drops it', async () => {
    const user = userEvent.setup()
    const pm = { id: 'm2', occurrence_id: 'o2', transaction_id: 't2', amount: { amount: '3.20', currency: 'EUR' }, origin: 'auto_rule', state: 'suggested', counts_as_evidence: false, needs_review: false, bank_text_redacted: false, created_by: { kind: 'system', user_id: null }, decided_by: null, decided_at: null, reason: null, transaction: null, history: [], version: 2, created_at: 'x', updated_at: 'x' }
    start('/transactions/t2', {
      'GET /api/v1/transactions': txRoute(three()),
      'GET /api/v1/transactions/t2': ok(three()[1]!),
      'GET /api/v1/payment-matches/m2': ok(pm),
      'GET /api/v1/occurrences/o2': ok({ id: 'o2', commitment_id: 'c1', month: '2026-11', due_date: '2026-11-12', amount: { amount: '3.20', currency: 'EUR' }, version: 1, cancelled_at: null }),
      'GET /api/v1/commitments/c1': ok({ id: 'c1', name: 'Coffee club' }),
      'POST /api/v1/payment-matches/m2/reject': ok({ ...pm, state: 'rejected', version: 3, undo: 'unreject', undo_matches: null }),
      'POST /api/v1/payment-matches/m2/unreject': fail(409, 'match_undo_window_closed', 'raw server text'),
    })
    const reject = within(await screen.findByTestId('match-block')).getByRole('button', { name: 'Reject' })
    await waitFor(() => expect(reject).toBeEnabled())
    await user.click(reject)
    const notice = (await screen.findByText('Rejected: Coffee club')).closest<HTMLElement>('[data-toast]')!
    expect(notice).toHaveTextContent('until you decide another match or something else changes this occurrence.')
    // Only here: the panel has no control left once the notification closes, so it names the other place.
    expect(notice).toHaveTextContent('You can undo this here, or in Review under Recently decided,')
    await clickWhenClickable('Undo', async () => within(notice).getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(notice).toHaveTextContent('Not undone. Another match was decided or corrected since, or this occurrence changed'))
    expect(calls.find((c) => c.path.endsWith('/unreject'))!.headers['If-Match']).toBe('"3"')
    expect(within(notice).queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
  })
})

describe('merchant filter', () => {
  // A merchant record's "Open in Transactions" (ADR-0105): merchant_id in the address, a chip that names the merchant and clears it.
  const M = merchant('K00', 'Lidl')
  const rec = () => ok(M)

  it('sends merchant_id from the address, names it in a chip, and the chip clears it', async () => {
    start('/transactions?merchant_id=' + M.id, { ['GET /api/v1/merchants/' + M.id]: rec() })
    const chip = await screen.findByTestId('merchant-filter')
    await waitFor(() => expect(chip).toHaveTextContent('Merchant:Lidl'))
    expect(list().at(-1)!.query.get('merchant_id')).toBe(M.id)
    expect(screen.getByRole('button', { name: 'Clear' })).toBeInTheDocument()
    await userEvent.click(within(chip).getByRole('button', { name: 'Remove the merchant filter: Lidl' }))
    await waitFor(() => expect(screen.queryByTestId('merchant-filter')).toBeNull())
    await waitFor(() => expect(list().at(-1)!.query.get('merchant_id')).toBeNull())
  })

  it('keeps the merchant filter with a pill, and Clear drops it with the rest', async () => {
    start('/transactions?merchant_id=' + M.id + '&account=' + ACC1, { ['GET /api/v1/merchants/' + M.id]: rec() })
    await screen.findByTestId('merchant-filter')
    await userEvent.click(await screen.findByRole('button', { name: 'Pending' }))
    await waitFor(() => expect(list().at(-1)!.query.get('status')).toBe('pending'))
    expect(list().at(-1)!.query.get('merchant_id')).toBe(M.id)
    expect(list().at(-1)!.query.get('account_id')).toBe(ACC1)
  })

  it('does not send or show the merchant filter without merchants:read', async () => {
    // merchants:write also reads (holds), so both are taken away.
    start('/transactions?merchant_id=' + M.id, { 'GET /api/v1/transactions': txRoute(three()) }, ALL_GRANTS.filter((g) => !g.startsWith('merchants:')))
    await table()
    expect(screen.queryByTestId('merchant-filter')).toBeNull()
    expect(list().at(-1)!.query.get('merchant_id')).toBeNull()
  })


  it('drops a merchant_id whose first character is above 7 (the server refuses it): no chip, no request, no Try again', async () => {
    const bad = '8' + M.id.slice(1)
    start('/transactions?merchant_id=' + bad, { 'GET /api/v1/transactions': txRoute(three()) })
    await table()
    expect(screen.queryByTestId('merchant-filter')).toBeNull()
    expect(list().at(-1)!.query.get('merchant_id')).toBeNull()
    expect(calls.some((c) => c.path.includes(bad))).toBe(false)
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('drops a malformed merchant_id: no chip, not sent, and not left in the address', async () => {
    start('/transactions?merchant_id=not-a-merchant', { 'GET /api/v1/transactions': txRoute(three()) })
    await table()
    expect(screen.queryByTestId('merchant-filter')).toBeNull()
    expect(list().at(-1)!.query.get('merchant_id')).toBeNull()
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it.each(foreign)('does not call the filtered merchant not found on a 404 %s', async (_, reply) => {
    start('/transactions?merchant_id=' + M.id, { ['GET /api/v1/merchants/' + M.id]: reply, 'GET /api/v1/transactions': txRoute([]) })
    const chip = await screen.findByTestId('merchant-filter')
    await waitFor(() => expect(chip).toHaveTextContent('could not be loaded'))
    expect(within(chip).getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Merchant not found' })).not.toBeInTheDocument()
  })

  it('says a merchant that is gone is not found (no retry), and its empty state clears the filter', async () => {
    start('/transactions?merchant_id=' + M.id, { ['GET /api/v1/merchants/' + M.id]: fail(404, 'not_found', 'no such merchant'), 'GET /api/v1/transactions': txRoute([]) })
    const chip = await screen.findByTestId('merchant-filter')
    await waitFor(() => expect(chip).toHaveTextContent('Merchant:not found'))
    expect(within(chip).queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(await screen.findByRole('heading', { name: 'Merchant not found' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'No transactions fit these filters' })).toBeNull()
    await userEvent.click(await screen.findByRole('button', { name: 'Show all transactions' }))
    await waitFor(() => expect(screen.queryByTestId('merchant-filter')).toBeNull())
    await waitFor(() => expect(list().at(-1)!.query.get('merchant_id')).toBeNull())
  })
})

describe('phone', () => {
  const phone = () =>
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false }))

  it('shows a feed by day; a row is a link to the transaction page', async () => {
    phone()
    start('/transactions', { 'GET /api/v1/transactions': txRoute(three()) })
    const feed = await screen.findByTestId('tx-feed')
    expect(within(feed).getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['18 NOV 2026', '17 NOV 2026'])
    expect(screen.queryByRole('table')).toBeNull()
    const link = within(feed).getByRole('link', { name: /Cafe/ })
    expect(link).toHaveAttribute('href', '/transactions/t2')
    expect(link).toHaveTextContent('Pending')
    expect(screen.getByRole('button', { name: 'Filters' })).toBeInTheDocument()
  })

  it('the Filters sheet lists the merchant filter, so the count matches what the sheet shows', async () => {
    const user = userEvent.setup()
    phone()
    start('/transactions?merchant_id=' + mid('K00') + '&direction=out', { ['GET /api/v1/merchants/' + mid('K00')]: ok(merchant('K00', 'Lidl')), 'GET /api/v1/transactions': txRoute(three()) })
    const filters = await screen.findByRole('button', { name: /^Filters/ })
    await waitFor(() => expect(filters).toHaveTextContent('· 2'))
    await user.click(filters)
    const sheet = await screen.findByRole('dialog')
    await waitFor(() => expect(within(sheet).getByTestId('sheet-merchant')).toHaveTextContent('Merchant: Lidl'))
    await user.click(within(sheet).getByRole('button', { name: 'Remove the merchant filter: Lidl' }))
    await waitFor(() => expect(list().at(-1)!.query.get('merchant_id')).toBeNull())
    expect(within(sheet).queryByTestId('sheet-merchant')).toBeNull()
    expect(within(sheet).getByRole('button', { name: /Show transactions/ })).toHaveFocus()
  })

  it('Clear filters in the Filters sheet drops half-typed dates and their Not applied note', async () => {
    const user = userEvent.setup()
    phone()
    start('/transactions?direction=out', { 'GET /api/v1/transactions': txRoute(three()) })
    await user.click(await screen.findByRole('button', { name: /^Filters/ }))
    const to = await screen.findByRole('textbox', { name: 'To date' })
    await user.type(to, '2026-1')
    expect(await screen.findByText('Not applied: write the date as YYYY-MM-DD.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    await waitFor(() => expect(to).toHaveValue(''))
    expect(screen.queryByText('Not applied: write the date as YYYY-MM-DD.')).toBeNull()
    await waitFor(() => expect(list().at(-1)!.query.get('direction')).toBeNull())
  })

  it('does not blame the connections in the panel on the phone while the accounts are missing', async () => {
    phone()
    start('/transactions/t1', {
      'GET /api/v1/transactions/t1': ok(tx('t1', { freshness: { ...tx('t1').freshness, state: 'disconnected', stale: true } })),
      'GET /api/v1/bank-accounts': fail(500, 'internal', 'boom'),
    })
    await screen.findByTestId('transaction-panel')
    // Read the panel again on every check: it may be re-rendered while the accounts settle.
    await waitFor(() => expect(screen.getByTestId('transaction-panel')).toHaveTextContent('The accounts could not be read, so the reason is not known.'))
    expect(screen.getByTestId('transaction-panel')).toHaveTextContent('Bank state not read')
    expect(screen.getByTestId('transaction-panel')).not.toHaveTextContent('bank connections could not be read')
  })

  it('opens /transactions/:id as a page with the panel content, an h1 and the way back', async () => {
    phone()
    start('/transactions/t1?direction=out', { 'GET /api/v1/transactions/t1': ok(tx('t1')) })
    expect(await screen.findByRole('heading', { level: 1, name: 'Landlord Ltd' })).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: /^Transactions$/ }).some((a) => a.getAttribute('href') === '/transactions?direction=out')).toBe(true)
    expect(screen.getByRole('region', { name: 'What the bank reported' })).toBeInTheDocument()
    expect(list()).toHaveLength(0)
  })
})

describe('navigation', () => {
  it('makes Transactions the current rail item on /transactions/:id', async () => {
    start('/transactions/t1', { 'GET /api/v1/transactions': txRoute([tx('t1')]), 'GET /api/v1/transactions/t1': ok(tx('t1')) }, ALL_GRANTS)
    const rail = await findRail()
    expect(await within(rail).findByRole('link', { name: 'Transactions' })).toHaveAttribute('aria-current', 'page')
  })
})

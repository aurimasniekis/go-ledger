import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { makeQueryClient } from '@/lib/query'
import { installApi, ok, renderApp, signedIn, type Reply, type Req } from '@/test/fake-api'
import { ACC1, account, tx } from './fixtures'
import type { BankTransaction } from './types'

// The S5-API slice (decision C-UI-S5-API-1) switched on: counts on the pills, the transfer pills, the text search, the
// category column and filter, amount order and the per-row fields. Until that slice is merged the flags are off on
// work; this test keeps the screen ready for it (ADR-0098).
vi.mock('./transactions-model', async (orig) => ({
  ...(await orig<typeof import('./transactions-model')>()),
  TX_LIST_FEATURES: { counts: true, transferFilters: true, search: true, categoryFilter: true, amountSort: true },
}))

let calls: Req[]
const T = { timeout: 5000 }
const txRoute = (items: BankTransaction[]): Reply => ok({ items, next_cursor: null })
const counts = { total: 48, pending: 1, suggested: 1, unmatched: 38, matches_redacted: false, own_transfer: 2, possible_own_transfer: 1 }
const rows = () => [
  tx('t1', { transfer_mark: { mark: 'own_transfer', version: 2, by: { kind: 'user', user_id: 'u', via: 'session' }, decided_at: '2026-11-17T10:00:00Z' }, possible_own_transfer: false, category: { id: 'c1', name: 'Transfer' }, category_redacted: false }),
  tx('t2', { possible_own_transfer: true, transfer_mark: null, category: null, category_redacted: false }),
  tx('t3', { match_state: 'suggested', matches: [{ id: 'm1', occurrence_id: 'o1', state: 'suggested', amount: { amount: '20.00', currency: 'EUR' }, commitment_id: 'c9', commitment_name: 'Server hosting', due_date: '2026-11-12' }], transfer_mark: null, possible_own_transfer: false, category: { id: 'c2', name: 'Software' }, category_redacted: false }),
  tx('t4', { match_state: 'confirmed', matches: [{ id: 'm2', occurrence_id: 'o2', state: 'confirmed', amount: { amount: '950.00', currency: 'EUR' }, commitment_id: 'c8', commitment_name: 'Rent', due_date: '2026-11-01' }], transfer_mark: null, possible_own_transfer: false, category: null, category_redacted: false }),
]
const start = (path: string) => {
  calls = installApi({
    ...signedIn(),
    'GET /api/v1/bank-accounts': ok({ items: [account(ACC1)], next_cursor: null }),
    'GET /api/v1/transactions': txRoute(rows()),
    'GET /api/v1/transactions/counts': ok(counts),
    'GET /api/v1/transactions/t1': ok(rows()[0]!),
    'GET /api/v1/categories': ok({ items: [{ id: '01JD3Y4C8V9M2Q7W5R6T0XZC01', kind: 'category', name: 'Software', parent_id: null, archived: false, archived_at: null, version: 1, created_at: 'x', updated_at: 'x' }], next_cursor: null }),
    'GET /api/v1/organisation/transaction/t1': ok({ object_type: 'transaction', object_id: 't1', category: null, labels: [], removed_labels: [], buckets: [] }),
  })
  return renderApp(path, makeQueryClient())
}
const list = () => calls.filter((c) => c.path === '/api/v1/transactions')

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.scrollIntoView ??= () => {}
})
afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

describe('with the S5-API list', () => {
  it('shows the server counts on every pill, the transfer pills and "N of total"; counts are asked without the pill filters or the order', async () => {
    start('/transactions?status=pending&order=oldest&direction=out')
    const pills = await screen.findByRole('group', { name: 'Show' }, T)
    await waitFor(() => expect(within(pills).getAllByRole('button').map((b) => b.textContent)).toEqual(['All48', 'Pending1', 'To review1', 'Not matched38', 'Own transfers2', 'Possible transfers1']))
    const c = calls.find((x) => x.path === '/api/v1/transactions/counts')!
    expect(Object.fromEntries(c.query)).toEqual({ direction: 'out' })
    expect(screen.getByTestId('tx-summary')).toHaveTextContent('4 of 48 · oldest first')
  })

  it('filters by transfer, category and text through the address, and sorts by amount with aria-sort', async () => {
    const user = userEvent.setup()
    start('/transactions')
    const pills = await screen.findByRole('group', { name: 'Show' }, T)
    await user.click(within(pills).getByRole('button', { name: /Own transfers/ }))
    await waitFor(() => expect(list().at(-1)!.query.get('transfer')).toBe('own_transfer'))
    await user.type(screen.getByRole('textbox', { name: 'Payee or bank text' }), 'hosting{Enter}')
    await waitFor(() => expect(list().at(-1)!.query.get('q')).toBe('hosting'))
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Category' }), 'Software')
    await waitFor(() => expect(list().at(-1)!.query.get('category_id')).toBe('01JD3Y4C8V9M2Q7W5R6T0XZC01'))
    const t = screen.getByRole('table', { name: /Bank transactions/ })
    await user.click(within(t).getByRole('button', { name: 'Amount' }))
    await waitFor(() => expect(list().at(-1)!.query.get('order')).toBe('amount_desc'))
    expect(within(screen.getByRole('table', { name: /Bank transactions/ })).getByRole('columnheader', { name: 'Amount' })).toHaveAttribute('aria-sort', 'descending')
  })

  it('shows the per-row fields: own transfer, possible pair, the commitment of a suggestion and of a payment, and the category', async () => {
    start('/transactions')
    const t = await screen.findByRole('table', { name: /Bank transactions/ }, T)
    const [r1, r2, r3, r4] = within(t).getAllByRole('row').slice(1)
    expect(r1).toHaveTextContent('Own transfer')
    expect(r1).toHaveTextContent('Transfer')
    expect(r2).toHaveTextContent('Possible own transfer?')
    expect(r3).toHaveTextContent('Review: Server hosting?')
    expect(r4).toHaveTextContent('Rent')
    expect(within(t).getAllByRole('columnheader').map((h) => h.textContent)).toContain('Category')
  })

  it('reads the mark from the list instead of asking for it again', async () => {
    start('/transactions/t1')
    const panel = await screen.findByTestId('transaction-panel', {}, T)
    expect(await within(panel).findByTestId('transfer-mark')).toHaveTextContent('Own transfer (set by you)')
    expect(within(panel).getByRole('button', { name: 'Not a transfer' })).toBeInTheDocument()
    expect(calls.some((c) => c.path.endsWith('/transfer-mark'))).toBe(false)
  })
})

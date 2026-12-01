import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { makeQueryClient } from '@/lib/query'
import { findRail, fail, installApi, ok, renderApp, signedIn, type Handler, type Reply } from '@/test/fake-api'
import { ACC1, ACC2, account, purposeSettings, tx } from './fixtures'
import { homeOutlook } from '@/features/home/fixtures'
import type { BankTransaction } from './types'

// Amounts group with a narrow no-break space and sit next to the currency with a no-break space: both count as white space in the matchers below.
const start = (path: string, extra: Record<string, Handler> = {}, grants?: string[]) => {
  installApi({
    ...signedIn(undefined, grants),
    'GET /api/v1/bank-accounts': ok({ items: [account(ACC1), account(ACC2, { name: 'Savings', identifier_hint: '9876', balances: [{ type: 'booked', amount: { amount: '5000.00', currency: 'USD' }, reference_date: null, obtained_at: '2026-11-21T10:00:00Z' }] })], next_cursor: null }),
    // The Accounts screen's other cards (S4): totals, counting settings and banks; empty, so they never raise an alert here.
    'GET /api/v1/outlook': ok(homeOutlook({ currencies: [], accounts: [] })),
    'GET /api/v1/bank-account-purposes': ok({ items: purposeSettings() }),
    'GET /api/v1/bank-connections': ok({ items: [], next_cursor: null }),
    ...extra,
  })
  return renderApp(path, makeQueryClient())
}
const txRoute = (items: BankTransaction[], next: string | null = null): Reply => ok({ items, next_cursor: next })

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  setCsrfToken(null)
})
const T = { timeout: 5000 }
// A failed page is retried twice before the alert shows (lib/query.ts: retry, with the default 1 s and 2 s backoff),
// so the alert needs longer than a plain find under load; the failure itself is still required to show.
const RETRY_T = { timeout: 10000 }

describe('accounts', () => {
  it('shows an alert with a retry when a later page of accounts fails, and does not claim all are fresh', async () => {
    const user = userEvent.setup()
    let fail2 = true
    start('/accounts', {
      'GET /api/v1/bank-accounts': (r) => (r.query.get('cursor') === 'c1' ? (fail2 ? fail(500, 'internal', 'down') : ok({ items: [account(ACC2)], next_cursor: null })) : ok({ items: [account(ACC1)], next_cursor: 'c1' })),
    })
    expect(await screen.findByRole('alert', {}, RETRY_T)).toHaveTextContent(/Could not load the rest of the accounts/)
    expect(screen.queryByText(/Loading more accounts/)).toBeNull()
    fail2 = false
    await user.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.getAllByTestId('account-row')).toHaveLength(2), T)
  })

  it('says so when nothing is imported', async () => {
    start('/accounts', { 'GET /api/v1/bank-accounts': ok({ items: [], next_cursor: null }) })
    expect(await screen.findByRole('heading', { name: 'No accounts imported yet' }, T)).toBeInTheDocument()
  })

  it('shows an error state when the accounts cannot be loaded', async () => {
    start('/accounts', { 'GET /api/v1/bank-accounts': fail(400, 'bad_request', 'boom') })
    expect(await screen.findByText(/boom/, {}, T)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

})

describe('navigation', () => {
  it('offers Accounts and Transactions in the rail with connections:read, and Transactions from Accounts', async () => {
    start('/accounts')
    const rail = await findRail()
    expect(await within(rail).findByRole('link', { name: 'Accounts' }, T)).toHaveAttribute('href', '/accounts')
    expect(within(rail).getByRole('link', { name: 'Transactions' })).toHaveAttribute('href', '/transactions')
  })

  it('makes Transactions the current rail item on the transactions screens (spec v2 1.1)', async () => {
    start('/transactions', { 'GET /api/v1/transactions': txRoute([tx('t1')]) })
    const rail = await findRail()
    expect(await within(rail).findByRole('link', { name: 'Transactions' }, T)).toHaveAttribute('aria-current', 'page')
    expect(within(rail).getByRole('link', { name: 'Accounts' })).not.toHaveAttribute('aria-current')
  })
})

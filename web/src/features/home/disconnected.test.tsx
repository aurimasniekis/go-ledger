import { screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { installApi, ok, renderApp, signedIn } from '@/test/fake-api'
import { makeQueryClient } from '@/lib/query'
import type { Outlook } from '@/features/outlook/types'
import { account, purposeSettings } from '@/features/bank-data/fixtures'
import { connection } from '@/features/banking/fixtures'
import { homeOutlook } from './fixtures'
import { disconnectedNote, purposeRows } from './home-model'

// ADR-0112: the screens name the accounts a total leaves out because their bank is disconnected, the owed ones too. The
// server's not_counted_reason decides, so a bank that only reads as disconnected (application switched off) gets no text.

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.releasePointerCapture ??= () => {}
})
afterEach(() => vi.unstubAllGlobals())

/** The Home outlook with these accounts' bank disconnected: out of every total, as the server answers. */
function disconnected(...ids: string[]): Outlook {
  const o = homeOutlook()
  o.accounts = o.accounts.map((a) =>
    ids.includes(a.id) ? { ...a, counted: false, not_counted_reason: 'disconnected' as const, freshness: { ...a.freshness, state: 'disconnected' as const, stale: true } } : a,
  )
  return o
}

const routes = (o: Outlook) => ({
  ...signedIn(),
  'GET /api/v1/outlook': ok(o),
  'GET /api/v1/bank-account-purposes': ok({ items: purposeSettings() }),
  'GET /api/v1/bank-connections': ok({ items: [], next_cursor: null }),
})

describe('accounts of a disconnected bank', () => {
  it('are named by their total, the owed ones too', () => {
    const o = disconnected('a3', 'a7')
    expect(disconnectedNote(o, 'Not in Balance', (p) => p === 'day_to_day')).toBe('Not in Balance, bank disconnected: Pounds (North Bank).')
    expect(disconnectedNote(o, 'Not in Balance')).toBe('Not in Balance, bank disconnected: Example card (Example Bank) and Pounds (North Bank).')
    expect(disconnectedNote(homeOutlook(), 'Not in Balance')).toBeNull()
  })

  it('are named on Home under Balance and under what is owed', async () => {
    installApi(routes(disconnected('a3', 'a7')))
    renderApp('/', makeQueryClient())
    expect(await screen.findByTestId('balance-disconnected')).toHaveTextContent('Not in Balance, bank disconnected: Pounds (North Bank).')
    expect(screen.getByTestId('owed-disconnected')).toHaveTextContent('You may owe more than shown. Left out of what is owed, bank disconnected: Example card (Example Bank).')
  })

  it('are named on the Outlook page', async () => {
    installApi(routes(disconnected('a3', 'a7')))
    renderApp('/outlook', makeQueryClient())
    const note = await screen.findByTestId('outlook-disconnected')
    expect(note).toHaveTextContent('Not in Balance, bank disconnected: Pounds (North Bank).')
    expect(note).toHaveTextContent('Left out of what is owed, bank disconnected: Example card (Example Bank).')
  })

  it('are named on Accounts, on their row and by their group', async () => {
    const o = disconnected('a7')
    installApi({
      ...routes(o),
      'GET /api/v1/bank-accounts': ok({ items: [account('a7', { name: 'Example card', purpose: 'credit_card', default_purpose: 'credit_card' })], next_cursor: null }),
    })
    renderApp('/accounts', makeQueryClient())
    const group = await screen.findByTestId('group-disconnected-credit_card')
    expect(group).toHaveTextContent('You may owe more than shown. Left out of what is owed, bank disconnected: Example card (Example Bank).')
    expect(screen.getByTestId('account-row')).toHaveTextContent('Bank disconnected · not counted')
  })

  // One card stays connected beside the disconnected one, so what is owed still has a total: its own accounts only.
  const mixed = () => {
    const o = homeOutlook()
    o.accounts.push({ ...o.accounts.find((a) => a.id === 'a7')!, id: 'a8', connection_id: 'conn-2', institution: 'North Bank', name: 'Second card', provider_account_type: null })
    o.accounts = o.accounts.map((a) =>
      ['a5', 'a8'].includes(a.id) ? { ...a, counted: false, not_counted_reason: 'disconnected' as const, freshness: { ...a.freshness, state: 'disconnected' as const, stale: true } } : a,
    )
    return o
  }

  it('do not mark or describe the totals they are not in', () => {
    const rows = purposeRows(mixed())
    for (const purpose of ['savings', 'credit_card']) {
      expect(rows.find((r) => r.purpose === purpose)).toMatchObject({ accountCount: 1, fetch: 'fresh', noType: 0 })
    }
  })

  it('leave the savings and owed totals on Home unmarked, and say which are left out', async () => {
    installApi(routes(mixed()))
    renderApp('/', makeQueryClient())
    expect(await screen.findByTestId('savings-disconnected')).toHaveTextContent('Not in the savings totals, bank disconnected: Holiday savings (Example Bank).')
    expect(screen.getByTestId('savings-meta')).not.toHaveTextContent('Disconnected')
    expect(screen.getByTestId('purpose-savings')).toHaveTextContent('1 account')
    expect(screen.getByTestId('purpose-credit_card')).not.toHaveTextContent('bank gave no type')
  })

  it('leave the savings and owed totals on Accounts unmarked, and say which are left out', async () => {
    installApi({ ...routes(mixed()), 'GET /api/v1/bank-accounts': ok({ items: [account('a4', { purpose: 'savings' })], next_cursor: null }) })
    renderApp('/accounts', makeQueryClient())
    const savings = (await screen.findByTestId('tile-savings')).closest<HTMLElement>('[data-testid="accounts-tiles"] > *')!
    const owed = screen.getByTestId('tile-credit_card').closest<HTMLElement>('[data-testid="accounts-tiles"] > *')!
    expect(savings).toHaveTextContent('Not in this total, bank disconnected: Holiday savings (Example Bank).')
    expect(owed).toHaveTextContent('You may owe more than shown. Left out of what is owed, bank disconnected: Second card (North Bank).')
    for (const tile of [savings, owed]) {
      expect(tile).not.toHaveTextContent('Disconnected')
      expect(tile).toHaveTextContent('1 account')
    }
  })

  it('are named on Home when every bank is disconnected', async () => {
    const o = disconnected(...homeOutlook().accounts.map((a) => a.id))
    o.currencies = o.currencies.map((c) => ({ ...c, balance: null, balance_less_still_due: null, account_count: 0, by_purpose: [] }))
    installApi(routes(o))
    renderApp('/', makeQueryClient())
    expect(await screen.findByText('No balance counted')).toBeInTheDocument()
    // In the empty Balance tile itself (and read out with it).
    expect(screen.getAllByText('Not in Balance, bank disconnected: Everyday account (Example Bank), Bills account (Example Bank) and Pounds (North Bank).').length).toBeGreaterThan(0)
  })

  // A bank behind a switched-off application: the bank-data routes show it as disconnected, the outlook (which reads the
  // stored status) does not, and still counts it.
  const everyday = account('a1', { name: 'Everyday account', connection_status: 'disconnected', freshness: { ...account('a1').freshness, state: 'disconnected', stale: true } })
  const bank = connection({ id: 'conn-1', status: 'disconnected', freshness: 'disconnected' })

  const accountsPage = (o: Outlook) => {
    installApi({
      ...routes(o),
      'GET /api/v1/bank-accounts': ok({ items: [everyday], next_cursor: null }),
      'GET /api/v1/bank-connections': ok({ items: [bank], next_cursor: null }),
    })
    renderApp('/accounts', makeQueryClient())
  }
  const detail = (o: Outlook) => {
    installApi({
      ...routes(o),
      'GET /api/v1/bank-accounts/a1': ok(everyday),
      'GET /api/v1/bank-accounts/a1/balances': ok({ items: [], next_cursor: null }),
      'GET /api/v1/transactions': ok({ items: [], next_cursor: null }),
      'GET /api/v1/audit': ok({ items: [], next_cursor: null }),
    })
    renderApp('/accounts/a1', makeQueryClient())
  }

  it('say on the account row and the bank that a switched-off application still counts', async () => {
    accountsPage(homeOutlook())
    const row = await screen.findByTestId('account-row')
    await vi.waitFor(() => expect(row).toHaveTextContent('Application off'))
    expect(row).toHaveTextContent('Its last balance still counts.')
    expect(row).not.toHaveTextContent(/disconnected|not counted/i)
    await vi.waitFor(() => expect(screen.getByTestId('bank-row')).toHaveTextContent('Application off'))
    expect(screen.getByTestId('bank-row')).not.toHaveTextContent('Disconnected')
  })

  it('say the same on the account page', async () => {
    detail(homeOutlook())
    expect(await screen.findByTestId('account-application-off')).toHaveTextContent('Application off. Its last balance still counts.')
    const tiles = screen.getByTestId('account-tiles')
    expect(tiles).toHaveTextContent('Application off')
    expect(tiles).toHaveTextContent('The bank application is switched off')
    expect(screen.getByRole('main')).not.toHaveTextContent(/disconnected|not counted/i)
  })

  it('keep "Disconnected" for a disconnected bank, on the row and the bank', async () => {
    accountsPage(disconnected('a1', 'a2', 'a4', 'a5', 'a6', 'a7'))
    const row = await screen.findByTestId('account-row')
    await vi.waitFor(() => expect(row).toHaveTextContent('Bank disconnected · not counted'))
    expect(row).not.toHaveTextContent(/application off|still counts/i)
    expect(screen.getByTestId('bank-row')).toHaveTextContent('Disconnected')
    expect(screen.getByTestId('bank-row')).not.toHaveTextContent('Application off')
  })

  it('say on the page of a disconnected bank account that it is not counted', async () => {
    detail(disconnected('a1'))
    expect(await screen.findByTestId('account-disconnected')).toHaveTextContent('Bank disconnected: not counted.')
    expect(screen.queryByTestId('account-application-off')).toBeNull()
    expect(screen.queryByText(/application off/i)).toBeNull()
  })

  it('claim no balance counts for a switched-off account that has none', async () => {
    const o = homeOutlook()
    o.accounts = o.accounts.map((a) => (a.id === 'a1' ? { ...a, counted: false, not_counted_reason: 'no_balance' as const, balances: [] } : a))
    detail(o)
    await vi.waitFor(() => expect(screen.getByTestId('account-tiles')).toHaveTextContent('Application off'))
    expect(screen.queryByText(/still counts/)).toBeNull()
  })
})

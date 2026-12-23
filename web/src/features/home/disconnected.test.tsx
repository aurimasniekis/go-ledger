import { screen, waitFor } from '@testing-library/react'
import type { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { installApi, ok, renderApp, signedIn } from '@/test/fake-api'
import { makeQueryClient } from '@/lib/query'
import { outlookKey } from '@/features/outlook/api'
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

/** The outlook is answered and in the cache: a check after this cannot pass just because it has not arrived yet. */
const outlookAnswered = (client: QueryClient) =>
  waitFor(() => expect(client.getQueryState(outlookKey(undefined, undefined))?.status).toBe('success'))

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
    expect(disconnectedNote(o, 'Not in Balance', (p) => p === 'day_to_day')).not.toContain(';')
    // Several accounts of one bank name it once.
    expect(disconnectedNote(disconnected('a1', 'a2', 'a3'), 'Not in Balance')).toBe('Not in Balance, bank disconnected: Everyday account and Bills account (Example Bank); Pounds (North Bank).')
    expect(disconnectedNote(homeOutlook(), 'Not in Balance')).toBeNull()
  })

  it('are named on Home under Balance and under what is owed', async () => {
    installApi(routes(disconnected('a3', 'a7')))
    renderApp('/', makeQueryClient())
    expect(await screen.findByTestId('balance-disconnected')).toHaveTextContent('Not in Balance, bank disconnected: Pounds (North Bank).')
    expect(screen.getByTestId('owed-disconnected')).toHaveTextContent('You may owe more than shown. Not in the owed total, bank disconnected: Example card (Example Bank).')
  })

  it('are named on the Outlook page', async () => {
    installApi(routes(disconnected('a3', 'a7')))
    renderApp('/outlook', makeQueryClient())
    const note = await screen.findByTestId('outlook-disconnected')
    expect(note).toHaveTextContent('Not in Balance, bank disconnected: Pounds (North Bank).')
    expect(note).toHaveTextContent('Not in the owed total, bank disconnected: Example card (Example Bank).')
  })

  it('are named on Accounts, on their row and by their group', async () => {
    const o = disconnected('a7')
    installApi({
      ...routes(o),
      'GET /api/v1/bank-accounts': ok({ items: [account('a7', { name: 'Example card', purpose: 'credit_card', default_purpose: 'credit_card' })], next_cursor: null }),
    })
    renderApp('/accounts', makeQueryClient())
    const group = await screen.findByTestId('group-disconnected-credit_card')
    expect(group).toHaveTextContent('You may owe more than shown. 1 account is not in this total: bank disconnected.')
    expect(group).not.toHaveTextContent('Example card (')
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
    const o = mixed()
    // What is left out has no say in the notes about types either: unread and missing ones alike.
    o.accounts = o.accounts.map((a) => (a.not_counted_reason === 'disconnected' ? { ...a, purpose_source: 'not_read' as const } : a))
    const rows = purposeRows(o)
    for (const purpose of ['savings', 'credit_card']) {
      expect(rows.find((r) => r.purpose === purpose)).toMatchObject({ accountCount: 1, fetch: 'fresh', noType: 0, notRead: 0 })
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
    expect(owed).toHaveTextContent('You may owe more than shown. Not in the owed total, bank disconnected: Second card (North Bank).')
    for (const tile of [savings, owed]) {
      expect(tile).not.toHaveTextContent('Disconnected')
      expect(tile).toHaveTextContent('1 account')
    }
  })

  it('are counted in the plural by their group', async () => {
    installApi({ ...routes(disconnected('a4', 'a5')), 'GET /api/v1/bank-accounts': ok({ items: [account('a4', { purpose: 'savings' })], next_cursor: null }) })
    renderApp('/accounts', makeQueryClient())
    expect(await screen.findByTestId('group-disconnected-savings')).toHaveTextContent('2 accounts are not in this total: bank disconnected.')
  })

  it('are named on Home when every bank is disconnected', async () => {
    const o = disconnected(...homeOutlook().accounts.map((a) => a.id))
    o.currencies = o.currencies.map((c) => ({ ...c, balance: null, balance_less_still_due: null, account_count: 0, by_purpose: [] }))
    installApi(routes(o))
    renderApp('/', makeQueryClient())
    const empty = (await screen.findByText('No balance counted')).closest('section')!
    expect(empty).toHaveTextContent('Not in Balance, bank disconnected: Everyday account and Bills account (Example Bank); Pounds (North Bank).')
  })

  // A bank behind a switched-off application: the bank-data routes show it as disconnected, the outlook (which reads the
  // stored status) does not, and still counts it.
  const everyday = account('a1', { name: 'Everyday account', connection_status: 'disconnected', freshness: { ...account('a1').freshness, state: 'disconnected', stale: true } })
  const bank = connection({ id: 'conn-1', status: 'disconnected', freshness: 'disconnected', schedule: { state: 'no_provider', next_attempt_at: null, consecutive_failures: 0 } })
  const byHand = { ...bank, schedule: null }

  const accountsPage = (o: Outlook, c = bank, a = everyday) => {
    installApi({
      ...routes(o),
      'GET /api/v1/bank-accounts': ok({ items: [a], next_cursor: null }),
      'GET /api/v1/bank-connections': ok({ items: [c], next_cursor: null }),
    })
    const client = makeQueryClient()
    return { client, view: renderApp('/accounts', client) }
  }
  const detail = (o: Outlook, c = bank, a = everyday) => {
    installApi({
      ...routes(o),
      'GET /api/v1/bank-connections': ok({ items: [c], next_cursor: null }),
      'GET /api/v1/bank-accounts/a1': ok(a),
      'GET /api/v1/bank-accounts/a1/balances': ok({ items: [], next_cursor: null }),
      'GET /api/v1/transactions': ok({ items: [], next_cursor: null }),
      'GET /api/v1/audit': ok({ items: [], next_cursor: null }),
    })
    const client = makeQueryClient()
    return { client, view: renderApp('/accounts/a1', client) }
  }

  it('say on the account row and the bank that a switched-off application still counts', async () => {
    accountsPage(homeOutlook())
    const row = await screen.findByTestId('account-row')
    await vi.waitFor(() => expect(row).toHaveTextContent('Application off'))
    expect(row).toHaveTextContent('Its last balance is still in this total.')
    expect(row).not.toHaveTextContent(/disconnected|not counted/i)
    await vi.waitFor(() => expect(screen.getByTestId('bank-row')).toHaveTextContent('Application off'))
    expect(screen.getByTestId('bank-row')).not.toHaveTextContent('Disconnected')
  })

  it('say the same on the account page', async () => {
    detail(homeOutlook())
    expect(await screen.findByTestId('account-application-off')).toHaveTextContent('Application off. Nothing new is fetched, but its last balance still counts in Balance.')
    const tiles = screen.getByTestId('account-tiles')
    expect(tiles).toHaveTextContent('Application off')
    expect(tiles).toHaveTextContent('The bank application is turned off: nothing new is fetched until it is turned on again.')
    expect(screen.getByRole('main')).not.toHaveTextContent(/disconnected|not counted/i)
  })

  it('keep "Disconnected" for a disconnected bank, on the row and the bank', async () => {
    accountsPage(disconnected('a1', 'a2', 'a4', 'a5', 'a6', 'a7'), byHand)
    const row = await screen.findByTestId('account-row')
    await vi.waitFor(() => expect(row).toHaveTextContent('Bank disconnected · not counted'))
    expect(row).not.toHaveTextContent(/application off|still (counts|in)/i)
    expect(screen.getByTestId('bank-row')).toHaveTextContent('Disconnected')
    expect(screen.getByTestId('bank-row')).not.toHaveTextContent('Application off')
  })

  it('say on the page of a disconnected bank account that it is not counted', async () => {
    detail(disconnected('a1'), byHand)
    expect(await screen.findByTestId('account-disconnected')).toHaveTextContent('Bank disconnected: not counted.')
    expect(screen.queryByTestId('account-application-off')).toBeNull()
    expect(screen.queryByText(/application off/i)).toBeNull()
  })

  // The sentence says where the balance still is, by what the account is for.
  it.each([
    ['a4', 'is still in the savings totals.'],
    ['a6', 'is still in the savings totals.'],
    ['a7', 'is still in the owed total.'],
    ['a3', 'is still in the total for its purpose.'],
  ])('name the total a switched-off account %s is still in', async (id, words) => {
    const o = homeOutlook()
    const listed = o.accounts.find((x) => x.id === id)!
    // a3 stands for any other purpose: not counted for what it is, still in its group.
    if (id === 'a3') Object.assign(listed, { counted: false, not_counted_reason: 'purpose_not_counted', purpose: 'investment' })
    const shown = account(id, { connection_status: 'disconnected', freshness: everyday.freshness })
    installApi({
      ...routes(o),
      'GET /api/v1/bank-connections': ok({ items: [bank], next_cursor: null }),
      [`GET /api/v1/bank-accounts/${id}`]: ok(shown),
      [`GET /api/v1/bank-accounts/${id}/balances`]: ok({ items: [], next_cursor: null }),
      'GET /api/v1/transactions': ok({ items: [], next_cursor: null }),
      'GET /api/v1/audit': ok({ items: [], next_cursor: null }),
    })
    renderApp('/accounts/' + id, makeQueryClient())
    expect(await screen.findByTestId('account-application-off')).toHaveTextContent('Application off. Nothing new is fetched, but its last balance ' + words)
  })

  it.each(['a4', 'a7'])('say on the row of a switched-off account %s that its balance is still in the total', async (id) => {
    const purpose = id === 'a4' ? 'savings' : 'credit_card'
    accountsPage(homeOutlook(), bank, account(id, { purpose, default_purpose: purpose, connection_status: 'disconnected', freshness: everyday.freshness }))
    const row = await screen.findByTestId('account-row')
    await vi.waitFor(() => expect(row).toHaveTextContent('Its last balance is still in this total.'))
  })

  // Just after a disconnect the outlook may not have been read again. The connection alone decides, so no such claim.
  it('never call a bank that was just disconnected a switched-off application', async () => {
    accountsPage(homeOutlook(), byHand)
    const row = await screen.findByTestId('account-row')
    await vi.waitFor(() => expect(screen.getByTestId('bank-row')).toHaveTextContent('Disconnected'))
    expect(row).not.toHaveTextContent(/application off|still (counts|in)/i)
    expect(screen.getByTestId('bank-row')).not.toHaveTextContent('Application off')
  })

  it('claim no balance counts for a switched-off account that has none', async () => {
    const o = homeOutlook()
    o.accounts = o.accounts.map((a) => (a.id === 'a1' ? { ...a, counted: false, not_counted_reason: 'no_balance' as const, balances: [] } : a))
    // "Application off" comes from the connection, so it can show before the outlook does: the outlook is awaited first.
    const page = detail(o)
    await outlookAnswered(page.client)
    await vi.waitFor(() => expect(screen.getByTestId('account-tiles')).toHaveTextContent('Application off'))
    expect(screen.queryByText(/last balance (still counts|is still)/)).toBeNull()
    // The account row says the same, once its outlook has been answered too.
    page.view.unmount()
    const list = accountsPage(o)
    await outlookAnswered(list.client)
    await vi.waitFor(() => expect(screen.getByTestId('account-row')).toHaveTextContent('Application off'))
    expect(screen.queryByText(/last balance (still counts|is still)/)).toBeNull()
  })
})

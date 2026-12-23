import { screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { installApi, ok, renderApp, signedIn } from '@/test/fake-api'
import { makeQueryClient } from '@/lib/query'
import type { Outlook } from '@/features/outlook/types'
import { account, purposeSettings } from '@/features/bank-data/fixtures'
import { homeOutlook } from './fixtures'
import { disconnectedNote } from './home-model'

// ADR-0111: the screens name the accounts a total leaves out because their bank is disconnected, the owed ones too. The
// server's not_counted_reason decides, so a bank that only reads as disconnected (application switched off) gets no text.

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.releasePointerCapture ??= () => {}
})
afterEach(() => vi.unstubAllGlobals())

/** The Home outlook with these accounts' bank disconnected: out of every total, as the server answers. */
function disconnected(...ids: string[]): Outlook {
  const o = homeOutlook()
  o.accounts = o.accounts.map((a) => (ids.includes(a.id) ? { ...a, counted: false, not_counted_reason: 'disconnected' as const } : a))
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

  const everyday = account('a1', { name: 'Everyday account', connection_status: 'disconnected' })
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

  it('say on their page that they are not counted', async () => {
    detail(disconnected('a1'))
    expect(await screen.findByTestId('account-disconnected')).toHaveTextContent('Bank disconnected: not counted.')
  })

  it('say nothing of the kind when the bank only reads as disconnected: the server still counts them', async () => {
    detail(homeOutlook())
    const header = await screen.findByRole('heading', { level: 1, name: /Everyday account/ })
    expect(within(header.closest('div')!.parentElement!).getByText(/disconnected/)).toBeInTheDocument()
    await screen.findByTestId('account-tiles')
    await vi.waitFor(() => expect(screen.queryByText('Loading…')).toBeNull())
    expect(screen.queryByTestId('account-disconnected')).toBeNull()
    expect(screen.queryByText(/not counted/i)).toBeNull()
  })
})

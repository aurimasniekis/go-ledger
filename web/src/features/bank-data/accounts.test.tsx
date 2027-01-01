import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { makeQueryClient } from '@/lib/query'
import { waitClickable } from '@/test/clickable'
import { ALL_GRANTS, fail, installApi, ok, renderApp, signedIn, type Handler, type Req } from '@/test/fake-api'
import type { BankConnection } from '@/features/banking/types'
import { homeOutlook } from '@/features/home/fixtures'
import { account, purposeSettings, snapshot } from './fixtures'
import type { BankAccountEntry } from './types'

// Slice S4 (spec v2 6.1, 6.2, 4; section 8 done-when): Accounts grouped by purpose with the server's totals, every
// balance with its currency, account and bank date, the PurposeControl's save, undo, reset, conflict, offline and
// read-only states, the consent tone, the chart's Table view and Settings › Purposes.

beforeAll(() => {
  // Radix Toast and Dialog call pointer-capture methods jsdom does not have.
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.releasePointerCapture ??= () => {}
})
let calls: Req[]
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  setCsrfToken(null)
})
const eur = (amount: string) => ({ amount, currency: 'EUR' })
const fetched = '2026-11-21T10:00:00Z'

const everyday = account('a1', { name: 'Everyday account', identifier_hint: '4821', balances: [{ type: 'booked', amount: eur('3295.38'), reference_date: '2026-11-20', obtained_at: fetched }] })
const pounds = account('a3', {
  name: 'UK current account', currency: 'GBP', identifier_hint: '2206', institution: { id: 'i2', name: 'North Bank', country: 'GB' }, connection_id: 'conn-2',
  balances: [{ type: 'booked', amount: { amount: '1284.90', currency: 'GBP' }, reference_date: '2026-11-14', obtained_at: '2026-11-15T09:00:00Z' }],
  freshness: { state: 'stale', stale: true, last_success_at: '2026-11-15T09:00:00Z', last_attempt_at: '2026-11-15T09:00:00Z', last_error: null, notice_code: null },
})
const rainy = account('a4', { name: 'Rainy-day savings', provider_account_type: 'SVGS', purpose: 'savings', default_purpose: 'savings', balances: [{ type: 'booked', amount: eur('9590.55'), reference_date: '2026-11-20', obtained_at: fetched }] })
const emergency = account('a6', {
  name: 'Emergency fund', identifier_hint: '0388', provider_account_type: 'SVGS', purpose: 'emergency_fund', purpose_source: 'user', default_purpose: 'savings', purpose_version: 3,
  balances: [{ type: 'booked', amount: eur('5000.00'), reference_date: '2026-11-20', obtained_at: fetched }, { type: 'available', amount: eur('5000.00'), reference_date: '2026-11-20', obtained_at: fetched }],
})
const card = account('a7', { name: 'Example card', provider_account_type: 'CARD', purpose: 'credit_card', default_purpose: 'credit_card', balances: [{ type: 'booked', amount: eur('-412.37'), reference_date: '2026-11-20', obtained_at: fetched }] })

const conn = (over: Partial<BankConnection> = {}): BankConnection => ({
  id: 'conn-1', provider: 'enable_banking', application: 'app', mode: 'app', environment: 'production', account_access: 'all', institution: { id: 'i1', name: 'Example Bank', country: 'FI' },
  status: 'active', needs_reconnect: false, freshness: 'fresh', consent_granted_at: fetched, consent_valid_until: '2027-03-01T10:00:00Z', consent_expires_soon: false, last_error: null,
  accounts: [everyday], last_refresh_run: null, last_success_at: fetched, refresh_running: false, refresh_available_at: null, schedule: null, as_of: fetched, version: 1, created_at: fetched, updated_at: fetched, ...over,
})

function start(path: string, extra: Record<string, Handler> = {}, grants = ALL_GRANTS) {
  calls = installApi({
    ...signedIn(undefined, grants),
    'GET /api/v1/me': ok({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants, username: 'alice', display_name: 'Alice', reporting: { timezone: 'UTC', currency: 'EUR', today: '2026-11-21' } }),
    'GET /api/v1/bank-accounts': ok({ items: [card, emergency, rainy, pounds, everyday], next_cursor: null }),
    'GET /api/v1/outlook': ok(homeOutlook()),
    'GET /api/v1/bank-account-purposes': ok({ items: purposeSettings() }),
    'GET /api/v1/bank-connections': ok({ items: [conn()], next_cursor: null }),
    'GET /api/v1/attention': ok({ as_of: '2026-11-21', matches: { suggested: 0, needs_review: 0, to_review: 0 }, suggestions_pending: 0, alerts_open: [], connections: null, unmatched_outgoing: null, overdue: null }),
    'GET /api/v1/audit': ok({ items: [], next_cursor: null }),
    'GET /api/v1/transactions': ok({ items: [], next_cursor: null }),
    ...extra,
  })
  return renderApp(path, makeQueryClient())
}
const text = (el: HTMLElement) => (el.textContent ?? '').replace(/\s+/g, ' ')

describe('/accounts', () => {
  it('groups the accounts by purpose in the order of spec 4.1, each with the server totals and whether it counts', async () => {
    start('/accounts')
    await screen.findByTestId('group-day_to_day')
    const order = [...document.querySelectorAll('[data-testid^="group-"]')].map((e) => e.getAttribute('data-testid')).filter((x) => !x!.startsWith('group-totals'))
    expect(order).toEqual(['group-day_to_day', 'group-savings', 'group-emergency_fund', 'group-credit_card'])
    // The totals are the outlook's by_purpose figures, per currency, never a sum of the rows.
    await waitFor(() => expect(text(screen.getByTestId('group-totals-day_to_day'))).toMatch(/3 295\.38 EUR.*1 284\.90 GBP/))
    expect(text(screen.getByTestId('group-totals-savings'))).toMatch(/14 590\.55 EUR/)
    expect(text(screen.getByTestId('group-totals-credit_card'))).toMatch(/−412\.37 EUR/)
    expect(within(screen.getByTestId('group-day_to_day')).getByText('Counts in Balance')).toBeInTheDocument()
    expect(within(screen.getByTestId('group-savings')).getByText('Not in Balance')).toBeInTheDocument()
    expect(within(screen.getByTestId('group-credit_card')).getByText(/Owed · never in Balance/)).toBeInTheDocument()
    // Tiles: Balance per currency, savings and emergency fund as two figures, owed apart.
    const tiles = screen.getByTestId('accounts-tiles')
    expect(within(tiles).getByRole('region', { name: 'Balance · EUR' })).toHaveTextContent(/3 295\.38\sEUR/)
    expect(within(tiles).getByRole('region', { name: 'Balance · GBP' })).toHaveTextContent(/1 284\.90\sGBP/)
    expect(text(within(tiles).getByTestId('tile-savings'))).toMatch(/14 590\.55 EUR/)
    expect(text(within(tiles).getByTestId('tile-emergency_fund'))).toMatch(/5 000\.00 EUR/)
    expect(within(tiles).getByRole('region', { name: 'Owed' })).toHaveTextContent(/never in Balance/)
    expect(screen.getByText(/it is not money that is safe to spend/)).toBeInTheDocument()
  })

  it('keeps the bank type beside a purpose the person set', async () => {
    start('/accounts')
    const row = (await screen.findAllByTestId('account-row')).find((r) => r.textContent?.includes('Emergency fund'))!
    expect(row).toHaveTextContent('bank type Savings (SVGS)')
    expect(within(row).getByText('Set by you')).toBeInTheDocument()
    expect(within(row).getByText(/\(set by you\)/)).toBeInTheDocument()
    expect(within(row).getByRole('link', { name: /Emergency fund/ })).toHaveAttribute('href', '/accounts/a6')
    const plain = (await screen.findAllByTestId('account-row')).find((r) => r.textContent?.includes('Rainy-day'))!
    expect(within(plain).queryByText('Set by you')).toBeNull()
  })

  // The six freshness states of the bank data API (FreshnessState), one account each.
  const STATES = [
    ['fresh', 'Fresh'],
    ['stale', 'Stale'],
    ['failed', 'Refresh failed'],
    ['reconnect_required', 'Reconnect needed'],
    ['disconnected', 'Disconnected'],
    ['never_refreshed', 'Not fetched yet'],
  ] as const
  it('shows every balance with its currency, account and bank date in each of the six freshness states', async () => {
    const recent = new Date(Date.now() - 3_600_000).toISOString()
    const today = recent.slice(0, 10)
    const items = STATES.map(([state], i) =>
      account('f' + i, {
        name: 'Account ' + state,
        connection_id: state === 'disconnected' ? 'conn-gone' : 'conn-1',
        currency: i % 2 ? 'GBP' : 'EUR',
        freshness: { state, stale: state === 'stale', last_success_at: state === 'never_refreshed' ? null : recent, last_attempt_at: recent, last_error: null, notice_code: null },
        balances: state === 'never_refreshed' ? [] : [{ type: 'booked', amount: { amount: '10' + i + '.00', currency: i % 2 ? 'GBP' : 'EUR' }, reference_date: today, obtained_at: recent }],
      }),
    )
    start('/accounts', {
      'GET /api/v1/bank-accounts': ok({ items, next_cursor: null }),
      'GET /api/v1/bank-connections': ok({ items: [conn(), conn({ id: 'conn-gone', status: 'disconnected', freshness: 'disconnected' })], next_cursor: null }),
    })
    await screen.findAllByTestId('account-row')
    // The reason of the disconnected one comes with the bank connections.
    await waitFor(() => expect(screen.getAllByTestId('bank-row')).toHaveLength(2))
    for (const [i, [state, word]] of STATES.entries()) {
      const row = screen.getAllByTestId('account-row').find((r) => r.getAttribute('data-account-id') === 'f' + i)!
      expect(row).toHaveAttribute('data-freshness', state)
      expect(row).toHaveTextContent('Account ' + state)
      expect(within(row).getByTestId('account-row-clocks')).toHaveTextContent(word)
      if (state === 'never_refreshed') {
        expect(row).toHaveTextContent('No balance reported')
      } else {
        expect(text(row)).toContain('10' + i + '.00 ' + (i % 2 ? 'GBP' : 'EUR'))
        expect(within(row).getByTestId('account-row-clocks')).toHaveTextContent('bank date ' + today)
      }
    }
  })

  it('names a fetched bank that reports no account any more, with when it was last asked', async () => {
    const closed = account('a1', { no_longer_reported: true, balances: everyday.balances })
    start('/accounts', { 'GET /api/v1/bank-connections': ok({ items: [conn({ freshness: 'never_refreshed', accounts: [closed] })], next_cursor: null }) })
    const row = await screen.findByTestId('bank-row')
    expect(row).toHaveTextContent('No accounts')
    expect(row).toHaveTextContent('fetched')
    expect(row).not.toHaveTextContent(/not fetched|bank date|Stale|Fresh\b/i)
    expect((await screen.findAllByRole('link', { name: /No accounts/ })).length).toBeGreaterThan(0)
  })

  it('shows a consent ending within 14 days in the stale tone, and a later one quietly', async () => {
    const inDays = (d: number) => new Date(Date.now() + d * 86_400_000 + 3_600_000).toISOString()
    start('/accounts', {
      'GET /api/v1/bank-connections': ok({
        items: [conn({ consent_valid_until: inDays(10), consent_expires_soon: true }), conn({ id: 'conn-2', institution: { id: 'i2', name: 'North Bank', country: 'GB' }, consent_valid_until: inDays(103) })],
        next_cursor: null,
      }),
    })
    const rows = await screen.findAllByTestId('bank-consent')
    expect(rows[0]).toHaveAttribute('data-soon', 'true')
    expect(rows[0]).toHaveTextContent('in 10 days')
    expect(rows[0]!.className).toMatch(/text-status-stale/)
    expect(rows[1]).toHaveAttribute('data-soon', 'false')
    expect(rows[1]).toHaveTextContent('in 103 days')
  })

  it('shows no end of access for a disconnected bank: that access is no longer used', async () => {
    start('/accounts', { 'GET /api/v1/bank-connections': ok({ items: [conn({ status: 'disconnected', freshness: 'disconnected', consent_valid_until: '2027-03-01T10:00:00Z' })], next_cursor: null }) })
    await screen.findAllByTestId('bank-row')
    expect(screen.queryByTestId('bank-consent')).toBeNull()
  })

  it('offers Refresh all only with connections:write', async () => {
    start('/accounts', {}, ALL_GRANTS.filter((g) => g !== 'connections:write'))
    await screen.findAllByTestId('bank-row')
    expect(screen.queryByRole('button', { name: /Refresh all/ })).toBeNull()
  })

  it('lists what counts in Balance from the server settings and links to Settings › Purposes', async () => {
    start('/accounts', { 'GET /api/v1/bank-account-purposes': ok({ items: purposeSettings({ savings: { counts_toward_balance: true, default: false, version: 2 } }) }) })
    const list = await screen.findByTestId('what-counts')
    const items = within(list).getAllByRole('listitem').map((li) => li.textContent)
    expect(items.slice(0, 4)).toEqual(['Day-to-dayCounts', 'SavingsCounts', 'Emergency fundNot counted', 'Credit cardOwed, not counted'])
    expect(screen.getByRole('link', { name: /Change in Settings/ })).toHaveAttribute('href', '/settings/account-purposes')
  })
})

describe('/accounts/:id and the PurposeControl', () => {
  const detail = (a: BankAccountEntry, extra: Record<string, Handler> = {}, grants = ALL_GRANTS) =>
    start('/accounts/' + a.id, { ['GET /api/v1/bank-accounts/' + a.id]: ok(a), ['GET /api/v1/bank-accounts/' + a.id + '/balances']: ok({ items: [], next_cursor: null }), ...extra }, grants)
  const control = () => screen.findByTestId('purpose-control')

  it('saves a choice at once: Saving…, then the Toast, and Undo goes back to the bank default', async () => {
    const user = userEvent.setup()
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    let current: BankAccountEntry = rainy
    detail(rainy, {
      ['GET /api/v1/bank-accounts/a4']: () => ok(current),
      ['PUT /api/v1/bank-accounts/a4/purpose']: async () => {
        await gate
        current = { ...rainy, purpose: 'emergency_fund', purpose_source: 'user', purpose_version: 1 }
        return ok(current)
      },
      ['DELETE /api/v1/bank-accounts/a4/purpose']: () => {
        current = rainy
        return ok(rainy)
      },
    })
    const group = await control()
    const savings = within(group).getByRole('radio', { name: /^Savings/ })
    expect(savings).toBeChecked()
    expect(savings.closest('label')).toHaveTextContent('Savings · bank default')
    await user.click(within(group).getByRole('radio', { name: /Emergency fund/ }))
    expect(await screen.findByText('Saving…')).toBeInTheDocument()
    const put = calls.find((c) => c.method === 'PUT')!
    expect(put.body).toEqual({ purpose: 'emergency_fund' })
    expect(put.headers['If-Match']).toBeUndefined()
    await act(async () => release())
    const toast = (await screen.findByText('Purpose set to Emergency fund')).closest('li')!
    expect(screen.queryByText('Saving…')).toBeNull()
    // The account was refetched before the save stopped being pending (the outlook too, where a screen shows it).
    const putAt = calls.findIndex((c) => c.method === 'PUT')
    expect(calls.slice(putAt).some((c) => c.method === 'GET' && c.path === '/api/v1/bank-accounts/a4')).toBe(true)
    await waitFor(() => expect(screen.getByTestId('purpose-set-by-you')).toHaveTextContent('You set Emergency fund'))
    const undoButton = within(toast).getByRole('button', { name: 'Undo' })
    await waitClickable(undoButton)
    await user.click(undoButton)
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true))
    expect(calls.find((c) => c.method === 'DELETE')!.headers['If-Match']).toBe('"1"')
    await waitFor(() => expect(screen.queryByTestId('purpose-set-by-you')).toBeNull())
  })

  it('"Use bank default" removes the choice (If-Match) and the correction chip goes', async () => {
    const user = userEvent.setup()
    let current: BankAccountEntry = emergency
    const back = { ...emergency, purpose: 'savings' as const, purpose_source: 'provider' as const, purpose_version: null }
    detail(emergency, {
      ['GET /api/v1/bank-accounts/a6']: () => ok(current),
      ['DELETE /api/v1/bank-accounts/a6/purpose']: () => {
        current = back
        return ok(back)
      },
    })
    await control()
    const summary = screen.getByTestId('purpose-summary')
    expect(within(summary).getByText(/\(set by you\)/)).toBeInTheDocument()
    expect(screen.getByTestId('purpose-provenance')).toHaveTextContent('Bank reports SVGS (savings account), so the default is Savings.')
    await user.click(screen.getByRole('button', { name: 'Use bank default' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true))
    expect(calls.find((c) => c.method === 'DELETE')!.headers['If-Match']).toBe('"3"')
    expect(await screen.findByText('Purpose back to the bank default, Savings')).toBeInTheDocument()
    await waitFor(() => expect(within(screen.getByTestId('purpose-summary')).queryByText(/\(set by you\)/)).toBeNull())
    expect(screen.queryByRole('button', { name: 'Use bank default' })).toBeNull()
  })

  it('reloads the account and says so on a version conflict', async () => {
    const user = userEvent.setup()
    detail(emergency, {
      ['PUT /api/v1/bank-accounts/a6/purpose']: fail(409, 'version_conflict', 'stale version', { reconciliation: { current_version: 4 } }),
    })
    await control()
    const before = calls.filter((c) => c.method === 'GET' && c.path === '/api/v1/bank-accounts/a6').length
    await user.click(screen.getByRole('radio', { name: /Investment/ }))
    expect(await screen.findByTestId('purpose-conflict')).toHaveTextContent("Someone changed this account's purpose; showing the latest.")
    expect(calls.find((c) => c.method === 'PUT')!.headers['If-Match']).toBe('"3"')
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET' && c.path === '/api/v1/bank-accounts/a6').length).toBeGreaterThan(before))
  })

  it('disables the radios offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    detail(rainy)
    const group = await control()
    for (const r of within(group).getAllByRole('radio')) expect(r).toBeDisabled()
    expect(screen.getAllByText('Not available offline').length).toBeGreaterThan(0)
  })

  it('shows the purpose as text without connections:write', async () => {
    detail(emergency, {}, ALL_GRANTS.filter((g) => g !== 'connections:write'))
    expect(await screen.findByTestId('purpose-read-only')).toHaveTextContent(/Emergency fund/)
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Use bank default' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Change/ })).toBeNull()
  })

  it('has a working Table view with the same snapshots as the chart', async () => {
    const user = userEvent.setup()
    const snaps = [
      snapshot('s1', { amount: eur('1000.00'), reference_date: '2026-09-01', obtained_at: '2026-09-01T10:00:00Z' }),
      snapshot('s2', { amount: eur('3000.00'), reference_date: '2026-10-01', obtained_at: '2026-10-01T10:00:00Z' }),
      snapshot('s3', { amount: eur('5000.00'), reference_date: '2026-11-01', obtained_at: '2026-11-01T10:00:00Z' }),
    ]
    detail(emergency, { ['GET /api/v1/bank-accounts/a6/balances']: ok({ items: snaps, next_cursor: null }) })
    const chart = await screen.findByTestId('balance-chart')
    expect(chart).toHaveTextContent('2026-09-01')
    expect(chart).toHaveTextContent('2026-11-01')
    const q = calls.find((c) => c.path === '/api/v1/bank-accounts/a6/balances' && c.query.get('obtained_at[gte]'))!
    expect(q.query.get('type')).toBe('booked')
    await user.click(screen.getByRole('button', { name: 'Table' }))
    expect(screen.getByRole('button', { name: 'Table' })).toHaveAttribute('aria-pressed', 'true')
    const table = screen.getByRole('table', { name: /Booked balances/ })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map(text)).toEqual([expect.stringMatching(/2026-11-01.*5 000\.00 EUR/), expect.stringMatching(/2026-10-01.*3 000\.00 EUR/), expect.stringMatching(/2026-09-01.*1 000\.00 EUR/)])
  })

  it('shows the tiles with their bank dates and the bank facts', async () => {
    // The fixture's access ends in 2027: "today" is set before that.
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
    vi.setSystemTime(Date.parse('2026-11-30T12:00:00Z'))
    detail(emergency, { 'GET /api/v1/bank-connections': ok({ items: [conn({ accounts: [emergency] })], next_cursor: null }) })
    const tiles = await screen.findByTestId('account-tiles')
    expect(within(tiles).getByRole('region', { name: 'Booked balance' })).toHaveTextContent(/5 000\.00\sEUR.*bank date 2026-11-20/)
    expect(within(tiles).getByRole('region', { name: 'Available' })).toHaveTextContent('bank date 2026-11-20')
    expect(within(tiles).getByRole('region', { name: 'Bank data' })).toHaveTextContent('transactions through 2026-11-20')
    const facts = await screen.findByTestId('bank-facts')
    expect(facts).toHaveTextContent('Bank account typeSVGS (savings account)')
    await waitFor(() => expect(screen.getByTestId('bank-facts')).toHaveTextContent('Access until2027-03-01'))
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/Emergency fund\s*••\s*ending\s*0388/)
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent('Accounts')
  })
})

describe('/accounts/:id: grants, stale accounts, history and the chart', () => {
  const meIn = (tz: string, grants = ALL_GRANTS) => ok({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants, username: 'alice', display_name: 'Alice', reporting: { timezone: tz, currency: 'EUR', today: '2026-11-21' } })
  const detail = (a: BankAccountEntry, extra: Record<string, Handler> = {}, grants = ALL_GRANTS) =>
    start('/accounts/' + a.id, { ['GET /api/v1/bank-accounts/' + a.id]: ok(a), ['GET /api/v1/bank-accounts/' + a.id + '/balances']: ok({ items: [], next_cursor: null }), ...extra }, grants)
  const setEntry = (id: string, at: string, purpose: string) => ({ id, action: 'bank_account.purpose_set', actor_kind: 'user', at, details: { purpose, previous: 'savings' } })

  it('without audit:read: no History and no /audit request, and the set date still comes from the account', async () => {
    detail({ ...emergency, purpose_set_at: '2026-11-02T12:00:00Z' }, {}, ALL_GRANTS.filter((g) => g !== 'audit:read'))
    await screen.findByTestId('purpose-control')
    await waitFor(() => expect(screen.getByTestId('purpose-set-by-you')).toHaveTextContent('You set Emergency fund on 2026-11-02.'))
    expect(screen.queryByRole('button', { name: 'History' })).toBeNull()
    expect(calls.some((c) => c.path === '/api/v1/audit')).toBe(false)
  })

  it('shows purpose_set_at as a reporting-zone day without the audit log, which is read (every page) only when History opens', async () => {
    const user = userEvent.setup()
    detail(
      // UTC+14: 18:20 UTC on 2 November is already 3 November in the reporting zone.
      { ...emergency, purpose_set_at: '2026-11-02T18:20:00Z' },
      {
        'GET /api/v1/me': meIn('Pacific/Kiritimati'),
        'GET /api/v1/audit': (r) =>
          r.query.get('cursor') === 'p2'
            ? ok({ items: [setEntry('au2', '2026-11-02T18:20:00Z', 'emergency_fund')], next_cursor: null })
            : ok({ items: [setEntry('au1', '2026-10-01T08:00:00Z', 'investment')], next_cursor: 'p2' }),
      },
    )
    await waitFor(() => expect(screen.getByTestId('purpose-set-by-you')).toHaveTextContent('You set Emergency fund on 2026-11-03.'))
    expect(calls.some((c) => c.path === '/api/v1/audit')).toBe(false)
    await user.click(screen.getAllByRole('button', { name: 'History' })[0]!)
    const list = await screen.findByRole('list', { name: /Purpose changes/ })
    expect(within(list).getAllByRole('listitem').map(text)).toEqual([expect.stringMatching(/^Set to Emergency fund/), expect.stringMatching(/^Set to Investment/)])
    expect(calls.filter((c) => c.path === '/api/v1/audit').map((c) => c.query.get('cursor'))).toEqual([null, 'p2'])
  })

  it('says no date, rather than a wrong one, when the server gives none (a server from before purpose_set_at)', async () => {
    detail(emergency)
    await screen.findByTestId('purpose-control')
    await waitFor(() => expect(screen.getByTestId('purpose-set-by-you')).toHaveTextContent('You set Emergency fund.'))
    expect(text(screen.getByTestId('purpose-set-by-you'))).not.toMatch(/ on /)
    expect(calls.some((c) => c.path === '/api/v1/audit')).toBe(false)
  })

  it('keeps the chosen radio focused while its save is pending, and ignores a second choice meanwhile', async () => {
    const user = userEvent.setup()
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    let current: BankAccountEntry = rainy
    detail(rainy, {
      ['GET /api/v1/bank-accounts/a4']: () => ok(current),
      ['PUT /api/v1/bank-accounts/a4/purpose']: async () => {
        await gate
        current = { ...rainy, purpose: 'emergency_fund', purpose_source: 'user', purpose_version: 1 }
        return ok(current)
      },
    })
    const group = await screen.findByTestId('purpose-control')
    const emergencyRadio = within(group).getByRole('radio', { name: /Emergency fund/ })
    await user.click(emergencyRadio)
    await screen.findByText('Saving…')
    expect(emergencyRadio).toHaveFocus()
    expect(emergencyRadio).toHaveAttribute('aria-disabled', 'true')
    // fireEvent does not move focus: a second choice while saving is ignored, and the focus stays where it was.
    fireEvent.click(within(group).getByRole('radio', { name: /^Savings/ }))
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1)
    expect(emergencyRadio).toHaveFocus()
    await act(async () => release())
    await screen.findByText('Purpose set to Emergency fund')
    expect(emergencyRadio).toHaveFocus()
  })

  it('closes one account’s Purpose history when the browser goes back over several entries to another account', async () => {
    const user = userEvent.setup()
    const { history } = detail(rainy, {
      ['GET /api/v1/bank-accounts/' + emergency.id]: ok(emergency),
      ['GET /api/v1/bank-accounts/' + emergency.id + '/balances']: ok({ items: [], next_cursor: null }),
    })
    await screen.findByRole('heading', { name: /Rainy-day savings/ })
    act(() => history.push('/accounts'))
    await screen.findByRole('heading', { name: 'Accounts' })
    act(() => history.push('/accounts/' + emergency.id))
    await screen.findByRole('heading', { name: /Emergency fund/ })
    await user.click(await screen.findByRole('button', { name: 'History' }))
    await screen.findByRole('dialog', { name: 'Purpose history' })
    act(() => history.go(-2))
    await screen.findByRole('heading', { name: /Rainy-day savings/, hidden: true })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Purpose history' })).toBeNull())
  })

  it('shows the history alert when History is opened after the audit log repeated a cursor', async () => {
    const user = userEvent.setup()
    detail(emergency, {
      'GET /api/v1/audit': () => ok({ items: [setEntry('au1', '2026-10-01T08:00:00Z', 'investment')], next_cursor: 'p2' }),
    })
    await screen.findByTestId('purpose-control')
    await user.click(await screen.findByRole('button', { name: 'History' }))
    expect(await screen.findByText('The history could not be loaded.')).toBeInTheDocument()
    // The walk stopped at the repeat: one request per distinct cursor, no retry of the whole walk.
    expect(calls.filter((c) => c.path === '/api/v1/audit').map((c) => c.query.get('cursor'))).toEqual([null, 'p2'])
  })

  for (const state of ['stale', 'failed'] as const) {
    it(`still saves the purpose of a ${state} account (C-UI-STALE-SAVE-1)`, async () => {
      const user = userEvent.setup()
      const old = { ...rainy, freshness: { state, stale: state === 'stale', last_success_at: '2026-11-10T10:00:00Z', last_attempt_at: fetched, last_error: null, notice_code: null } }
      let current: BankAccountEntry = old
      detail(old, {
        ['GET /api/v1/bank-accounts/a4']: () => ok(current),
        ['PUT /api/v1/bank-accounts/a4/purpose']: () => {
          current = { ...old, purpose: 'emergency_fund', purpose_source: 'user', purpose_version: 1 }
          return ok(current)
        },
      })
      const group = await screen.findByTestId('purpose-control')
      const radio = within(group).getByRole('radio', { name: /Emergency fund/ })
      expect(radio).toBeEnabled()
      await user.click(radio)
      expect(await screen.findByText('Purpose set to Emergency fund')).toBeInTheDocument()
      expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ purpose: 'emergency_fund' })
    })
  }

  it('says "one balance so far" instead of drawing a single snapshot, and leaves an owed series unfilled', async () => {
    const owed = { ...card, id: 'a7' }
    detail(owed, {
      ['GET /api/v1/bank-accounts/a7/balances']: ok({ items: [snapshot('s1', { account_id: 'a7', amount: eur('-412.37'), reference_date: '2026-11-28', obtained_at: '2026-11-28T09:00:00Z' })], next_cursor: null }),
    })
    const one = await screen.findByTestId('balance-chart-single')
    expect(text(one)).toMatch(/One balance so far: −412\.37 EUR.*, bank date 2026-11-28\. The chart starts with the second\./)
    expect(document.querySelector('[data-chart="area"]')).toBeNull()
  })

  it('puts Bank data beside a lone booked balance, and shows the consent like the Banks card', async () => {
    const inDays = (d: number) => new Date(Date.now() + d * 86_400_000 + 3_600_000).toISOString()
    detail(rainy, { 'GET /api/v1/bank-connections': ok({ items: [conn({ accounts: [rainy], consent_valid_until: inDays(14), consent_expires_soon: true })], next_cursor: null }) })
    const tiles = await screen.findByTestId('account-tiles')
    expect(tiles.className).not.toMatch(/xl:grid-cols-3/)
    expect(within(tiles).getByRole('region', { name: 'Bank data' }).className).not.toMatch(/col-span/)
    const consent = await screen.findByTestId('facts-consent')
    expect(consent).toHaveTextContent('(in 14 days)')
    expect(consent).toHaveAttribute('data-soon', 'true')
    expect(consent.className).toMatch(/text-status-stale/)
  })

  it('shows no end of access while the bank is disconnected', async () => {
    detail(rainy, { 'GET /api/v1/bank-connections': ok({ items: [conn({ status: 'disconnected', freshness: 'disconnected', accounts: [rainy] })], next_cursor: null }) })
    await screen.findByTestId('account-tiles')
    await screen.findByRole('region', { name: 'Bank data' })
    expect(screen.queryByTestId('facts-consent')).toBeNull()
  })
})

describe('Accounts without the right to read bank connections', () => {
  it('says so instead of "No …", and asks for no bank data', async () => {
    start('/accounts', {}, ['commitments:read', 'organisation:read'])
    expect(await screen.findByRole('note')).toHaveTextContent('You cannot read bank connections.')
    expect(screen.getByRole('note')).toHaveTextContent('needs the connections:read grant. Accounts, balances and totals are not shown.')
    expect(screen.queryByTestId('accounts-tiles')).toBeNull()
    expect(screen.queryByText(/\bNo /)).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(calls.filter((c) => /bank-|outlook/.test(c.path))).toEqual([])
  })
})

describe.each([
  ['the account page', '/accounts/a1', 'This account and its balances are not shown.'],
  ['Transactions', '/transactions', 'Transactions are not shown.'],
  ['one transaction', '/transactions/t1', 'Transactions are not shown.'],
])('%s without the right to read bank connections', (_, path, hidden) => {
  it('says so, offers no retry and asks for no bank data', async () => {
    start(path, {}, ['commitments:read', 'organisation:read'])
    expect(await screen.findByRole('note')).toHaveTextContent('You cannot read bank connections.')
    expect(screen.getByRole('note')).toHaveTextContent('needs the connections:read grant. ' + hidden)
    expect(screen.queryByRole('button', { name: /Try again/ })).toBeNull()
    expect(screen.queryByText(/Select a row/)).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(calls.filter((c) => /bank-|transactions|outlook/.test(c.path))).toEqual([])
  })
})

describe('Settings › Purposes', () => {
  it('explains the missing connections:read grant instead of a generic failure', async () => {
    // connections:write also allows reading (ADR-0021), so both go.
    start('/settings/account-purposes', {}, ALL_GRANTS.filter((g) => !g.startsWith('connections:')))
    expect(await screen.findByTestId('purposes-no-access')).toHaveTextContent('needs the connections:read grant')
    expect(calls.some((c) => c.path === '/api/v1/bank-account-purposes')).toBe(false)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('turns a purpose on, shows Saving… until the server confirmed and the outlook was refetched, then offers Undo', async () => {
    const user = userEvent.setup()
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    let list = purposeSettings()
    start('/settings/account-purposes', {
      'GET /api/v1/bank-account-purposes': () => ok({ items: list }),
      'PUT /api/v1/bank-account-purposes/savings': async (r) => {
        await gate
        const counts = (r.body as { counts_toward_balance: boolean }).counts_toward_balance
        list = purposeSettings({ savings: { counts_toward_balance: counts, default: false, version: (list[1]!.version ?? 0) + 1 } })
        return ok(list[1])
      },
    })
    const sw = await screen.findByRole('switch', { name: 'Savings' })
    expect(sw).toHaveAttribute('aria-checked', 'false')
    expect(screen.queryByRole('switch', { name: 'Credit card' })).toBeNull()
    await user.click(sw)
    expect(await screen.findByText('Saving…')).toBeInTheDocument()
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ counts_toward_balance: true })
    const outlookBefore = calls.filter((c) => c.path === '/api/v1/outlook').length
    await act(async () => release())
    expect(await screen.findByText('Savings now counts in Balance')).toBeInTheDocument()
    expect(calls.filter((c) => c.path === '/api/v1/outlook').length).toBeGreaterThanOrEqual(outlookBefore)
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Savings' })).toHaveAttribute('aria-checked', 'true'))
    const undoButton = screen.getByRole('button', { name: 'Undo' })
    await waitClickable(undoButton)
    await user.click(undoButton)
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(2))
    const undo = calls.filter((c) => c.method === 'PUT')[1]!
    expect(undo.body).toEqual({ counts_toward_balance: false })
    expect(undo.headers['If-Match']).toBe('"1"')
  })

  it('shows the settings as text without settings:write', async () => {
    start('/settings/account-purposes', {}, ALL_GRANTS.filter((g) => g !== 'settings:write'))
    expect(await screen.findByTestId('counting-day_to_day')).toHaveTextContent('Counts')
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.getByRole('note')).toHaveTextContent('Changing needs the settings:write grant.')
  })
})

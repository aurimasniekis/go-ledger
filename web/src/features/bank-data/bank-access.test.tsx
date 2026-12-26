import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { makeQueryClient } from '@/lib/query'
import { ALL_GRANTS, fail, installApi, ok, renderApp, signedIn, type Handler } from '@/test/fake-api'
import { askedThenQuiet } from '@/test/me-quiet'
import { pillReading } from '@/components/shell/freshness-pill'
import { connectionFreshness, shownFreshness } from '@/features/banking/diagnosis'
import { connection, reconnectRequired, run } from '@/features/banking/fixtures'
import type { BankConnection } from '@/features/banking/types'
import { homeOutlook } from '@/features/home/fixtures'
import { accountsFetch } from '@/features/home/home-model'
import { account, purposeSettings, tx } from './fixtures'
import type { BankAccountEntry } from './types'

// What a bank's access is reads the same on Accounts, the account page, Transactions and the top bar: it is one rule
// (features/banking/diagnosis, the one Bank connections uses). Transactions names a bank once.

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.releasePointerCapture ??= () => {}
  Element.prototype.scrollIntoView ??= () => {}
})
afterEach(() => vi.unstubAllGlobals())

const AT = '2026-11-20T08:00:00Z'
const EARLIER = '2026-11-18T08:00:00Z'
const UNTIL = '2027-03-01T10:00:00Z'

const entry = (id: string, state: BankAccountEntry['freshness']['state'], over: Partial<BankAccountEntry['freshness']> = {}, more: Partial<BankAccountEntry> = {}) =>
  account(id, {
    name: 'Account ' + id,
    connection_id: 'conn-1',
    freshness: { state, stale: state !== 'fresh', last_success_at: AT, last_attempt_at: AT, last_error: null, notice_code: null, ...over },
    ...more,
  })
const refused = { last_error: { kind: 'reconnect_required' as const, code: 'EXPIRED_SESSION' } }
const bank = (over: Partial<BankConnection> = {}) => connection({ id: 'conn-1', institution: { id: 'i1', name: 'Example Bank', country: 'FI' }, consent_valid_until: UNTIL, ...over })

function open(path: string, connections: BankConnection[], accounts: BankAccountEntry[], extra: Record<string, Handler> = {}, grants = ALL_GRANTS, client = makeQueryClient()) {
  installApi({
    ...signedIn(undefined, grants),
    'GET /api/v1/bank-connections': ok({ items: connections, next_cursor: null }),
    'GET /api/v1/bank-accounts': ok({ items: accounts, next_cursor: null }),
    ...Object.fromEntries(accounts.map((a) => ['GET /api/v1/bank-accounts/' + a.id, ok(a)])),
    ...Object.fromEntries(accounts.map((a) => ['GET /api/v1/bank-accounts/' + a.id + '/balances', ok({ items: [], next_cursor: null })])),
    'GET /api/v1/outlook': ok(homeOutlook()),
    'GET /api/v1/bank-account-purposes': ok({ items: purposeSettings() }),
    'GET /api/v1/transactions': ok({ items: [tx('t1', { account_id: accounts[0]!.id })], next_cursor: null }),
    'GET /api/v1/audit': ok({ items: [], next_cursor: null }),
    ...extra,
  })
  return renderApp(path, client)
}
const summary = async () => screen.findByTestId('freshness-summary')
const entries = (el: HTMLElement) => within(el).getAllByRole('listitem').map((li) => li.textContent!.replace(/\s+/g, ' '))

describe('the Transactions freshness summary', () => {
  it('names a bank once: its accounts counted, each state once and worst first, the oldest last success', async () => {
    const north = entry('n', 'stale', {}, { connection_id: 'conn-2', institution: { id: 'i2', name: 'North Bank', country: 'GB' } })
    open(
      '/transactions',
      [bank(), connection({ id: 'conn-2' })],
      [entry('a', 'stale'), north, entry('b', 'failed', { last_success_at: EARLIER }), entry('c', 'stale'), entry('d', 'fresh')],
    )
    const el = await summary()
    const [first, second] = entries(el)
    expect(entries(el)).toHaveLength(2)
    expect(first).toBe('Example Bank, 3 of 4 accounts Refresh failed Stale · oldest last success 2026-11-18 08:00 UTC')
    expect(second).toContain('Account n (North Bank)')
    expect(el).toHaveTextContent('4 of 5 accounts may be out of date')
  })

  it('lets an account the bank no longer reports speak for the bank only when it is alone', async () => {
    const gone = entry('z', 'failed', {}, { no_longer_reported: true })
    open('/transactions', [bank()], [entry('a', 'stale'), entry('b', 'stale'), gone])
    expect(entries(await summary())).toEqual(['Example Bank, 3 accounts Stale 1 No longer reported by the bank · last success 2026-11-20 08:00 UTC'])
  })

  it('gives no "of" while not all accounts are loaded', async () => {
    const all = [entry('a', 'stale'), entry('b', 'stale'), entry('d', 'fresh')]
    open('/transactions', [bank()], all, {
      'GET /api/v1/bank-accounts': (r) => (r.query.get('cursor') ? fail(500, 'internal', 'Boom') : ok({ items: all, next_cursor: 'more' })),
    })
    const el = await summary()
    await waitFor(() => expect(entries(el)[0]).toContain('Example Bank, 2 accounts'))
  })

  it('says how many were never fetched', async () => {
    open('/transactions', [bank()], [entry('a', 'never_refreshed', { last_success_at: null }), entry('b', 'stale')])
    expect(entries(await summary())[0]).toBe('Example Bank, 2 accounts Stale Not fetched yet · 1 never fetched · oldest last success 2026-11-20 08:00 UTC')
  })
})

describe('a refresh refused for want of access', () => {
  // The connection is still active and only the account's own refusal says it.
  const failed = entry('a', 'failed', refused)

  it('reads Reconnect needed on Accounts, the account page and Transactions', async () => {
    let view = open('/accounts', [bank({ accounts: [] })], [failed])
    const row = await screen.findByTestId('account-row')
    await waitFor(() => expect(row).toHaveTextContent('Reconnect needed'))
    expect(row).not.toHaveTextContent('Refresh failed')
    view.unmount()

    view = open('/accounts/a', [bank()], [failed])
    const tiles = await screen.findByTestId('account-tiles')
    expect(tiles).toHaveTextContent('Reconnect needed')
    expect(tiles).not.toHaveTextContent('The last refresh failed')
    expect(screen.getByRole('main')).toHaveTextContent('reconnect needed')
    view.unmount()

    open('/transactions', [bank()], [failed])
    expect(entries(await summary())[0]).toContain('Reconnect needed')
  })

  it('reads so from the account alone while the bank connections cannot be read', async () => {
    const unread = { 'GET /api/v1/bank-connections': fail(500, 'internal', 'Boom') }
    const view = open('/accounts', [], [failed], unread)
    const row = await screen.findByTestId('account-row')
    await waitFor(() => expect(row).toHaveTextContent('Reconnect needed'))
    view.unmount()

    open('/accounts/a', [], [failed], unread)
    expect(await screen.findByTestId('account-tiles')).toHaveTextContent('Reconnect needed')
  })

  it('reads so on the totals', () => {
    const a = { ...homeOutlook().accounts[0]!, connection_id: 'conn-1' }
    a.freshness = { ...a.freshness, state: 'failed', last_error_kind: 'reconnect_required' }
    expect(accountsFetch([a])).toBe('reconnect')
  })

  it('no longer asks to reconnect once access was renewed: stale until a refresh succeeds, on both screens', async () => {
    const renewed = bank({ consent_granted_at: '2026-11-21T07:00:00Z', freshness: 'failed', last_refresh_run: run({ started_at: AT, outcome: 'failed', error: refused.last_error }) })
    expect(shownFreshness(failed.freshness, 'reconnect_required', renewed)).toBe('stale')
    const view = open('/accounts', [renewed], [failed])
    const row = await screen.findByTestId('account-row')
    await waitFor(() => expect(row).toHaveTextContent('Stale'))
    expect(row).not.toHaveTextContent('Reconnect needed')
    expect(screen.getByTestId('bank-row')).toHaveTextContent('Stale')
    view.unmount()
    open('/transactions', [renewed], [failed])
    const el = await summary()
    await waitFor(() => expect(el).toHaveTextContent('Stale'))
    expect(el).not.toHaveTextContent('Reconnect needed')
    expect(pillReading([renewed], { online: true, now: Date.parse(AT), timeZone: 'UTC' }).state).not.toBe('reconnect')
  })
})

describe('the end of a consent', () => {
  const withdrawn = reconnectRequired({ id: 'conn-1', consent_valid_until: UNTIL, accounts: [] })
  const gone = entry('a', 'reconnect_required', refused, { connection_status: 'reconnect_required' })
  // Access is refused by the last refresh before the stored status says so: Bank connections reads it from the run.
  const byRun = bank({ freshness: 'failed', last_refresh_run: run({ outcome: 'failed', error: refused.last_error }), accounts: [] })

  it.each([
    ['withdrawn', withdrawn, gone],
    ['refused by the last refresh', byRun, entry('a', 'failed', refused)],
  ])('is not shown for access %s, on the Banks card or the account page', async (_, c, a) => {
    expect(connectionFreshness(c)).toBe('reconnect_required')
    const view = open('/accounts', [c], [a])
    const row = await screen.findByTestId('bank-row')
    expect(row).toHaveTextContent('Reconnect needed')
    expect(within(row).getByRole('link', { name: /^Reconnect / })).toBeInTheDocument()
    expect(screen.queryByTestId('bank-consent')).toBeNull()
    view.unmount()
    open('/accounts/a', [c], [a])
    const facts = await screen.findByTestId('bank-facts')
    await screen.findByText('Reconnect needed', { selector: '[data-chip] *' })
    expect(facts).not.toHaveTextContent('Access until')
    expect(screen.queryByTestId('facts-consent')).toBeNull()
  })

  it('reads "Access ran out" once its date has passed, as on Bank connections', async () => {
    open('/accounts', [bank({ consent_valid_until: '2026-01-05T10:00:00Z', accounts: [] })], [entry('a', 'fresh')])
    const line = await screen.findByTestId('bank-consent')
    expect(line).toHaveTextContent('Access ran out 2026-01-05')
    expect(line).not.toHaveTextContent('ends today')
  })
})

describe('Refresh all on the Banks card', () => {
  const REFRESH = { name: 'Refresh all' }
  const ended = (id: string) => reconnectRequired({ id, accounts: [] })
  // Still active: only its last refresh says that access has ended.
  const byRun = bank({ id: 'conn-3', freshness: 'failed', last_refresh_run: run({ outcome: 'failed', error: refused.last_error }), accounts: [] })

  it('is not offered while every bank needs reconnecting, which it cannot help', async () => {
    open('/accounts', [ended('conn-1'), byRun], [entry('a', 'reconnect_required', refused)])
    await waitFor(() => expect(screen.getAllByTestId('bank-row')).toHaveLength(2))
    for (const row of screen.getAllByTestId('bank-row')) expect(within(row).getByRole('link', { name: /^Reconnect / })).toBeInTheDocument()
    expect(screen.queryByRole('button', REFRESH)).toBeNull()
  })

  it('stays while one bank can be refreshed', async () => {
    open('/accounts', [ended('conn-1'), bank({ id: 'conn-2', accounts: [] })], [entry('a', 'fresh')])
    expect(await screen.findByRole('button', REFRESH)).toBeEnabled()
  })
})

describe('access that has ended, where only the connection says so', () => {
  // The account still reads stale: its own fetch has not been refused yet.
  const ended = reconnectRequired({ id: 'conn-1', accounts: [] })
  const stale = entry('a', 'stale')
  const outlook = () => {
    const o = homeOutlook()
    const accounts = o.accounts.map((a) => ({ ...a, freshness: { ...a.freshness, state: 'stale' as const, stale: true } }))
    return ok({ ...o, accounts })
  }

  it('reads so for any account of that bank', () => {
    expect(shownFreshness(stale.freshness, undefined, ended)).toBe('reconnect_required')
  })

  it.each([
    ['Home', '/', 'balance-meta'],
    ['Accounts', '/accounts', 'balance-meta-EUR'],
    ['Outlook', '/outlook', 'outlook-balance-meta-EUR'],
  ])('reads so on the totals of %s', async (_, path, testId) => {
    open(path, [ended], [stale], { 'GET /api/v1/outlook': outlook() })
    const line = await screen.findByTestId(testId)
    // Home and Accounts name the state in the tile's chip, Outlook in the line itself.
    const total = () => (path === '/outlook' ? line : screen.getByTestId(testId).closest<HTMLElement>('.rounded-card')!)
    await waitFor(() => expect(total()).toHaveTextContent(/reconnect needed/i))
  })

  it('reads so in the transaction panel', async () => {
    const t = tx('t1', { account_id: 'a', freshness: { state: 'stale', stale: true, account_last_success_at: AT, last_seen_at: AT, reported: true, no_longer_reported_at: null } })
    open('/transactions/t1', [ended], [stale], { 'GET /api/v1/transactions/t1': ok(t) })
    const panel = await screen.findByTestId('transaction-panel')
    await waitFor(() => expect(panel).toHaveTextContent('Reconnect needed'))
    expect(panel).not.toHaveTextContent('Stale')
  })
})

describe('after a renewal', () => {
  const renewed = (over: Partial<BankConnection> = {}) =>
    bank({ consent_granted_at: '2026-11-21T07:00:00Z', freshness: 'failed', last_refresh_run: run({ started_at: AT, outcome: 'failed', error: refused.last_error }), ...over })

  it.each([
    ['fetched before', AT, 'The figures are from before the renewal.'],
    ['never fetched', null, 'Access is renewed, but nothing has been fetched from this account yet.'],
  ])('speaks of figures only when there are some (%s): account page and transaction panel', async (_, lastSuccess, note) => {
    const a = entry('a', 'failed', { ...refused, last_success_at: lastSuccess })
    const view = open('/accounts/a', [renewed()], [a])
    const tiles = await screen.findByTestId('account-tiles')
    await waitFor(() => expect(tiles).toHaveTextContent(note))
    if (!lastSuccess) expect(tiles).not.toHaveTextContent('before the renewal')
    view.unmount()

    const t = tx('t1', { account_id: 'a', freshness: { state: 'reconnect_required', stale: true, account_last_success_at: lastSuccess, last_seen_at: AT, reported: true, no_longer_reported_at: null } })
    open('/transactions/t1', [renewed()], [a], { 'GET /api/v1/transactions/t1': ok(t) })
    const panel = await screen.findByTestId('transaction-panel')
    await waitFor(() => expect(panel).toHaveTextContent(note))
    expect(panel).toHaveTextContent(lastSuccess ? 'Stale' : 'Not fetched yet')
    if (!lastSuccess) expect(panel).not.toHaveTextContent('before the renewal')
  })

  it('does not ask for a second renewal for an account a run of the old access reached afterwards', () => {
    const late = entry('a', 'failed', { ...refused, last_attempt_at: '2026-11-21T07:05:00Z' })
    const c = renewed({ accounts: [late] })
    expect(connectionFreshness(c)).toBe('stale')
    expect(shownFreshness(late.freshness, 'reconnect_required', c)).toBe('stale')
  })

  it.each([
    ['with connections:write', ALL_GRANTS, 'There are no figures yet. Refresh to fetch them.', 'refresh to fetch new data.'],
    ['without it', ALL_GRANTS.filter((g) => g !== 'connections:write'), 'There are no figures yet.', 'nothing was fetched yet.'],
  ])('says on Bank connections that nothing was fetched yet, %s', async (_, grants, text, line) => {
    const never = entry('a', 'failed', { ...refused, last_success_at: null })
    open('/connections', [renewed({ accounts: [never] })], [never], {}, grants)
    const card = await screen.findByRole('article')
    expect(within(card).getByText('Access is renewed, but nothing was fetched yet')).toBeInTheDocument()
    expect(within(card).getByText(text)).toBeInTheDocument()
    expect(within(card).getAllByText('Not fetched yet').length).toBeGreaterThan(0)
    expect(screen.getByRole('main')).toHaveTextContent('Example Bank: ' + line)
    expect(screen.getByRole('main')).not.toHaveTextContent('before the renewal')
    expect(screen.getByRole('main')).not.toHaveTextContent('Not fetched since renewal')
  })
})

describe.each([
  ['Transactions', '/transactions', /Could not load transactions/],
  ['the account page', '/accounts/a1', /Account a1/],
  ['Accounts', '/accounts', /Account a1/],
])('%s when /me fails', (_, path, shown) => {
  // Without the answer the page cannot tell its grants. It must not ask /me again and again: each time its gate's
  // children mounted and asked, the gate hid them and asked once more. Retries are off here so the count is exact;
  // with the default retries a 500 or a lost connection is tried three times per mount, and that stops too.
  it.each(['403', '500', 'a lost connection'])('stops asking for /me after %s', async (kind) => {
    let asked = 0
    const me: Handler = () => {
      asked++
      if (kind === 'a lost connection') throw new TypeError('Failed to fetch')
      return kind === '403' ? fail(403, 'forbidden', 'You may not do that.') : fail(500, 'internal', 'boom')
    }
    const client = makeQueryClient()
    client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } })
    open(path, [bank()], [entry('a1', 'fresh')], { 'GET /api/v1/me': me }, ALL_GRANTS, client)
    await askedThenQuiet(() => asked, client)
    expect(await screen.findAllByText(shown)).not.toHaveLength(0)
  })
})

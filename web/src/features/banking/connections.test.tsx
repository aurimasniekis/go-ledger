import { act, render, screen, waitFor, within } from '@testing-library/react'
import { createBrowserHistory } from '@tanstack/react-router'
import { App } from '@/App'
import { asksAndKeeps, closedUnasked, closesAtOnce, discards } from '@/test/close-question'
import userEvent from '@testing-library/user-event'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fail, installApi, ok, renderApp, signedIn, ALL_GRANTS, type Handler, type Reply } from '@/test/fake-api'
import { setCsrfToken } from '@/lib/api'
import { makeQueryClient } from '@/lib/query'
import { bankDataKey } from '@/features/bank-data/api'
import { def } from '@/features/organisation/fixtures'
import { outlookKey } from '@/features/outlook/api'
import { account, application, connection, outage, reconnectRequired, run } from './fixtures'
import { REFRESH_POLL_MS } from './api'
import { cooldownMinutes } from './connection-card'
import { goToBank } from './redirect'

vi.mock('./redirect', async (orig) => ({ ...(await orig<typeof import('./redirect')>()), goToBank: vi.fn() }))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.mocked(goToBank).mockReset()
  setCsrfToken(null)
})
beforeEach(() => vi.mocked(goToBank).mockReset())

const list = (items = [connection()]) => ({ 'GET /api/v1/bank-connections': ok({ items, next_cursor: null }) })
// Amounts use fixed-separator grouping (D38-3a) and appear visually and for screen readers.
const BALANCE = /1 250\.40 EUR/
const ONE = '/api/v1/bank-connections/01JD3Y4C8V9M2Q7W5R6T0XZC01'
const card = async (name: string) => within(await screen.findByRole('article', { name }))

/** One labelled fact of a card: the label with its value. */
const fact = (c: Awaited<ReturnType<typeof card>>, label: string) => c.getAllByText(label, { selector: 'dt' })[0]!.parentElement!
const choose = async (user: ReturnType<typeof userEvent.setup>, bank: string, item: string) => {
  await user.click(screen.getByRole('button', { name: 'Actions for ' + bank }))
  await user.click(await screen.findByRole('menuitem', { name: item }))
}

// A 404 that is not Ledger's: a proxy with no route to it, or somebody else's error body.
const foreign = [
  ['without an error body', () => ({ status: 404, json: {} })],
  ['with another code', () => fail(404, 'route_not_found', 'no route')],
] as const

describe('bank connections page', () => {
  it('answers first whether the bank data is current, then lists the banks with their dates', async () => {
    installApi({ ...signedIn(), ...list() })
    renderApp('/connections')
    expect(await screen.findByRole('heading', { name: 'Your bank data is current' })).toBeInTheDocument()
    const c = await card('Fake Bank')
    expect(c.getByText('Fresh')).toBeInTheDocument()
    expect(c.getByText('Sandbox, simulated bank')).toBeInTheDocument()
    expect(fact(c, 'Bank date')).toHaveTextContent('2026-11-20')
    expect(fact(c, 'Access until')).toHaveTextContent('2027-03-30')
    expect(fact(c, 'Next fetch')).toHaveTextContent('Not planned')
  })

  it('shows every account with its balances, bank date and last fetch, and all of it in its details', async () => {
    const user = userEvent.setup()
    installApi({ ...signedIn(), ...list() })
    renderApp('/connections')
    const c = await card('Fake Bank')
    await user.click(c.getByText(/^1 account/))
    const row = within(c.getByRole('table', { name: 'Accounts at Fake Bank' }))
    // Amounts are shown as exact decimal text with their currency.
    expect(c.getByRole('table')).toHaveTextContent(BALANCE)
    expect(row.getByText(/^Available/)).toHaveTextContent(/1 180\.40 EUR/)
    expect(row.getByRole('link', { name: /Everyday/ })).toHaveAttribute('href', '/accounts/01JD3Y4C8V9M2Q7W5R6T0XZA01')
    await user.click(row.getByRole('button', { name: 'Actions for Everyday' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Account details' }))
    const sheet = within(await screen.findByRole('dialog', { name: /Everyday/ }))
    expect(sheet.getByText('Booked')).toBeInTheDocument()
    expect(sheet.getByText('bank date not given')).toBeInTheDocument() // the available balance has none
    expect(sheet.getByText('Last success')).toBeInTheDocument()
  })

  it('does not invent a balance when the bank reported none', async () => {
    installApi({ ...signedIn(), ...list([connection({ accounts: [account({ balances: [], currency: 'XXX' })] })]) })
    renderApp('/connections')
    const c = await card('Fake Bank')
    expect(c.getByText('Bank date unknown')).toBeInTheDocument()
    expect(c.getByText('The bank reported no balance for 1 account')).toBeInTheDocument()
    expect(c.getAllByText('No balance reported').length).toBeGreaterThan(0)
    expect(c.queryByText(/0\.00/)).toBeNull()
    expect(c.getAllByText(/several currencies/).length).toBeGreaterThan(0)
  })

  it('opens the organisation of an account from its menu, also without a balance', async () => {
    const user = userEvent.setup()
    installApi({
      ...signedIn(),
      ...list([connection({ accounts: [account(), account({ id: 'A2', name: 'Savings', balances: [] })] })]),
      'GET /api/v1/accounts/A2/organisation': ok({ object_type: 'account', object_id: 'A2', category: null, labels: [], removed_labels: [], buckets: [] }),
    })
    renderApp('/connections')
    const c = await card('Fake Bank')
    const table = within(c.getByRole('table'))
    await user.click(table.getByRole('button', { name: 'Actions for Savings' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Organise' }))
    expect(await screen.findByRole('dialog', { name: 'Organise Savings' })).toBeInTheDocument()
  })

  it('makes reconnect and retry visibly and functionally distinct, the bank that needs the person first', async () => {
    installApi({
      ...signedIn(),
      ...list([outage({ id: 'B', institution: { id: 'b', name: 'A Outage Bank', country: 'FI' } }), reconnectRequired({ id: 'A', institution: { id: 'a', name: 'Consent Bank', country: 'FI' } })]),
    })
    renderApp('/connections')
    const rc = await card('Consent Bank')
    const out = await card('A Outage Bank')
    expect(screen.getByRole('heading', { name: '1 bank needs you' })).toBeInTheDocument()
    expect(screen.getAllByRole('article').map((a) => within(a).getByRole('heading', { level: 2 }).textContent)).toEqual(['Consent Bank', 'A Outage Bank'])

    expect(rc.getByText('Reconnect needed')).toBeInTheDocument()
    expect(rc.getByText('EXPIRED_SESSION')).toBeInTheDocument()
    expect(rc.getByRole('button', { name: 'Reconnect bank' })).toBeInTheDocument()
    expect(rc.queryByRole('button', { name: /Try again|Refresh/ })).toBeNull()
    expect(rc.getByText(/Trying again will not help/)).toBeInTheDocument()

    expect(out.getByText('Refresh failed')).toBeInTheDocument()
    expect(out.getByText('TIMEOUT')).toBeInTheDocument()
    expect(out.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(out.queryByRole('button', { name: /Reconnect/ })).toBeNull()
    expect(out.getByText(/Your access is fine and nothing was lost/)).toHaveTextContent('Ledger tries again by itself')
    expect(out.queryByText('Reconnect needed')).toBeNull()
  })

  it('says "Refresh failed" on the row of an account that failed alone', async () => {
    const user = userEvent.setup()
    const f = account().freshness
    const broken = account({ id: 'A2', name: 'Savings', freshness: { ...f, state: 'failed', stale: true, last_error: { kind: 'retryable', code: 'TIMEOUT' } } })
    installApi({ ...signedIn(), ...list([connection({ freshness: 'failed', accounts: [account(), broken] })]) })
    renderApp('/connections')
    const c = await card('Fake Bank')
    await user.click(c.getByText(/^2 accounts/))
    const row = within(c.getByRole('table')).getByRole('link', { name: /Savings/ }).closest('tr')!
    expect(within(row).getByText('Refresh failed')).toBeInTheDocument()
  })

  // The last fetch brought no account, so only the connection's own time tells of it; the failed try is later.
  const emptyFetch = '2026-11-18T06:30:00Z'
  const gone = account({ no_longer_reported: true, freshness: { ...account().freshness, last_success_at: '2026-11-15T09:00:00Z' } })

  it.each([
    ['never reported an account', []],
    ['reports none of its accounts any more', [gone]],
  ])('gives the last successful fetch as "Fetched" when the latest refresh failed and the bank %s', async (_, accounts) => {
    installApi({ ...signedIn(), ...list([outage({ accounts, last_success_at: emptyFetch })]) })
    renderApp('/connections')
    const c = await card('Fake Bank')
    const when = fact(c, 'Fetched').querySelector('dd time') ?? fact(c, 'Fetched').querySelector('time')
    expect(when).toHaveAttribute('dateTime', emptyFetch)
  })

  it('says "Not yet" for a bank that was never fetched', async () => {
    installApi({ ...signedIn(), ...list([outage({ accounts: [], last_success_at: null })]) })
    renderApp('/connections')
    expect(fact(await card('Fake Bank'), 'Fetched')).toHaveTextContent('Not yet')
  })

  it('keeps the last good data visible with its age when access is gone', async () => {
    installApi({ ...signedIn(), ...list([reconnectRequired()]) })
    renderApp('/connections')
    const c = await card('Fake Bank')
    expect(c.getByRole('table')).toHaveTextContent(BALANCE)
    expect(fact(c, 'Access')).toHaveTextContent('Ended')
    expect(fact(c, 'Bank date')).toHaveTextContent('2026-11-20')
  })

  it('does not promise another try when none is planned', async () => {
    installApi({ ...signedIn(), ...list([outage({ schedule: null })]) })
    renderApp('/connections')
    const c = await card('Fake Bank')
    expect(c.getByText(/Trying again later can work/)).toBeInTheDocument()
    expect(screen.queryByText(/by itself/)).toBeNull()
  })

  it('shows stale data that has not failed, and offers a refresh', async () => {
    const stale = account({ freshness: { ...account().freshness, state: 'stale', stale: true, last_success_at: '2026-11-18T08:00:00Z' } })
    installApi({ ...signedIn(), ...list([connection({ freshness: 'stale', accounts: [stale] })]) })
    renderApp('/connections')
    const c = await card('Fake Bank')
    expect(c.getByText('Stale')).toBeInTheDocument()
    expect(c.getByText(/Last fetched/)).toBeInTheDocument()
    expect(c.getByRole('button', { name: 'Refresh now' })).toBeEnabled()
  })

  it('shows pending, refused, never-fetched, partial and disconnected banks in words', async () => {
    const named = (id: string, name: string, over: Parameters<typeof connection>[0]) => connection({ id, institution: { id, name, country: 'FI' }, ...over })
    installApi({
      ...signedIn(),
      ...list([
        named('P', 'Pending Bank', { status: 'pending', accounts: [], last_refresh_run: null }),
        named('F', 'Refused Bank', { status: 'failed', last_error: { kind: 'permanent', code: 'consent_refused' }, accounts: [], last_refresh_run: null }),
        named('D', 'Gone Bank', { status: 'disconnected' }),
        named('N', 'New Bank', { accounts: [], last_refresh_run: null, freshness: 'never_refreshed' }),
        named('X', 'Partial Bank', { freshness: 'failed', last_refresh_run: run({ outcome: 'partial', accounts_failed: 1 }) }),
        named('E', 'Empty Bank', { accounts: [] }),
      ]),
    })
    renderApp('/connections')
    expect((await card('Pending Bank')).getByText('Waiting for the bank')).toBeInTheDocument()
    expect((await card('Pending Bank')).getByRole('button', { name: 'Remove entry' })).toBeInTheDocument()
    const f = await card('Refused Bank')
    expect(f.getByText('Could not connect')).toBeInTheDocument()
    expect(f.getByText(/Nothing was connected/)).toBeInTheDocument()
    expect((await card('New Bank')).getByRole('button', { name: 'Fetch accounts' })).toBeInTheDocument()
    expect((await card('Partial Bank')).getByText('1 account could not be fetched')).toBeInTheDocument()
    expect((await card('Empty Bank')).getByText('The bank reported no accounts')).toBeInTheDocument()
    // A bank disconnected by choice is no fault: a quiet row after the others, with its data kept.
    const off = within(screen.getByRole('region', { name: /Not connected/ }))
    expect(off.getByText('Disconnected')).toBeInTheDocument()
    expect(off.getByText(/1 account kept, not counted/)).toBeInTheDocument()
    expect(off.getByRole('button', { name: /Reconnect bank/ })).toBeInTheDocument()
    expect(screen.queryByRole('article', { name: 'Gone Bank' })).toBeNull()
  })

  it('a bank whose application is off says so, links to it and says that its balances still count', async () => {
    installApi({ ...signedIn(), ...list([connection({ status: 'disconnected', freshness: 'disconnected', schedule: { state: 'no_provider', next_attempt_at: null, consecutive_failures: 0 } })]) })
    renderApp('/connections')
    const off = within(await screen.findByRole('region', { name: /Not connected/ }))
    expect(off.getByText('Application off')).toBeInTheDocument()
    expect(off.getByText('Application off').querySelector('svg')).toHaveClass('lucide-power-off')
    expect(off.getByText(/is turned off/)).toHaveTextContent('nothing new is fetched until it is turned on again.')
    expect(off.getByText(/Its last balances still count/)).toBeInTheDocument()
    expect(off.getByRole('link', { name: 'Bank applications' })).toHaveAttribute('href', '/settings/bank-applications')
    expect(off.queryByRole('button', { name: /Reconnect/ })).toBeNull()
  })

  it.each([
    [ALL_GRANTS, 'so this bank cannot be reconnected. Turn it on first.'],
    [ALL_GRANTS.filter((g) => g !== 'connections:write'), 'so this bank cannot be reconnected until it is turned on again.'],
  ])('shows a bank you disconnected as Disconnected also while its application is off', async (grants, words) => {
    installApi({
      ...signedIn(undefined, grants),
      ...list([connection({ status: 'disconnected', freshness: 'disconnected', accounts: [account(), account({ id: 'A2', name: 'Savings' })] })]),
      'GET /api/v1/bank-applications': ok({ items: [application({ name: 'other' })] }),
    })
    renderApp('/connections')
    const off = within(await screen.findByRole('region', { name: /Not connected/ }))
    await off.findByRole('link', { name: 'Bank applications' })
    expect(off.getByText('Disconnected')).toBeInTheDocument()
    expect(off.queryByText('Application off')).toBeNull()
    expect(off.getByText(/is turned off/)).toHaveTextContent('2 accounts kept, not counted. Its bank application fake-app is turned off, ' + words)
  })

  it('does not offer a reconnect that cannot work while the application is off', async () => {
    installApi({ ...signedIn(), ...list([reconnectRequired()]), 'GET /api/v1/bank-applications': ok({ items: [application({ name: 'other' })] }) })
    renderApp('/connections')
    const c = await card('Fake Bank')
    expect(await c.findByText('Access has ended, and the bank application is off')).toBeInTheDocument()
    expect(c.getByRole('link', { name: 'Bank applications' })).toBeInTheDocument()
    expect(c.queryByRole('button', { name: /Reconnect/ })).toBeNull()
    // Access that ended reads as on every other screen; only the band says that the application comes first.
    const band = c.getByRole('alert')
    expect(band).toHaveTextContent('Access has ended, and the bank application is off')
    expect(band.querySelector('svg')).toHaveClass('lucide-link-2-off')
    expect(c.getByText('Reconnect needed').querySelector('svg')).toHaveClass('lucide-link-2-off')
    expect(c.queryByText('Application off')).toBeNull()
  })

  it('lists a bank whose application is off before a disconnected one', async () => {
    const off = (id: string, name: string, over: Parameters<typeof connection>[0]) => connection({ id, institution: { id, name, country: 'FI' }, status: 'disconnected', freshness: 'disconnected', ...over })
    installApi({ ...signedIn(), ...list([off('a', 'Alpha Bank', { schedule: null }), off('z', 'Zeta Bank', { schedule: { state: 'no_provider', next_attempt_at: null, consecutive_failures: 0 } })]) })
    renderApp('/connections')
    const region = await screen.findByRole('region', { name: /Not connected/ })
    expect(region.textContent!.indexOf('Zeta Bank')).toBeLessThan(region.textContent!.indexOf('Alpha Bank'))
  })

  it('refreshes on request, says it is not done yet, then shows what came back', async () => {
    const user = userEvent.setup()
    let release: (v: unknown) => void = () => {}
    const gate = new Promise((r) => (release = r))
    let refreshed = false
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/bank-connections': () => ok({ items: [refreshed ? connection({ version: 4, last_refresh_run: run({ id: 'R2' }) }) : connection()], next_cursor: null }),
      [`POST ${ONE}/refresh`]: async () => {
        await gate
        refreshed = true
        return ok(connection({ version: 4 }))
      },
    })
    renderApp('/connections')
    const c = await card('Fake Bank')
    await user.click(c.getByRole('button', { name: 'Refresh Fake Bank' }))
    expect(await c.findByText(/nothing below changes until it ends/)).toBeInTheDocument()
    expect(c.getByRole('button', { name: 'Refreshing… Fake Bank' })).toBeDisabled()
    // The page's answer says the same as the card.
    expect(screen.getByRole('heading', { name: 'Getting new bank data' })).toBeInTheDocument()
    release(null)
    await waitFor(() => expect(c.queryByText(/nothing below changes until it ends/)).toBeNull())
    expect(calls.filter((x) => x.method === 'POST')).toHaveLength(1)
  })

  it('shows a refresh still running at the deadline and polls until it ends (D40.4)', async () => {
    const user = userEvent.setup()
    const running = connection({ refresh_running: true, last_refresh_run: run({ id: 'R3', outcome: 'running', started_at: connection().as_of, finished_at: null }) })
    let polls = -1 // -1: nothing requested yet
    installApi({
      ...signedIn(),
      'GET /api/v1/bank-connections': () => {
        if (polls >= 0) polls++
        if (polls < 0) return ok({ items: [connection()], next_cursor: null })
        return ok({ items: [polls <= 2 ? running : connection({ version: 5, last_refresh_run: run({ id: 'R3' }) })], next_cursor: null })
      },
      [`POST ${ONE}/refresh`]: () => {
        polls = 0
        return ok(running)
      },
    })
    renderApp('/connections')
    const c = await card('Fake Bank')
    await user.click(c.getByRole('button', { name: 'Refresh Fake Bank' }))
    expect(await c.findByText('Refreshing')).toBeInTheDocument()
    await waitFor(() => expect(c.queryByText('Refreshing')).toBeNull())
    expect(c.getByRole('button', { name: 'Refresh Fake Bank' })).toBeEnabled()
  })

  it('turns a refresh that failed at the bank into the retry state, not a reconnect, and keeps the focus in the card', async () => {
    const user = userEvent.setup()
    let after = false
    installApi({
      ...signedIn(),
      'GET /api/v1/bank-connections': () => ok({ items: [after ? outage() : connection()], next_cursor: null }),
      [`POST ${ONE}/refresh`]: () => {
        after = true
        return ok(outage())
      },
    })
    renderApp('/connections')
    const c = await card('Fake Bank')
    await user.click(c.getByRole('button', { name: 'Refresh Fake Bank' }))
    expect(await c.findByText('Refresh failed')).toBeInTheDocument()
    expect(c.queryByRole('button', { name: /Reconnect/ })).toBeNull()
    expect(c.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    await waitFor(() => expect(c.getByRole('heading', { name: 'Fake Bank' })).toHaveFocus())
  })

  it.each([
    [409, 'refresh_in_progress', 'already running'],
    [429, 'refresh_cooldown', 'refreshed a moment ago'],
  ])('explains a refresh the server did not start (%s %s) and keeps the data', async (status, code, words) => {
    const user = userEvent.setup()
    installApi({ ...signedIn(), ...list(), [`POST ${ONE}/refresh`]: fail(status, code, 'no') })
    renderApp('/connections')
    const c = await card('Fake Bank')
    await user.click(c.getByRole('button', { name: 'Refresh Fake Bank' }))
    expect(await c.findByRole('alert')).toHaveTextContent(words)
    expect(c.getByRole('table')).toHaveTextContent(BALANCE)
  })

  it('disables Refresh during the cooldown, says how long, and enables it when it has run out (D-B6c)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      installApi({ ...signedIn(), ...list([connection({ as_of: '2026-11-22T09:00:00Z', refresh_available_at: '2026-11-22T09:01:10Z' })]) })
      renderApp('/connections')
      const c = await card('Fake Bank')
      const btn = c.getByRole('button', { name: 'Refresh Fake Bank' })
      expect(btn).toBeDisabled()
      // 1 min 10 s left rounds up: never "0 min" while it is still refused.
      expect(btn).toHaveAccessibleDescription('Refreshed just now. You can refresh again in 2 min.')
      await vi.advanceTimersByTimeAsync(71_000)
      await waitFor(() => expect(c.getByRole('button', { name: 'Refresh Fake Bank' })).toBeEnabled())
    } finally {
      vi.useRealTimers()
    }
  })

  it('counts the cooldown in whole minutes, rounded up, from the server clock', () => {
    const c = { as_of: '2026-11-22T09:00:00Z', refresh_available_at: '2026-11-22T09:05:00Z' }
    expect(cooldownMinutes(c, 0)).toBe(5)
    expect(cooldownMinutes(c, 60_000)).toBe(4)
    expect(cooldownMinutes(c, 4 * 60_000 + 59_000)).toBe(1)
    expect(cooldownMinutes(c, 5 * 60_000)).toBe(0)
    expect(cooldownMinutes({ ...c, refresh_available_at: null }, 0)).toBe(0)
  })

  it('after a renewal says that nothing was fetched since, and offers the refresh', async () => {
    const failed = run({ outcome: 'failed', started_at: '2026-11-22T08:00:00Z', error: { kind: 'reconnect_required', code: 'EXPIRED_SESSION' } })
    installApi({ ...signedIn(), ...list([connection({ as_of: '2026-11-22T09:00:00Z', consent_granted_at: '2026-11-22T08:50:00Z', last_refresh_run: failed })]) })
    renderApp('/connections')
    const c = await card('Fake Bank')
    expect(c.getByText('Access is renewed, but nothing was fetched since')).toBeInTheDocument()
    expect(c.getByRole('button', { name: 'Refresh now' })).toBeEnabled()
  })

  it('starts a reconnect and sends the browser to the bank', async () => {
    const user = userEvent.setup()
    installApi({ ...signedIn(), ...list([reconnectRequired()]), [`POST ${ONE}/reconnect`]: ok({ connection: reconnectRequired(), authorization_url: 'https://bank.example/authorize?state=s1' }) })
    renderApp('/connections')
    const c = await card('Fake Bank')
    await user.click(c.getByRole('button', { name: 'Reconnect bank' }))
    await waitFor(() => expect(goToBank).toHaveBeenCalledWith('https://bank.example/authorize?state=s1'))
  })

  it('says why the bank could not be opened, in the words of the connect sheet, by its button', async () => {
    const user = userEvent.setup()
    const down = { status: 503, json: { code: 'bank_unavailable', message: 'the provider is not available right now (ASPSP_ERROR); try again later', provider_code: 'ASPSP_ERROR', request_id: 'r' } }
    installApi({ ...signedIn(), ...list([reconnectRequired()]), [`POST ${ONE}/reconnect`]: down })
    renderApp('/connections')
    const c = await card('Fake Bank')
    await user.click(c.getByRole('button', { name: 'Reconnect bank' }))
    const said = await c.findByText(/Your bank could not be opened: the provider is not available right now.*Nothing was lost; try again later\./)
    // In the block of the band with the button, not after the facts (e2e/bank-connections checks where that is drawn).
    expect(within(said.closest<HTMLElement>('.order-1')!).getByRole('button', { name: 'Reconnect bank' })).toBeInTheDocument()
  })

  it('a bank that is not connected says why it could not be opened in the same words', async () => {
    const user = userEvent.setup()
    installApi({ ...signedIn(), ...list([connection({ status: 'disconnected', freshness: 'disconnected' })]), [`POST ${ONE}/reconnect`]: fail(503, 'bank_unavailable', 'the provider is not available right now; try again later') })
    renderApp('/connections')
    await user.click(await screen.findByRole('button', { name: 'Reconnect bank Fake Bank' }))
    expect(await screen.findByText(/^Your bank could not be opened: the provider/)).toBeInTheDocument()
  })

  it('names the last try only when it came after the last success', async () => {
    const user = userEvent.setup()
    const at = (last_success_at: string, last_attempt_at: string) => ({ ...account().freshness, last_success_at, last_attempt_at })
    // The server stamps a successful try a few milliseconds before its success.
    const healthy = account({ freshness: at('2026-11-21T07:48:00.012Z', '2026-11-21T07:48:00.004Z') })
    const failed = account({ id: '01JD3Y4C8V9M2Q7W5R6T0XZA02', name: 'Second', freshness: at('2026-11-21T07:48:00.012Z', '2026-11-21T07:55:00Z') })
    installApi({ ...signedIn(), ...list([connection({ accounts: [healthy, failed] })]) })
    renderApp('/connections')
    const c = await card('Fake Bank')
    await user.click(c.getByText(/^2 accounts/))
    const row = (name: RegExp) => c.getByRole('link', { name }).closest('tr')!
    expect(row(/Everyday/)).not.toHaveTextContent('tried')
    expect(row(/Second/)).toHaveTextContent('tried')
  })

  it('warns before access ends and offers to renew it without hiding Refresh', async () => {
    const soon = new Date(Date.now() + 5 * 86_400_000 + 60_000).toISOString()
    installApi({ ...signedIn(), ...list([connection({ consent_expires_soon: true, consent_valid_until: soon })]) })
    renderApp('/connections')
    const c = await card('Fake Bank')
    expect(screen.getByRole('heading', { name: 'Current, but access ends soon' })).toBeInTheDocument()
    expect(c.getByText(/^Access ends/)).toHaveTextContent('in 5 days')
    expect(c.getByRole('button', { name: 'Renew access' })).toBeInTheDocument()
    expect(c.getByRole('button', { name: 'Refresh Fake Bank' })).toBeInTheDocument()
  })

  it('an access that already ran out is not said to end in the future', async () => {
    installApi({ ...signedIn(), ...list([connection({ consent_expires_soon: true, consent_valid_until: '2026-11-20T08:00:00Z' })]) })
    renderApp('/connections')
    const c = await card('Fake Bank')
    expect(c.getByText(/^Access ran out/)).toBeInTheDocument()
    expect(c.queryByText(/ago, |in -|Access ends/)).toBeNull()
  })

  it('disconnects only after confirmation, with the connection version, and moves the focus with the bank', async () => {
    const user = userEvent.setup()
    let gone = false
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/bank-connections': () => ok({ items: [gone ? connection({ status: 'disconnected', version: 4 }) : connection()], next_cursor: null }),
      [`POST ${ONE}/disconnect`]: () => {
        gone = true
        return ok(connection({ status: 'disconnected', version: 4 }))
      },
    })
    renderApp('/connections')
    await card('Fake Bank')
    await choose(user, 'Fake Bank', 'Disconnect')
    const dialog = within(await screen.findByRole('alertdialog', { name: 'Disconnect Fake Bank?' }))
    expect(dialog.getByRole('list', { name: 'What ends' })).toHaveTextContent('Fetching of new balances and transactions')
    expect(dialog.getByRole('list', { name: 'What stays' })).toHaveTextContent('Payments matched to them')
    expect(dialog.getByRole('list', { name: 'What ends' })).toHaveTextContent('Counting its accounts in Balance, the outlook and the savings and owed totals, until you reconnect')
    expect(dialog.getByRole('list', { name: 'What stays' })).toHaveTextContent('Their last balances, marked as not counted')
    expect(calls.filter((x) => x.method === 'POST')).toHaveLength(0)
    await user.click(dialog.getByRole('button', { name: 'Disconnect bank' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(calls.find((x) => x.method === 'POST')!.headers['If-Match']).toBe('"3"')
    const heading = await screen.findByRole('heading', { name: /Not connected/ })
    await waitFor(() => expect(heading).toHaveFocus())
  })

  it('drops the balances and totals read before a disconnect, so no screen shows them as fresh while it loads', async () => {
    const user = userEvent.setup()
    const client = makeQueryClient()
    installApi({ ...signedIn(), ...list(), [`POST ${ONE}/disconnect`]: ok(connection({ status: 'disconnected', version: 4 })) })
    renderApp('/connections', client)
    await card('Fake Bank')
    const totals = outlookKey(undefined, undefined)
    client.setQueryData(totals, { read: 'before' })
    client.setQueryData([...bankDataKey, 'accounts'], { read: 'before' })
    await choose(user, 'Fake Bank', 'Disconnect')
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Disconnect bank' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(client.getQueryData(totals)).toBeUndefined()
    expect(client.getQueryData([...bankDataKey, 'accounts'])).toBeUndefined()
  })

  it.each([
    [409, 'version_conflict', 'the object was changed by another request', /^Not disconnected: this bank changed since this page was read\. It is still connected/],
    [503, 'bank_unavailable', 'the bank or provider is not available right now (ASPSP_ERROR); try again later', /\(ASPSP_ERROR\), so access at the bank may still be open\. Nothing changed/],
  ])('keeps the dialog and the bank as they were when the disconnect is refused (%s %s)', async (status, code, message, words) => {
    const user = userEvent.setup()
    installApi({ ...signedIn(), ...list(), [`GET ${ONE}`]: ok(connection({ version: 4 })), [`POST ${ONE}/disconnect`]: fail(status, code, message) })
    renderApp('/connections')
    await card('Fake Bank')
    await choose(user, 'Fake Bank', 'Disconnect')
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Disconnect bank' }))
    expect(await within(screen.getByRole('alertdialog')).findByRole('alert')).toHaveTextContent(words)
    expect(screen.queryByRole('region', { name: /Not connected/ })).toBeNull()
  })

  it('removes an entry that never connected, in words of its own', async () => {
    const user = userEvent.setup()
    installApi({ ...signedIn(), ...list([connection({ status: 'pending', accounts: [], last_refresh_run: null, consent_granted_at: null, consent_valid_until: null })]) })
    renderApp('/connections')
    const c = await card('Fake Bank')
    await user.click(c.getByRole('button', { name: 'Remove entry' }))
    expect(await screen.findByRole('alertdialog', { name: 'Remove Fake Bank?' })).toHaveTextContent('nothing stored is lost')
  })

  it('offers no changes to a role that can only read connections', async () => {
    const user = userEvent.setup()
    installApi({ ...signedIn(undefined, ALL_GRANTS.filter((g) => g !== 'connections:write')), ...list([reconnectRequired()]) })
    renderApp('/connections')
    const c = await card('Fake Bank')
    expect(screen.getByText('You can read bank connections but not change them.')).toBeInTheDocument()
    // It says what is so, and asks for nothing this person has no button for.
    expect(screen.getByRole('heading', { name: '1 bank needs reconnecting' })).toBeInTheDocument()
    expect(screen.queryByText(/needs you|approve access again/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Connect a bank' })).toBeNull()
    expect(c.queryByRole('button', { name: /Reconnect|Refresh/ })).toBeNull()
    await user.click(c.getByRole('button', { name: 'Actions for Fake Bank' }))
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toEqual(['Connection details'])
  })

  it('says what is so, and asks for nothing, under every band for a role that can only read', async () => {
    const named = (id: string, over: Parameters<typeof connection>[0]) => connection({ id, institution: { id, name: id, country: 'FI' }, ...over })
    const soon = { consent_expires_soon: true, consent_valid_until: '2099-01-01T08:00:00Z' }
    const none = { accounts: [], last_refresh_run: null, freshness: 'never_refreshed' as const }
    installApi({
      ...signedIn(undefined, ['connections:read']),
      ...list([
        reconnectRequired({ id: 'Ended', institution: { id: 'Ended', name: 'Ended', country: 'FI' } }),
        reconnectRequired({ id: 'Off', institution: { id: 'Off', name: 'Off', country: 'FI' }, application: 'gone-app' }),
        named('Soon', soon),
        named('Past', { ...soon, consent_valid_until: '2000-01-01T08:00:00Z' }),
        named('Renewed', { ...reconnectRequired(), id: 'Renewed', institution: { id: 'Renewed', name: 'Renewed', country: 'FI' }, status: 'active', needs_reconnect: false, consent_granted_at: '2026-11-21T10:00:00Z' }),
        named('Planned', { ...none, schedule: { state: 'due', next_attempt_at: '2026-11-21T11:00:00Z', consecutive_failures: 0 } }),
        named('Unplanned', none),
        named('Linked', { accounts: [], account_access: 'linked_only' }),
        named('Bare', { accounts: [] }),
        named('Refused', { status: 'failed', ...none, last_error: { kind: 'permanent', code: 'consent_refused' } }),
        named('Waiting', { status: 'pending', ...none }),
        named('Gone', { status: 'disconnected', freshness: 'disconnected', application: 'gone-app' }),
      ]),
      'GET /api/v1/bank-applications': ok({ items: [application()] }),
    })
    renderApp('/connections')
    const band = async (bank: string) => (await screen.findByRole('article', { name: bank })).querySelector('[role="note"], [role="alert"]')!
    expect(await band('Ended')).toHaveTextContent('Nothing new is fetched until access is approved again at the bank.')
    await waitFor(async () => expect(await band('Off')).toHaveTextContent('Nothing new is fetched until gone-app is turned on and access is approved again at the bank.'))
    expect(await band('Soon')).toHaveTextContent('Nothing new is fetched after that unless access is renewed at the bank.')
    expect(await band('Past')).toHaveTextContent('Nothing new is fetched until access is renewed at the bank.')
    expect(await band('Renewed')).toHaveTextContent(/The figures are from before the renewal\.$/)
    expect(await band('Planned')).toHaveTextContent('They come with the next background refresh.')
    expect(await band('Unplanned')).toHaveTextContent('Nothing is fetched until this bank is refreshed.')
    expect(await band('Linked')).toHaveTextContent(/linked to it at the provider\.$/)
    expect(await band('Bare')).toHaveTextContent(/^The bank reported no accounts$/)
    expect(await band('Refused')).toHaveTextContent(/Nothing was connected\.\s*consent_refused$/)
    expect(await band('Waiting')).toHaveTextContent('Nothing is connected until access is approved at the bank.')
    expect(screen.getByRole('region', { name: /Not connected/ })).not.toHaveTextContent('Turn it on first')
  })

  it.each([
    ['ends soon', '2099-01-01T08:00:00Z', 'Access ends 2099-01-01: renew it at your bank before then.', /renew access within \d+ days, before it ends/],
    ['has ended', '2000-01-01T08:00:00Z', 'Access ran out 2000-01-01: renew it at your bank.', /renew access: it has run out/],
  ])('during an outage, when access %s, offers the renewal and never says the access is fine', async (_, until, said, line) => {
    const user = userEvent.setup()
    installApi({ ...signedIn(), ...list([outage({ consent_expires_soon: true, consent_valid_until: until })]), [`POST ${ONE}/reconnect`]: ok({ connection: connection(), authorization_url: 'https://bank.example/a' }) })
    renderApp('/connections')
    const c = await card('Fake Bank')
    expect(c.getByRole('note')).toHaveTextContent(said)
    expect(c.getByRole('note')).toHaveTextContent('Nothing was lost.')
    expect(screen.queryByText(/access is fine/)).toBeNull()
    expect(screen.getByText(line)).toBeInTheDocument()
    expect(c.getByRole('button', { name: /^Refresh/ })).toBeEnabled()
    await user.click(c.getByRole('button', { name: 'Renew access' }))
    await waitFor(() => expect(goToBank).toHaveBeenCalledWith('https://bank.example/a'))
  })

  it('asks for nothing when the role cannot read connections', async () => {
    const calls = installApi({ ...signedIn(undefined, ALL_GRANTS.filter((g) => !g.startsWith('connections:'))) })
    renderApp('/connections')
    expect(await screen.findByText('You cannot read bank connections.')).toBeInTheDocument()
    expect(calls.some((x) => x.path.startsWith('/api/v1/bank-'))).toBe(false)
  })

  it('says so when there is no connection yet', async () => {
    installApi({ ...signedIn(), ...list([]) })
    renderApp('/connections')
    expect(await screen.findByRole('heading', { name: 'No bank connected yet' })).toBeInTheDocument()
  })

  it('says the list was not loaded, rather than showing an empty one, when Ledger cannot be reached', async () => {
    installApi({
      ...signedIn(),
      'GET /api/v1/bank-connections': () => {
        throw new TypeError('offline')
      },
    })
    renderApp('/connections', new QueryClient({ defaultOptions: { queries: { retry: false } } }))
    expect(await screen.findByText(/only this list could not be read/)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'No bank connected yet' })).toBeNull()
  })
})

describe('connect flow', () => {
  const apps = { 'GET /api/v1/bank-applications': ok({ items: [application()] }) }
  const banks = { 'GET /api/v1/bank-applications/fake-app/institutions': ok({ items: [{ id: 'Fake Bank', name: 'Fake Bank', country: 'FI', max_consent_validity_days: 180 }] }) }

  it('finds banks in a country, starts consent and sends the browser to the bank; the pending entry is not shown as connected', async () => {
    const user = userEvent.setup()
    const calls = installApi({
      ...signedIn(),
      ...list([]),
      ...apps,
      ...banks,
      'POST /api/v1/bank-connections': ok({ connection: connection({ status: 'pending', accounts: [], last_refresh_run: null }), authorization_url: 'https://bank.example/authorize?state=s1' }, 201),
    })
    renderApp('/connections')
    await user.click((await screen.findAllByRole('button', { name: 'Connect a bank' }))[0]!)
    const dialog = await screen.findByRole('dialog', { name: 'Connect a bank' })
    expect(await within(dialog).findByText(/Ledger never asks for or sees your bank login/)).toBeInTheDocument()
    // The only application is chosen for you and its reach is explained.
    expect(within(dialog).getByText(/Every account you approve at the bank/)).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Find banks' }))
    expect(await within(dialog).findByText('Choose the country of the bank.')).toBeInTheDocument()
    await user.selectOptions(within(dialog).getByLabelText('Country of the bank'), 'Finland')
    await user.click(within(dialog).getByRole('button', { name: 'Find banks' }))
    await user.click(await within(dialog).findByRole('button', { name: 'Continue to your bank' }))
    const missing = await within(dialog).findByText('Choose a bank.')
    // Before the list, which has no height limit on a phone, and the focus goes where the answer is given.
    expect(missing.compareDocumentPosition(within(dialog).getByRole('radio', { name: /Fake Bank/ })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(dialog).getByLabelText('Find your bank')).toHaveFocus()
    expect(within(dialog).getByLabelText('Find your bank')).toHaveAccessibleDescription('Choose a bank.')
    await user.type(within(dialog).getByLabelText('Find your bank'), 'zzz')
    expect(within(dialog).getByText('0 of 1 bank')).toBeInTheDocument()
    await user.clear(within(dialog).getByLabelText('Find your bank'))
    await user.click(within(dialog).getByRole('radio', { name: /Fake Bank/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Continue to your bank' }))
    await waitFor(() => expect(goToBank).toHaveBeenCalledWith('https://bank.example/authorize?state=s1'))
    const post = calls.find((x) => x.method === 'POST')!
    expect(post.body).toEqual({ application: 'fake-app', institution_id: 'Fake Bank', country: 'FI' })
  })

  it('names the developer-mode limit when several applications exist', async () => {
    const user = userEvent.setup()
    installApi({
      ...signedIn(),
      ...list([]),
      'GET /api/v1/bank-applications': ok({ items: [application(), application({ name: 'fake-dev', mode: 'developer', account_access: 'linked_only', environment: 'production' })] }),
    })
    renderApp('/connections')
    await user.click((await screen.findAllByRole('button', { name: 'Connect a bank' }))[0]!)
    const dialog = await screen.findByRole('dialog')
    await user.selectOptions(await within(dialog).findByLabelText('Bank application'), 'fake-dev')
    expect(within(dialog).getByText(/Only accounts linked to this application/)).toBeInTheDocument()
  })

  it('shows a provider outage while looking for banks as retryable, with nothing started', async () => {
    const user = userEvent.setup()
    const calls = installApi({
      ...signedIn(),
      ...list([]),
      ...apps,
      'GET /api/v1/bank-applications/fake-app/institutions': { status: 503, json: { code: 'bank_unavailable', message: 'the bank or provider is not available right now; try again later. Nothing was lost', request_id: 'r' }, headers: { 'Retry-After': '30' } },
    })
    renderApp('/connections')
    await user.click((await screen.findAllByRole('button', { name: 'Connect a bank' }))[0]!)
    const dialog = await screen.findByRole('dialog')
    await user.selectOptions(await within(dialog).findByLabelText('Country of the bank'), 'FI')
    await user.click(within(dialog).getByRole('button', { name: 'Find banks' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Nothing was lost; try again in about 30 seconds/)
    expect(calls.some((x) => x.method === 'POST')).toBe(false)
  })

  it('says connecting is not set up when no redirect URL is configured', async () => {
    const user = userEvent.setup()
    installApi({
      ...signedIn(),
      ...list([]),
      ...apps,
      ...banks,
      'POST /api/v1/bank-connections': fail(409, 'bank_connect_unavailable', 'connecting a bank is not set up'),
    })
    renderApp('/connections')
    await user.click((await screen.findAllByRole('button', { name: 'Connect a bank' }))[0]!)
    const dialog = await screen.findByRole('dialog')
    await user.selectOptions(await within(dialog).findByLabelText('Country of the bank'), 'FI')
    await user.click(within(dialog).getByRole('button', { name: 'Find banks' }))
    await user.click(await within(dialog).findByRole('radio', { name: /Fake Bank/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Continue to your bank' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('banking.redirect_url')
    expect(goToBank).not.toHaveBeenCalled()
  })

  it('says so when no provider is configured', async () => {
    const user = userEvent.setup()
    installApi({ ...signedIn(), ...list([]), 'GET /api/v1/bank-applications': ok({ items: [] }) })
    renderApp('/connections')
    await user.click((await screen.findAllByRole('button', { name: 'Connect a bank' }))[0]!)
    expect(await screen.findByText('Ledger needs a bank application first')).toBeInTheDocument()
  })
})

describe('consent callback', () => {
  const done = connection({ status: 'active', accounts: [], last_refresh_run: null, freshness: 'never_refreshed' })

  it('completes the consent once, removes the code from the address and offers the first fetch', async () => {
    const user = userEvent.setup()
    const calls = installApi({
      ...signedIn(),
      ...list([done]),
      'POST /api/v1/bank-connections/complete': ok(done),
      'POST /api/v1/bank-connections/01JD3Y4C8V9M2Q7W5R6T0XZC01/refresh': ok(connection()),
    })
    renderApp('/connections/callback?state=s1&code=c1')
    expect(await screen.findByRole('heading', { name: 'Fake Bank is connected' })).toBeInTheDocument()
    const completes = calls.filter((x) => x.path.endsWith('/complete'))
    expect(completes).toHaveLength(1)
    expect(completes[0]!.body).toEqual({ state: 's1', code: 'c1' })
    expect(screen.getByText(/No accounts or balances have been fetched yet/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Fetch accounts' }))
    expect(await screen.findByText('1 account fetched')).toBeInTheDocument()
    expect(window.location.href).not.toContain('c1')
  })

  it("sends the bank's error instead of a code when the user refused", async () => {
    const calls = installApi({
      ...signedIn(),
      'POST /api/v1/bank-connections/complete': fail(422, 'bank_request_rejected', 'the provider refused the request (consent_refused); trying again unchanged will not help'),
    })
    renderApp('/connections/callback?state=s1&error=access_denied')
    expect(await screen.findByRole('heading', { name: 'Your bank did not give access' })).toBeInTheDocument()
    expect(calls.find((x) => x.path.endsWith('/complete'))!.body).toEqual({ state: 's1', error: 'access_denied' })
    expect(screen.getByText(/No new bank was connected/)).toHaveTextContent('access_denied')
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('offers a retry that works when the bank could not be reached, and says the approval is not lost', async () => {
    const user = userEvent.setup()
    let n = 0
    const calls = installApi({
      ...signedIn(),
      ...list([done]),
      'POST /api/v1/bank-connections/complete': () => (++n === 1 ? fail(503, 'bank_unavailable', 'the bank or provider is not available right now') : ok(done)),
    })
    renderApp('/connections/callback?state=s1&code=c1')
    expect(await screen.findByRole('heading', { name: 'The bank cannot be reached right now' })).toBeInTheDocument()
    expect(screen.getByText(/your approval is not lost/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'Fake Bank is connected' })).toBeInTheDocument()
    // The same state and code are sent again, from memory, not from the address.
    const completes = calls.filter((x) => x.path.endsWith('/complete'))
    expect(completes.map((x) => x.body)).toEqual([
      { state: 's1', code: 'c1' },
      { state: 's1', code: 'c1' },
    ])
  })

  it('says an approval that was already used is not a new connection', async () => {
    installApi({ ...signedIn(), 'POST /api/v1/bank-connections/complete': fail(409, 'consent_not_found', 'no consent is waiting for this redirect') })
    renderApp('/connections/callback?state=s1&code=c1')
    expect(await screen.findByRole('heading', { name: 'This approval can no longer be used' })).toBeInTheDocument()
    expect(screen.getByText(/Nothing was connected by this visit/)).toBeInTheDocument()
  })

  it('does nothing without a redirect to finish', async () => {
    const calls = installApi({ ...signedIn() })
    renderApp('/connections/callback')
    expect(await screen.findByRole('heading', { name: 'Nothing to finish here' })).toBeInTheDocument()
    expect(calls.some((x) => x.path.endsWith('/complete'))).toBe(false)
  })

  it.each(foreign)('says that it cannot tell after a 404 %s', async (_, reply) => {
    installApi({ ...signedIn(), 'POST /api/v1/bank-connections/complete': reply })
    renderApp('/connections/callback?state=s1&code=c1')
    expect(await screen.findByRole('heading', { name: 'Ledger cannot tell whether this finished' })).toBeInTheDocument()
    expect(screen.getByText(/The answer did not come from Ledger/)).toBeInTheDocument()
  })

  it('takes Ledger’s own 404 for a refusal', async () => {
    installApi({ ...signedIn(), 'POST /api/v1/bank-connections/complete': fail(404, 'not_found', 'no such resource') })
    renderApp('/connections/callback?state=s1&code=c1')
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Finishing with your bank…' })).not.toBeInTheDocument())
    expect(screen.queryByRole('heading', { name: 'Ledger cannot tell whether this finished' })).not.toBeInTheDocument()
  })

  it('says that it cannot tell when the answer is lost, and does not call a later "already used" a failure', async () => {
    const user = userEvent.setup()
    let n = 0
    installApi({
      ...signedIn(),
      'POST /api/v1/bank-connections/complete': () => {
        if (++n === 1) throw new TypeError('offline')
        return fail(409, 'consent_not_found', 'no consent is waiting for this redirect')
      },
    })
    renderApp('/connections/callback?state=s1&code=c1')
    expect(await screen.findByRole('heading', { name: 'Ledger cannot tell whether this finished' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    const title = await screen.findByRole('heading', { name: 'This approval can no longer be used' })
    expect(screen.getByText(/Your first try on this page may have finished/)).toBeInTheDocument()
    expect(title).toHaveFocus()
  })

  it('a renewal keeps the stored data and says when the earlier access may still be open', async () => {
    installApi({ ...signedIn(), ...list(), 'POST /api/v1/bank-connections/complete': ok(connection({ previous_session_end_failed: true })) })
    renderApp('/connections/callback?state=s1&code=c1')
    expect(await screen.findByRole('heading', { name: 'Access to Fake Bank is renewed' })).toBeInTheDocument()
    expect(screen.getByText(/Your stored data is unchanged/)).toHaveTextContent('2026-11-21')
    expect(screen.getByText('The earlier access may still be open at the bank')).toBeInTheDocument()
  })

  it.each([
    ['enablebanking', true, true],
    ['fake', true, false],
    ['enablebanking', false, false],
  ])('after a renewal by %s with the earlier access not ended: %s, links to Enable Banking: %s', async (provider, failed, linked) => {
    installApi({ ...signedIn(), ...list(), 'POST /api/v1/bank-connections/complete': ok(connection({ provider, previous_session_end_failed: failed || undefined })) })
    renderApp('/connections/callback?state=s1&code=c1')
    expect(await screen.findByRole('heading', { name: 'Access to Fake Bank is renewed' })).toBeInTheDocument()
    const link = screen.queryByRole('link', { name: 'enablebanking.com/data-sharing-consents' })
    if (linked) {
      expect(link).toHaveAttribute('href', 'https://enablebanking.com/data-sharing-consents')
      expect(link).toHaveAttribute('target', '_blank')
      expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    } else expect(link).not.toBeInTheDocument()
    const way = screen.queryByText(/To end the earlier access, and keep the one you just approved, look in your online bank/)
    if (failed) expect(way).toBeInTheDocument()
    else expect(way).not.toBeInTheDocument()
  })

  it('follows a first fetch that outlives its request until it ends', async () => {
    const user = userEvent.setup()
    let polls = 0
    const running = { ...done, refresh_running: true }
    installApi({
      ...signedIn(),
      ...list([done]),
      'POST /api/v1/bank-connections/complete': ok(done),
      [`POST ${ONE}/refresh`]: ok(running),
      [`GET ${ONE}`]: () => ok(++polls < 2 ? running : connection()),
    })
    renderApp('/connections/callback?state=s1&code=c1')
    await user.click(await screen.findByRole('button', { name: 'Fetch accounts' }))
    expect(await screen.findByText(/goes on if you leave this page/)).toBeInTheDocument()
    expect(await screen.findByText('1 account fetched', {}, { timeout: 8000 })).toBeInTheDocument()
  })

  it('announces the success in the live region that said it was finishing', async () => {
    let finish!: () => void
    installApi({ ...signedIn(), 'POST /api/v1/bank-connections/complete': () => new Promise((r) => (finish = () => r(ok(done)))) })
    renderApp('/connections/callback?state=s1&code=c1')
    const region = (await screen.findByRole('heading', { name: 'Finishing with your bank…' })).closest('[role="status"]')!
    await waitFor(() => expect(finish).toBeDefined())
    finish()
    await waitFor(() => expect(region).toHaveTextContent('Fake Bank is connected'))
    expect(region).toBeInTheDocument()
  })

  it('keeps the focus on the result when Try again succeeds', async () => {
    const user = userEvent.setup()
    let n = 0
    installApi({ ...signedIn(), 'POST /api/v1/bank-connections/complete': () => (++n === 1 ? fail(503, 'bank_unavailable', 'not available') : ok(done)) })
    renderApp('/connections/callback?state=s1&code=c1')
    await user.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'Fake Bank is connected' })).toHaveFocus()
  })

  it('says that the result of a fetch is not known when it cannot be followed, and stops asking', async () => {
    const user = userEvent.setup()
    const calls = installApi({
      ...signedIn(),
      ...list([done]),
      'POST /api/v1/bank-connections/complete': ok(done),
      [`POST ${ONE}/refresh`]: ok({ ...done, refresh_running: true }),
      [`GET ${ONE}`]: fail(404, 'not_found', 'no such connection'),
    })
    renderApp('/connections/callback?state=s1&code=c1')
    await user.click(await screen.findByRole('button', { name: 'Fetch accounts' }))
    expect(await screen.findByRole('heading', { name: 'Fake Bank is connected, fetch result not known' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Check bank connections' })).toHaveAttribute('href', '/connections')
    expect(screen.queryByText(/Fetching/)).toBeNull()
    const asked = () => calls.filter((x) => x.method === 'GET' && x.path === ONE).length
    const before = asked()
    await new Promise((r) => setTimeout(r, REFRESH_POLL_MS + 500))
    expect(asked()).toBe(before)
  })

  it('never shows text from the address that is not a code', async () => {
    installApi({ ...signedIn(), 'POST /api/v1/bank-connections/complete': fail(422, 'bank_request_rejected', 'refused') })
    renderApp('/connections/callback?state=s1&error=' + encodeURIComponent('call 555 now'))
    expect(await screen.findByRole('heading', { name: 'Your bank did not give access' })).toBeInTheDocument()
    expect(screen.queryByText(/555/)).toBeNull()
  })
})

describe('the Sheets on the connections page ask before they drop what was entered (C-S10-UI-8)', () => {
  it('Connect a bank: asks once something is chosen, not before', async () => {
    const user = userEvent.setup()
    installApi({
      ...signedIn(),
      ...list([]),
      'GET /api/v1/bank-applications': ok({ items: [application()] }),
      'GET /api/v1/bank-applications/fake-app/institutions': ok({ items: [{ id: 'Fake Bank', name: 'Fake Bank', country: 'FI', max_consent_validity_days: 180 }] }),
      'POST /api/v1/bank-connections': ok({ connection: connection({ status: 'pending', accounts: [], last_refresh_run: null }), authorization_url: 'https://bank.example/authorize?state=s1' }, 201),
    })
    renderApp('/connections')
    const connect = async () => {
      await user.click((await screen.findAllByRole('button', { name: 'Connect a bank' }))[0]!)
      const sheet = await screen.findByRole('dialog', { name: 'Connect a bank' })
      await within(sheet).findByLabelText('Country of the bank')
      return sheet
    }
    await closesAtOnce(user, await connect())

    let sheet = await connect()
    const country = within(sheet).getByLabelText('Country of the bank')
    await user.selectOptions(country, 'FI')
    await asksAndKeeps(user, sheet, country)
    await discards(user, sheet)

    sheet = await connect()
    await user.selectOptions(within(sheet).getByLabelText('Country of the bank'), 'FI')
    await user.click(within(sheet).getByRole('button', { name: 'Find banks' }))
    await user.click(await within(sheet).findByRole('radio', { name: /Fake Bank/ }))
    await user.click(within(sheet).getByRole('button', { name: 'Continue to your bank' }))
    await waitFor(() => expect(goToBank).toHaveBeenCalled())
  })

  it('Connect a bank: Cancel closes without asking', async () => {
    const user = userEvent.setup()
    installApi({ ...signedIn(), ...list([]), 'GET /api/v1/bank-applications': ok({ items: [application()] }) })
    renderApp('/connections')
    await user.click((await screen.findAllByRole('button', { name: 'Connect a bank' }))[0]!)
    const sheet = await screen.findByRole('dialog', { name: 'Connect a bank' })
    await user.selectOptions(await within(sheet).findByLabelText('Country of the bank'), 'FI')
    await user.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    await closedUnasked(sheet)
  })

  it('Organise of an account: asks while a label is chosen and not added', async () => {
    const user = userEvent.setup()
    const empty = { object_type: 'account', object_id: 'A2', category: null, labels: [], removed_labels: [], buckets: [] }
    const added = { ...empty, labels: [{ label: def('label', 'L00', 'Home'), origin: 'user', source: null, at: '2026-11-21T10:00:00Z', inherited: false }] }
    installApi({
      ...signedIn(),
      ...list([connection({ accounts: [account({ id: 'A2', name: 'Savings' })] })]),
      'GET /api/v1/organisation/account/A2': ok(empty),
      'GET /api/v1/categories': ok({ items: [], next_cursor: null }),
      'GET /api/v1/buckets': ok({ items: [], next_cursor: null }),
      'GET /api/v1/labels': ok({ items: [def('label', 'L00', 'Home')], next_cursor: null }),
      ['PUT /api/v1/organisation/account/A2/labels/' + def('label', 'L00', 'Home').id]: ok(added),
    })
    renderApp('/connections')
    const c = await card('Fake Bank')
    await user.click(c.getByText(/^1 account/))
    const organise = async () => {
      await user.click(c.getByRole('button', { name: 'Actions for Savings' }))
      await user.click(await screen.findByRole('menuitem', { name: 'Organise' }))
      const sheet = await screen.findByRole('dialog', { name: 'Organise Savings' })
      const select = await within(sheet).findByLabelText(/^Label to add/)
      await within(select).findByRole('option', { name: 'Home' })
      return [sheet, select] as const
    }
    await closesAtOnce(user, (await organise())[0])
    let [sheet, select] = await organise()
    await user.selectOptions(select, 'Home')
    await asksAndKeeps(user, sheet, select)
    await discards(user, sheet)
    ;[sheet, select] = await organise()
    await user.selectOptions(select, 'Home')
    await user.click(within(sheet).getByRole('button', { name: 'Add label' }))
    await within(sheet).findByText(/^Saved: Home is on/)
    await closesAtOnce(user, sheet)
  })
})

describe('Connect a bank while the bank is being opened (C-S10-UI-10)', () => {
  const start = async (post: Handler) => {
    const user = userEvent.setup()
    const calls = installApi({
      ...signedIn(),
      ...list([]),
      'GET /api/v1/bank-applications': ok({ items: [application()] }),
      'GET /api/v1/bank-applications/fake-app/institutions': ok({ items: [{ id: 'Fake Bank', name: 'Fake Bank', country: 'FI', max_consent_validity_days: 180 }] }),
      'POST /api/v1/bank-connections': post,
    })
    // A real browser history: only it asks before the document is left.
    window.history.replaceState(null, '', '/connections')
    render(<App history={createBrowserHistory()} />)
    await user.click((await screen.findAllByRole('button', { name: 'Connect a bank' }))[0]!)
    const sheet = await screen.findByRole('dialog', { name: 'Connect a bank' })
    await user.selectOptions(await within(sheet).findByLabelText('Country of the bank'), 'FI')
    await user.click(within(sheet).getByRole('button', { name: 'Find banks' }))
    await user.click(await within(sheet).findByRole('radio', { name: /Fake Bank/ }))
    return { user, sheet, calls }
  }
  const opened = ok({ connection: connection({ status: 'pending', accounts: [], last_refresh_run: null }), authorization_url: 'https://bank.example/authorize?state=s1' }, 201)
  const asksToLeave = () => {
    const e = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(e)
    return e.defaultPrevented
  }

  it('the browser asks before it leaves chosen values, and not on the way to the bank; Back from there finds the form usable', async () => {
    const { user, sheet } = await start(opened)
    expect(asksToLeave()).toBe(true)
    const leaving: boolean[] = []
    vi.mocked(goToBank).mockImplementation(() => void leaving.push(asksToLeave()))
    await user.click(within(sheet).getByRole('button', { name: 'Continue to your bank' }))
    await waitFor(() => expect(leaving).toEqual([false]))
    expect(within(sheet).getByRole('button', { name: 'Opening your bank…' })).toBeDisabled()
    act(() => void window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })))
    expect(await within(sheet).findByRole('button', { name: 'Continue to your bank' })).toBeEnabled()
    expect(within(sheet).getByRole('radio', { name: /Fake Bank/ })).toBeChecked()
    await user.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    await closedUnasked(sheet)
  })

  it.each([
    ['a lost answer', () => Promise.reject(new TypeError('gone'))],
    ['a 503', () => fail(503, 'provider_unavailable', 'the bank is out')],
  ])('closed after %s, the list of connections is fetched again', async (_, reply) => {
    const { user, sheet, calls } = await start(reply)
    const listed = () => calls.filter((c) => c.method === 'GET' && c.path === '/api/v1/bank-connections').length
    await user.click(within(sheet).getByRole('button', { name: 'Continue to your bank' }))
    await within(sheet).findByRole('alert')
    const before = listed()
    await user.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    await user.click(await screen.findByRole('button', { name: 'Close anyway' }))
    await waitFor(() => expect(listed()).toBeGreaterThan(before))
  })

  it('closed while the answer is out, it does not send the person to the bank and says so', async () => {
    let answer: (r: Reply) => void = () => {}
    const { user, sheet } = await start(() => new Promise<Reply>((r) => (answer = r)))
    await user.click(within(sheet).getByRole('button', { name: 'Continue to your bank' }))
    await user.click(await within(sheet).findByRole('button', { name: 'Cancel' }))
    const asked = await screen.findByRole('alertdialog', { name: 'Close this form?' })
    expect(asked).toHaveTextContent('If you close, you are not sent to your bank.')
    await user.click(within(asked).getByRole('button', { name: 'Close anyway' }))
    await waitFor(() => expect(sheet).not.toBeInTheDocument())
    await act(async () => answer(opened))
    expect((await screen.findAllByText('You were not sent to your bank'))[0]).toBeInTheDocument()
    expect(goToBank).not.toHaveBeenCalled()
  })
})

import { screen, waitFor, within } from '@testing-library/react'
import type { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { fail, installApi, ok, renderApp, signedIn, type Handler, type Reply } from '@/test/fake-api'
import { makeQueryClient } from '@/lib/query'
import { outlookKey } from '@/features/outlook/api'
import type { Outlook } from '@/features/outlook/types'
import { account, purposeSettings, tx, ACC1 } from '@/features/bank-data/fixtures'
import { connection } from '@/features/banking/fixtures'
import { homeOutlook } from './fixtures'
import { accountsFetch, balanceLines, convertedNote, purposeRows } from './home-model'

// A bank behind a switched-off application reads the same on every screen: "Application off", never "Fresh" and never
// "Disconnected"; and while the bank connections cannot say why a bank reads as disconnected, no screen names a reason.

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.releasePointerCapture ??= () => {}
})
afterEach(() => vi.unstubAllGlobals())

const OFF = { state: 'no_provider' as const, next_attempt_at: null, consecutive_failures: 0 }
/** conn-1 behind a switched-off application, as the connection routes show it; conn-2 is an ordinary bank. */
const appOff = connection({ id: 'conn-1', status: 'disconnected', freshness: 'disconnected', schedule: OFF })
const byHand = connection({ id: 'conn-1', status: 'disconnected', freshness: 'disconnected', schedule: null })
const other = connection({ id: 'conn-2', institution: { id: 'n', name: 'North Bank', country: 'GB' } })

/** The outlook's balances fetched just now and dated today in the fixture's terms: without the application, "Fresh". */
function recent(): Outlook {
  const o = homeOutlook()
  const now = new Date(Date.now() - 3_600_000).toISOString()
  const today = now.slice(0, 10)
  o.currencies = o.currencies.map((c) => ({ ...c, balance_as_of: today, oldest_balance_obtained_at: now, stale_account_count: 0, by_purpose: c.by_purpose?.map((g) => ({ ...g, balance_as_of: today, oldest_balance_obtained_at: now })) }))
  o.accounts = o.accounts.map((a) => ({
    ...a,
    balances: a.balances.map((b) => ({ ...b, reference_date: today, obtained_at: now })),
    freshness: { ...a.freshness, state: 'fresh' as const, stale: false, last_success_at: now },
  }))
  return o
}

const shown = account(ACC1, { connection_id: 'conn-1', connection_status: 'disconnected', freshness: { ...account(ACC1).freshness, state: 'disconnected', stale: true } })

function api(connections: Handler | Reply, o: Outlook = recent(), extra: Record<string, Handler | Reply> = {}) {
  const t = tx('t1', { freshness: { ...tx('t1').freshness, state: 'disconnected', stale: true } })
  return installApi({
    ...signedIn(),
    'GET /api/v1/outlook': ok(o),
    'GET /api/v1/bank-account-purposes': ok({ items: purposeSettings() }),
    'GET /api/v1/bank-connections': connections,
    'GET /api/v1/bank-accounts': ok({ items: [shown], next_cursor: null }),
    ['GET /api/v1/bank-accounts/' + ACC1]: ok(shown),
    ['GET /api/v1/bank-accounts/' + ACC1 + '/balances']: ok({ items: [], next_cursor: null }),
    'GET /api/v1/transactions': ok({ items: [t], next_cursor: null }),
    'GET /api/v1/transactions/t1': ok(t),
    'GET /api/v1/organisation/transaction/t1': ok({ object_type: 'transaction', object_id: 't1', category: null, labels: [], removed_labels: [], buckets: [] }),
    'GET /api/v1/audit': ok({ items: [], next_cursor: null }),
    ...extra,
  })
}
const banks = (...items: ReturnType<typeof connection>[]) => ok({ items, next_cursor: null })
const open = (path: string): QueryClient => {
  const client = makeQueryClient()
  renderApp(path, client)
  return client
}
const answered = (client: QueryClient) => waitFor(() => expect(client.getQueryState(outlookKey(undefined, undefined))?.status).toBe('success'))
const tileOf = (el: HTMLElement) => el.closest<HTMLElement>('[data-testid="accounts-tiles"] > *')!

describe('the totals with a switched-off application behind them', () => {
  const behind = new Set(['conn-1'])

  it('read as application off before stale and fresh, after reconnect and failed', () => {
    const [a, b] = recent().accounts.filter((x) => x.counted).slice(0, 2)
    const as = (state: 'fresh' | 'stale' | 'failed' | 'reconnect_required' | 'never_refreshed') => ({ ...b!, connection_id: 'conn-2', freshness: { ...b!.freshness, state } })
    expect(accountsFetch([a!, as('fresh')], behind)).toBe('application_off')
    expect(accountsFetch([a!, as('stale')], behind)).toBe('application_off')
    expect(accountsFetch([a!, as('never_refreshed')], behind)).toBe('application_off')
    expect(accountsFetch([a!, as('failed')], behind)).toBe('failed')
    expect(accountsFetch([a!, as('reconnect_required')], behind)).toBe('reconnect')
    expect(accountsFetch([a!, as('fresh')])).toBe('fresh')
  })

  it('change no figure, and leave the converted note as it was', () => {
    const o = recent()
    o.converted = { currency: 'EUR', balance: { amount: '4800.00', currency: 'EUR' }, complete: true, excluded: [], included: [{ currency: 'EUR' }, { currency: 'GBP' }] } as unknown as Outlook['converted']
    const strip = (x: object[]) => x.map((r) => ({ ...r, fetch: undefined }))
    expect(strip(balanceLines(o, 'EUR', behind))).toEqual(strip(balanceLines(o, 'EUR')))
    expect(strip(purposeRows(o, 'EUR', behind))).toEqual(strip(purposeRows(o, 'EUR')))
    expect(convertedNote(o, balanceLines(o, 'EUR', behind))).toEqual(convertedNote(o, balanceLines(o, 'EUR')))
  })

  it('say so on Home, on the Balance tile and the savings', async () => {
    api(banks(appOff, other))
    open('/')
    const caveat = await screen.findByTestId('balance-caveat')
    const tile = caveat.closest<HTMLElement>('section') ?? caveat.parentElement!.parentElement!
    await waitFor(() => expect(tile).toHaveTextContent('Application off'))
    expect(screen.getByTestId('balance-meta')).toHaveTextContent('fetched')
    await waitFor(() => expect(screen.getByTestId('savings-meta')).toHaveTextContent('Application off'))
  })

  it('keep "Fresh" on Home for a bank you disconnected: it is in no total', async () => {
    const client = (api(banks(byHand, other)), open('/'))
    await answered(client)
    await screen.findByTestId('balance-meta')
    await waitFor(() => expect(client.getQueryData(['bank-connections', {}])).toBeDefined())
    expect(screen.getByTestId('balance-meta')).toHaveTextContent('Fresh')
    expect(screen.getByRole('main')).not.toHaveTextContent('Application off')
  })

  it('say so on the Accounts tiles', async () => {
    api(banks(appOff, other))
    open('/accounts')
    await waitFor(async () => expect(tileOf(await screen.findByTestId('tile-savings'))).toHaveTextContent('Application off'))
    expect(screen.getByTestId('accounts-tiles').firstElementChild).toHaveTextContent('Application off')
    expect(screen.getByTestId('accounts-tiles').firstElementChild).toHaveTextContent('bank date')
  })

  it('say so on the Outlook balance lines and the accounts counted', async () => {
    api(banks(appOff, other))
    open('/outlook')
    const eur = await screen.findByTestId('outlook-balance-meta-EUR')
    await waitFor(() => expect(eur).toHaveTextContent('Application off'))
    expect(eur).not.toHaveTextContent('Fresh')
    // The other bank's currency is not behind it.
    expect(screen.getByTestId('outlook-balance-meta-GBP')).toHaveTextContent('Fresh')
  })
})

describe('transactions of a bank that reads as disconnected', () => {
  it.each([
    ['a switched-off application', appOff, 'Application off', 'The bank application is turned off: nothing new is fetched until it is turned on again.'],
    ['a disconnected bank', byHand, 'Bank disconnected', 'The bank is disconnected: nothing new is fetched.'],
  ])('name %s above the list and in the panel', async (_, bank, label, note) => {
    api(banks(bank))
    open('/transactions/t1')
    const panel = await screen.findByTestId('transaction-panel')
    await waitFor(() => expect(panel).toHaveTextContent(label))
    expect(panel).toHaveTextContent(note)
    if (bank === appOff) expect(panel).not.toHaveTextContent(/disconnected/i)
    else expect(panel).not.toHaveTextContent('Application off')
  })

  it('show the power-off icon in the summary', async () => {
    api(banks(appOff))
    open('/transactions')
    const summary = await screen.findByTestId('freshness-summary')
    await waitFor(() => expect(within(summary).getByText('Application off').querySelector('svg')).toHaveClass('lucide-power-off'))
    expect(summary).not.toHaveTextContent(/disconnected/i)
  })
})

describe('while why a bank reads as disconnected is not known', () => {
  const never = () => new Promise<Reply>(() => {})
  const WRONG = /bank disconnected(?! · not counted)|the bank is disconnected|application off|· disconnected/i

  it.each([
    ['loading', never as unknown as Handler, 'Bank state loading'],
    ['failed', fail(500, 'internal', 'boom'), 'Bank state not read'],
  ])('names no reason on the account row, the account page and Transactions (%s)', async (_, connections, words) => {
    // The outlook still counts it (stored status), so it says nothing about a disconnect either.
    for (const [path, id] of [['/accounts', 'account-row'], ['/accounts/' + ACC1, 'account-tiles'], ['/transactions', 'freshness-summary']] as const) {
      api(connections)
      const view = renderApp(path, makeQueryClient())
      const el = await screen.findByTestId(id)
      await waitFor(() => expect(el).toHaveTextContent(words), { timeout: 15_000 })
      expect(screen.getByRole('main')).not.toHaveTextContent(WRONG)
      view.unmount()
    }
  })
})

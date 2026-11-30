import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { fail, installApi, ok, renderApp, signedIn, admin, type Handler, type Req } from '@/test/fake-api'
import { formatAmount, GROUP_SEPARATOR } from '@/lib/format'
import { tx } from '@/features/bank-data/fixtures'
import { makeQueryClient } from '@/lib/query'
import { TODAY, electricity, gym, homeAttention, homeOutlook, homeSummary, streaming } from './fixtures'

const READ_ONLY = ['commitments:read', 'decisions:read', 'merchants:read', 'organisation:read', 'rates:read']
const BANK_PATHS = ['/api/v1/transactions', '/api/v1/bank-connections', '/api/v1/bank-accounts']
const QUIET = homeAttention({ matches: { suggested: 0, needs_review: 0 }, suggestions_pending: 0, alerts_open: [], connections: { needs_action: 0, consent_expiring: 0 },
  unmatched_outgoing: { count: 0, since: '2026-10-19' }, overdue: [] })

function routes(over: Record<string, Handler> = {}, grants?: string[]): Record<string, Handler> {
  return {
    ...signedIn(undefined, grants),
    'GET /api/v1/me': ok({ ...admin(grants), reporting: { timezone: 'UTC', currency: 'EUR', today: TODAY } }),
    'GET /api/v1/attention': ok(homeAttention()),
    'GET /api/v1/outlook': ok(homeOutlook()),
    'GET /api/v1/occurrences/summary': ok(homeSummary()),
    'GET /api/v1/occurrences': ok({ items: [electricity, streaming, gym], next_cursor: null }),
    'GET /api/v1/transactions': ok({ items: [tx('t1', { counterparty: 'Corner Grocer', amount: { amount: '-23.40', currency: 'EUR' }, booking_status: 'pending', account_id: 'a1' })], next_cursor: null }),
    'GET /api/v1/payment-matches': ok({ items: [], next_cursor: null }),
    ...over,
  }
}

/** The sighted text of the Money inside an element ("3 295.38 EUR" with its narrow no-break spaces). */
const amountText = (el: Element) => [...el.querySelectorAll('[data-amount=visual]')].map((e) => e.textContent).join(' | ')
const shown = (m: { amount: string; currency: string }) => formatAmount(m.amount) + GROUP_SEPARATOR + m.currency

let calls: Req[]
beforeAll(() => {
  const p = Element.prototype as unknown as Record<string, unknown>
  p.hasPointerCapture ??= () => false
  p.setPointerCapture ??= () => {}
  p.releasePointerCapture ??= () => {}
  p.scrollIntoView ??= () => {}
})
afterEach(() => vi.unstubAllGlobals())

describe('Home', () => {
  it('shows the outlook balance per currency, its caveat, the oldest bank date and the stale second currency', async () => {
    calls = installApi(routes())
    renderApp('/')
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeInTheDocument()
    expect(await screen.findByText(/Wednesday 18 November 2026 · bank data from 2 banks/)).toBeInTheDocument()
    const balance = await screen.findByRole('region', { name: /Balance/ })
    const o = homeOutlook()
    // The figure is exactly the outlook's currencies[].balance, each currency on its own.
    await waitFor(() => expect(amountText(balance)).toContain(shown(o.currencies[0]!.balance!)))
    expect(amountText(within(balance).getByTestId('balance-GBP'))).toContain(shown(o.currencies[1]!.balance!))
    expect(within(balance).getByText(/not money that is safe to spend/)).toBeInTheDocument()
    expect(within(balance).getByTestId('balance-meta')).toHaveTextContent(/2 accounts · fetched .* · oldest bank date 2026-11-16 · Fresh/)
    expect(within(within(balance).getByTestId('balance-GBP')).getAllByText(/Stale/).length).toBeGreaterThan(0)
    expect(within(balance).getByText('Counts every account the bank reports.')).toBeInTheDocument()
  })

  it('withholds "Fresh" and names the age of a bank date 30 days older than the fetch', async () => {
    const o = homeOutlook()
    o.currencies = [{ ...o.currencies[0]!, account_count: 1, balance_as_of: '2026-10-18' }]
    o.accounts = [o.accounts[0]!]
    calls = installApi(routes({ 'GET /api/v1/outlook': ok(o) }))
    renderApp('/')
    const meta = await screen.findByTestId('balance-meta')
    expect(meta).toHaveTextContent(/bank date 2026-10-18 · 30 days old/)
    expect(meta).not.toHaveTextContent(/Fresh/)
    expect(meta).not.toHaveTextContent(/oldest/)
  })

  it('heads the month card with Paid, Upcoming and Overdue from their own fields, and lists earlier overdue months', async () => {
    calls = installApi(routes())
    renderApp('/')
    const card = await screen.findByRole('region', { name: 'November commitments' })
    await waitFor(() => expect(amountText(within(card).getByTestId('figure-paid'))).toBe(shown({ amount: '969.99', currency: 'EUR' })))
    await waitFor(() => expect(amountText(within(card).getByTestId('figure-upcoming'))).toBe(shown({ amount: '92.29', currency: 'EUR' })))
    expect(amountText(within(card).getByTestId('figure-overdue'))).toBe(shown({ amount: '65.00', currency: 'EUR' }))
    // The overdue count is the outlook's, the same the attention strip shows.
    expect(within(card).getByTestId('figure-overdue')).toHaveTextContent('2 · since 2026-10')
    expect(await screen.findByRole('link', { name: /2 overdue · 65.00 EUR/ })).toBeInTheDocument()
    expect(within(card).getByText('Also 34.00 GBP upcoming. Currencies are never added together.')).toBeInTheDocument()
    // October has an overdue occurrence and no row on Home (no plan brings it into November): a line links to that month.
    const overdue = within(within(card).getByTestId('overdue-list'))
    expect(overdue.getByRole('link', { name: /1 overdue from 2026-10 → Monthly view 2026-10/ })).toHaveAttribute('href', '/month?month=2026-10')
    expect(overdue.getByText('Server hosting')).toBeInTheDocument()
    const next = within(within(card).getByTestId('next-due-list'))
    await waitFor(() => expect(next.getAllByRole('link').map((l) => l.textContent)).toEqual(['Electricity', 'Streaming service', 'Gym membership']))
  })

  it('shows the attention chips most urgent first, needs_review before suggested', async () => {
    calls = installApi(routes())
    renderApp('/')
    const strip = await screen.findByRole('region', { name: /Needs attention/ })
    await waitFor(() => expect(within(strip).getAllByRole('link').length).toBeGreaterThan(3))
    const names = within(strip).getAllByRole('link').map((l) => l.textContent ?? '')
    expect(names[0]).toMatch(/1 confirmed match lost its bank transaction/)
    expect(names.findIndex((n) => /lost its bank transaction/.test(n))).toBeLessThan(names.findIndex((n) => /payment matches to review/.test(n)))
    expect(strip.querySelector('[data-kind=needs-review]')).toBeTruthy()
    expect(names.some((n) => /North Bank: fetched/.test(n))).toBe(true)
  })

  it('says "Nothing needs you right now" when every count is zero', async () => {
    calls = installApi(routes({
      'GET /api/v1/attention': ok(QUIET),
      'GET /api/v1/outlook': ok(homeOutlook({ accounts: homeOutlook().accounts.map((a) => ({ ...a, freshness: { ...a.freshness, state: 'fresh' as const, stale: false } })) })),
    }))
    renderApp('/')
    const strip = await screen.findByRole('region', { name: /Needs attention/ })
    expect(await within(strip).findByText('Nothing needs you right now')).toBeInTheDocument()
    expect(within(strip).queryAllByRole('link')).toHaveLength(0)
  })

  it('keeps the other parts working when the outlook fails', async () => {
    calls = installApi(routes({ 'GET /api/v1/outlook': fail(500, 'internal', 'The outlook broke') }))
    renderApp('/', new QueryClient({ defaultOptions: { queries: { retry: false } } }))
    const balance = await screen.findByRole('region', { name: /Balance/ })
    expect(await within(balance).findByRole('alert')).toHaveTextContent('Balance not loaded')
    expect(within(balance).getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: /payment matches to review/ })).toBeInTheDocument()
    const card = screen.getByRole('region', { name: 'November commitments' })
    expect(await within(card).findByText('Electricity')).toBeInTheDocument()
    expect(amountText(within(card).getByTestId('figure-paid'))).toBe(shown({ amount: '969.99', currency: 'EUR' }))
    expect(await screen.findByText('Corner Grocer')).toBeInTheDocument()
  })

  it('asks a read-only session for nothing it may not read, and shows no bank widget', async () => {
    const forbidden: Record<string, Handler> = Object.fromEntries(BANK_PATHS.map((p) => ['GET ' + p, fail(403, 'forbidden', 'no')]))
    calls = installApi(routes(forbidden, READ_ONLY))
    renderApp('/')
    const card = await screen.findByRole('region', { name: 'November commitments' })
    expect(await within(card).findByText('Electricity')).toBeInTheDocument()
    await screen.findByRole('region', { name: /Outlook through November/ })
    await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/attention')).toBe(true))
    expect(calls.filter((c) => BANK_PATHS.includes(c.path))).toEqual([])
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('region', { name: /^Balance/ })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Latest bank transactions' })).toBeNull()
    expect(screen.queryByText('Bank balance')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Record a payment' })).toBeNull()
  })

  it('records a payment from a row in a sheet: pending, then the figures, then Undo restores them', async () => {
    let paid = false
    let release!: () => void
    const after = homeOutlook()
    after.currencies[0] = { ...after.currencies[0]!, upcoming: { amount: '28.00', currency: 'EUR' } }
    calls = installApi(routes({
      'GET /api/v1/outlook': () => ok(paid ? after : homeOutlook()),
      'GET /api/v1/occurrences/o-elec/manual-payments': ok({ items: [], next_cursor: null }),
      'POST /api/v1/occurrences/o-elec/manual-payments': () =>
        new Promise((r) => {
          release = () => {
            paid = true
            r(ok({ id: 'mp1', occurrence_id: 'o-elec', amount: { amount: '64.30', currency: 'EUR' }, paid_on: TODAY, version: 1 }, 201))
          }
        }),
      'DELETE /api/v1/occurrences/o-elec/manual-payments/mp1': () => {
        paid = false
        return { status: 204 }
      },
    }))
    const client = makeQueryClient()
    const spy = vi.spyOn(client, 'invalidateQueries')
    const user = userEvent.setup()
    renderApp('/', client)
    const card = await screen.findByRole('region', { name: 'November commitments' })
    const upcoming = () => amountText(within(card).getByTestId('figure-upcoming'))
    await waitFor(() => expect(upcoming()).toBe(shown({ amount: '92.29', currency: 'EUR' })))
    await user.click(await within(card).findByRole('button', { name: /Actions for Electricity/ }))
    await user.click(await screen.findByRole('menuitem', { name: 'Record payment' }))
    const sheet = await screen.findByRole('dialog', { name: 'Record a payment' })
    expect(within(sheet).getByTestId('panel-occurrence')).toHaveTextContent('Electricity')
    await user.click(within(sheet).getByRole('button', { name: 'Save payment' }))
    // Sent, not confirmed: the sheet says so and nothing on Home has changed.
    expect(await within(sheet).findByText('Not saved yet')).toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: 'Saving…' })).toBeDisabled()
    expect(upcoming()).toBe(shown({ amount: '92.29', currency: 'EUR' }))
    release()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Record a payment' })).toBeNull())
    await waitFor(() => expect(upcoming()).toBe(shown({ amount: '28.00', currency: 'EUR' })))
    // The save refetched the keys Home reads (F6): the month, the outlook and the attention counts.
    const keys = spy.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey))
    expect(keys).toContain(JSON.stringify(['outlook']))
    expect(keys).toContain(JSON.stringify(['occurrences']))
    expect(keys).toContain(JSON.stringify(['occurrences', 'summary', '2026-11']))
    expect(keys).toContain(JSON.stringify(['attention']))
    // Undo from the toast reverses it through the server, and the figure comes back.
    await user.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.path.endsWith('/mp1'))).toBe(true))
    await waitFor(() => expect(upcoming()).toBe(shown({ amount: '92.29', currency: 'EUR' })))
  })

  it('announces "Home refreshed" after Refresh', async () => {
    calls = installApi(routes())
    const user = userEvent.setup()
    renderApp('/')
    await screen.findByRole('region', { name: 'November commitments' })
    await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/outlook')).toBe(true))
    const before = calls.filter((c) => c.path === '/api/v1/outlook').length
    await user.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(document.querySelector('[data-announcer=polite]')!.textContent).toMatch(/^Home refreshed/))
    expect(calls.filter((c) => c.path === '/api/v1/outlook').length).toBeGreaterThan(before)
  })
})

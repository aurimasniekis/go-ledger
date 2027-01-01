import { act, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { connection, reconnectRequired, run } from '@/features/banking/fixtures'
import type { BankConnection } from '@/features/banking/types'
import { STALE_AFTER_MS } from '@/features/month/month-board'
import { installApi, ok, renderApp, signedIn, type Reply, type Req } from '@/test/fake-api'
import type { OutlookItem, OutlookItems } from '@/features/estimate/types'
import type { FreshnessState, Outlook, OutlookAccount } from './types'

const PATH = '/api/v1/outlook'
const eur = (amount: string) => ({ amount, currency: 'EUR' })
const gbp = (amount: string) => ({ amount, currency: 'GBP' })

function outlook(over: Partial<Outlook> = {}): Outlook {
  return {
    as_of: '2026-11-16',
    notice: 'Outlook against recorded commitments: bank balances compared with the commitments Ledger has recorded as still due. It covers recorded commitments only, is not a forecast and does not tell you how much money is safe to spend.',
    window: { from: '2026-09', through: '2026-11', truncated: false, not_recorded_count: 0 },
    currencies: [
      { currency: 'EUR', still_due: eur('260.00'), overdue: eur('160.00'), upcoming: eur('100.00'), overdue_count: 2, unconverted_evidence_count: 0,
        balance: eur('1200.50'), balance_less_still_due: eur('940.50'), account_count: 1, stale_account_count: 0, oldest_balance_obtained_at: '2026-11-16T08:00:00Z',
        overdue_months: [{ month: '2026-09', count: 1, amount: eur('100.00') }, { month: '2026-10', count: 1, amount: eur('60.00') }],
        balance_as_of: '2026-11-15', payments_after_balance: { count: 2, amount: eur('35.00') } },
      { currency: 'GBP', still_due: gbp('7.50'), overdue: gbp('7.50'), upcoming: gbp('0.00'), overdue_count: 1, unconverted_evidence_count: 0,
        balance: gbp('-20.00'), balance_less_still_due: gbp('-27.50'), account_count: 1, stale_account_count: 1, oldest_balance_obtained_at: '2026-11-13T08:00:00Z',
        overdue_months: [{ month: '2026-11', count: 1, amount: gbp('7.50') }], balance_as_of: '2026-11-13', payments_after_balance: { count: 0, amount: gbp('0.00') } },
    ],
    balances: { shown: true, note: 'Balances are the latest each bank reported; check each account\'s freshness before relying on them.', stale_after_seconds: 86400 },
    accounts: [
      { id: 'a1', connection_id: 'c1', name: 'Main', institution: 'Bank One', currency: 'EUR', counted: true, not_counted_reason: null,
        balances: [{ type: 'booked', provider_type: 'CLBD', amount: eur('1200.50'), reference_date: '2026-11-15', obtained_at: '2026-11-16T08:00:00Z' }],
        freshness: { state: 'fresh', stale: false, last_success_at: '2026-11-16T08:00:00Z', last_attempt_at: '2026-11-16T08:00:00Z', last_error_kind: null, last_error_code: null, notice_code: null } },
      { id: 'a2', connection_id: 'c1', name: 'Pounds', institution: 'Bank One', currency: 'GBP', counted: true, not_counted_reason: null,
        balances: [{ type: 'booked', provider_type: 'CLBD', amount: gbp('-20.00'), reference_date: null, obtained_at: '2026-11-13T08:00:00Z' }],
        freshness: { state: 'stale', stale: true, last_success_at: '2026-11-13T08:00:00Z', last_attempt_at: '2026-11-13T08:00:00Z', last_error_kind: null, last_error_code: null, notice_code: null } },
      { id: 'a3', connection_id: 'c1', name: 'Wallet', institution: 'Bank One', currency: 'XXX', counted: false, not_counted_reason: 'no_balance', balances: [],
        freshness: { state: 'fresh', stale: false, last_success_at: '2026-11-16T08:00:00Z', last_attempt_at: '2026-11-16T08:00:00Z', last_error_kind: null, last_error_code: null, notice_code: null } },
    ],
    converted: {
      currency: 'EUR', complete: false, still_due: eur('260.00'), overdue: eur('160.00'), balance: eur('1200.50'), balance_less_still_due: eur('940.50'), balance_account_count: 2, stale_balance_account_count: 1,
      included: [{ currency: 'EUR', rate: null, age_seconds: null, from_cache: false, refresh_failed: false }],
      excluded: [{ currency: 'GBP', status: 'stale', reason: 'not_retrieved_recently',
        rate: { provider: 'frankfurter', source: 'ECB', base: 'GBP', quote: 'EUR', value: '1.1500', date: '2026-11-09', retrieved_at: '2026-11-10T09:00:00Z', confirmed_through: '2026-11-10' } }],
    },
    planned_outflows: { included: false, note: 'Planned outflows (deferral plans) are not part of Ledger yet; only recorded commitments are compared.' },
    freshness: { computed_at: '2026-11-16T09:00:00Z', occurrences_changed_at: '2026-11-16T08:00:00Z' },
    ...over,
  }
}

/** One item behind the totals. */
const item = (id: string, name: string, due: string, state: 'overdue' | 'upcoming', amount: string, over: Partial<OutlookItem> = {}): OutlookItem => ({
  occurrence_id: id, commitment_id: 'c-' + id, name, kind: 'service', due_date: due, state, planned_date: null, plan_missed: false, planned_fees: eur('0.00'),
  amount: eur(amount), paid: eur('0.00'), outstanding: eur(amount), payments: [], last_payments: [], last_account: null, ...over,
})
const behind = (over: Partial<OutlookItems> = {}): OutlookItems => ({
  as_of: '2026-11-16', through: '2026-11',
  totals: [{ currency: 'EUR', state: 'overdue', count: 2, amount: eur('160.00') }, { currency: 'EUR', state: 'upcoming', count: 1, amount: eur('100.00') }],
  items: [item('o1', 'Rent', '2026-09-05', 'overdue', '100.00'), item('o2', 'Phone', '2026-10-08', 'overdue', '60.00', { planned_date: '2026-11-10', plan_missed: true }), item('o3', 'Gym', '2026-11-28', 'upcoming', '100.00', { planned_date: '2026-12-04' })],
  ...over,
})

/** A copy of an account with another freshness state; stale for every state but fresh, as the server reports it. */
function withState(a: OutlookAccount, state: FreshnessState, id = a.id): OutlookAccount {
  return { ...a, id, freshness: { ...a.freshness, state, stale: state !== 'fresh' } }
}

const banks = (...items: BankConnection[]) => ok({ items, next_cursor: null })
const noProvider = { state: 'no_provider' as const, next_attempt_at: null, consecutive_failures: 0 }

let calls: Req[]
let responder: (r: Req) => Reply

beforeEach(() => {
  calls = installApi({ ...signedIn(), ['GET ' + PATH]: (r) => responder(r) })
})
afterEach(() => vi.unstubAllGlobals())

describe('Outlook page', () => {
  it('says when the page read the outlook as "updated", with the exact UTC instant as title and in the accessible name', async () => {
    responder = () => ({ status: 200, json: outlook() })
    renderApp('/outlook')
    // The header says when the page read the outlook (spec v2 6.6); the freshness strip appears only when something is off.
    // It is not a fetch from a bank, so it does not say "fetched".
    const section = await screen.findByTestId('outlook-updated')
    expect(section).toHaveTextContent(/^updated just now/)
    const time = section.querySelector('time[title$=" UTC"]')!
    expect(time).not.toBeNull()
    const iso = time.getAttribute('dateTime')!
    expect(iso).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
    expect(time.getAttribute('title')).toBe(iso.slice(0, 16).replace('T', ' ') + ' UTC')
    expect(time).toHaveTextContent('just now')
    expect(within(section).getByText('just now, ' + time.getAttribute('title'))).toHaveClass('sr-only')
  })

  it('shows every currency on its own with the notice, and never a mixed total', async () => {
    responder = () => ({ status: 200, json: outlook() })
    renderApp('/outlook')
    expect(await screen.findByRole('heading', { level: 1, name: 'Outlook' })).toBeInTheDocument()
    // The caveat is in the header, under the title (spec v2 6.6, S7).
    expect(screen.getByRole('heading', { level: 1 }).closest('header')!.textContent).toContain('Recorded commitments only. Not a forecast, and not money that is safe to spend.')
    expect(await screen.findByTestId('outlook-notice')).toHaveTextContent('does not tell you how much money is safe to spend')
    const e = within(screen.getByTestId('outlook-EUR'))
    expect(e.getByText('Commitments still due').nextElementSibling).toHaveTextContent(/^−260\.00/)
    expect(e.getAllByText(/940.50/).length).toBeGreaterThan(0)
    const g = within(screen.getByTestId('outlook-GBP'))
    expect(g.getAllByText(/−27.50/).length).toBeGreaterThan(0)
    expect(g.getByTestId('outlook-stale-GBP')).toHaveTextContent('1 of 1 balance not refreshed in 24 h.')
    // "Stale" is said once per card (the balance's freshness line): no pill in the card's header.
    expect(screen.getByTestId('outlook-GBP').querySelector('h3')!.textContent).toBe('GBP')
    // No line in the per-currency section combines EUR and GBP.
    for (const li of within(screen.getByRole('region', { name: 'By currency' })).getAllByRole('listitem')) {
      const t = li.textContent ?? ''
      expect(t.includes('EUR') && t.includes('GBP')).toBe(false)
    }
    expect(calls.find((c) => c.path === PATH)!.query.toString()).toBe('')
  })

  describe('payments confirmed while pending at the bank', () => {
    const withPending = (count: number, amount: string) => {
      const o = outlook()
      o.currencies[0] = { ...o.currencies[0]!, pending_payments: { count, amount: eur(amount) }, balance_less_still_due: eur('900.10') }
      return ok(o)
    }
    const waiting = { id: 'm1', transaction_id: 't1', occurrence_id: 'occ-1', state: 'confirmed', pending: true, needs_review: false, amount: eur('40.40'), bank_text_redacted: false, history: [], transaction: { id: 't1', date: '2026-11-14', description: 'GARDEN', counterparty: 'Fern', amount: eur('-40.40'), booking_status: 'pending' } }
    const open = async (reply: Reply, items: unknown[]) => {
      responder = () => reply
      calls = installApi({
        ...signedIn(), ['GET ' + PATH]: (r) => responder(r),
        'GET /api/v1/payment-matches': (r) => ok({ items: r.query.get('state') === 'confirmed' ? items : [], next_cursor: null }),
        'GET /api/v1/occurrences/occ-1': ok({ id: 'occ-1', commitment_id: 'c1', month: '2026-11', due_date: '2026-11-14' }),
        'GET /api/v1/commitments/c1': ok({ id: 'c1', name: 'Garden club' }),
      })
      renderApp('/outlook')
      const sum = within(await screen.findByTestId('outlook-EUR')).getByTestId('sum-pending')
      await userEvent.click(within(sum).getByRole('button'))
      return sum
    }

    it('are a line of the sum, and open to the payments with the server’s total', async () => {
      const sum = await open(withPending(1, '40.40'), [waiting, { ...waiting, id: 'm2', pending: false }, { ...waiting, id: 'm3', amount: gbp('3.00') }])
      expect(within(screen.getByTestId('outlook-EUR')).getByTestId('pending-payments')).toHaveTextContent(/Paid, taken off the balance−40\.40/)
      const payments = await within(sum).findByRole('list', { name: 'Payments taken off the balance' })
      expect(within(payments).getAllByRole('listitem')).toHaveLength(1)
      await waitFor(() => expect(payments).toHaveTextContent('Garden club'))
      expect(within(sum).getByTestId('together')).toHaveTextContent(/1 payment taken off.*40\.40/)
      expect(within(sum).queryByTestId('pending-differs')).not.toBeInTheDocument()
    })

    it('when the total counts more than is pending now, it says why', async () => {
      const sum = await open(withPending(2, '55.00'), [waiting])
      expect(await within(sum).findByTestId('pending-differs')).toHaveTextContent('These are not exactly the payments in the total below.')
    })

    it('lists a payment that came back, which the total has', async () => {
      const back = { ...waiting, id: 'm4', pending: false, needs_review: true, review_reason: 'already_paid', amount: eur('18.00') }
      const sum = await open(withPending(2, '58.40'), [waiting, back, { ...waiting, id: 'm5', review_reason: 'pending_dropped' }])
      expect(within(await within(sum).findByRole('list', { name: 'Payments taken off the balance' })).getAllByRole('listitem')).toHaveLength(2)
      expect(within(sum).queryByTestId('pending-differs')).not.toBeInTheDocument()
    })

    it('says so when only the sum differs', async () => {
      const sum = await open(withPending(1, '18.00'), [waiting])
      expect(await within(sum).findByTestId('pending-differs')).toHaveTextContent('These are not exactly the payments in the total below.')
    })

    it('without any there is no line', async () => {
      responder = () => withPending(0, '0.00')
      renderApp('/outlook')
      await screen.findByTestId('outlook-EUR')
      expect(screen.queryByTestId('sum-pending')).not.toBeInTheDocument()
      expect(screen.queryByTestId('pending-payments')).not.toBeInTheDocument()
    })
  })

  it('opens each total by keyboard to its items, in date order, ending in the same total', async () => {
    responder = () => ok(outlook())
    calls = installApi({ ...signedIn(), ['GET ' + PATH]: (r) => responder(r), 'GET /api/v1/outlook/items': ok(behind()) })
    renderApp('/outlook')
    const overdue = within(within(await screen.findByTestId('outlook-EUR')).getByTestId('sum-overdue'))
    await waitFor(() => expect(overdue.getByRole('button')).toHaveTextContent('2 items since 5 Sep'))
    const open = overdue.getByRole('button')
    expect(open).toHaveAttribute('aria-expanded', 'false')
    open.focus()
    await userEvent.keyboard('{Enter}')
    expect(open).toHaveAttribute('aria-expanded', 'true')
    expect(overdue.getAllByRole('listitem').map((x) => within(x).getAllByRole('link')[0]!.textContent)).toEqual(['Rent', 'Phone'])
    expect(overdue.getByText('2 items together').parentElement).toHaveTextContent('160.00 EUR')
    // Where a payment of an old month is recorded.
    expect(overdue.getByRole('link', { name: 'See September 2026' })).toHaveAttribute('href', '/month?month=2026-09')
    expect(calls.find((c) => c.path.endsWith('/outlook/items'))!.query.get('through')).toBe('2026-11')
  })

  it('says when the items behind a total are not loaded, and tries again', async () => {
    responder = () => ok(outlook())
    let broken = true
    installApi({ ...signedIn(), ['GET ' + PATH]: (r) => responder(r), 'GET /api/v1/outlook/items': () => (broken ? { status: 400, json: { code: 'invalid', message: 'boom', request_id: 'r' } } : ok(behind())) })
    renderApp('/outlook')
    const overdue = within(within(await screen.findByTestId('outlook-EUR')).getByTestId('sum-overdue'))
    await userEvent.click(overdue.getByRole('button'))
    expect(await overdue.findByText('These items are not loaded')).toBeInTheDocument()
    broken = false
    await userEvent.click(overdue.getByRole('button', { name: /Try again|Retry/ }))
    expect(await overdue.findByText('2 items together')).toBeInTheDocument()
  })

  it('shows what plans to pay later change beside, never instead of, what is still due, and marks the item', async () => {
    const base = outlook()
    const withPlans = outlook({
      currencies: [
        { ...base.currencies[0]!, planned_outflows: { total: eur('205.00'), deferred_in: eur('100.00'), deferred_beyond: eur('60.00'), adjustments: eur('5.00'), missed_count: 1, missed_outstanding: eur('60.00') } },
        { ...base.currencies[1]!, planned_outflows: { total: gbp('7.50'), deferred_in: gbp('0.00'), deferred_beyond: gbp('0.00'), adjustments: gbp('0.00') } },
      ],
    })
    installApi({ ...signedIn(), ['GET ' + PATH]: ok(withPlans), 'GET /api/v1/outlook/items': ok(behind()) })
    renderApp('/outlook')
    const e = within(await screen.findByTestId('outlook-EUR'))
    // The obligation rows are unchanged by plans.
    expect(e.getByTestId('sum-overdue')).toHaveTextContent('160.00 EUR')
    expect(e.getByTestId('sum-upcoming')).toHaveTextContent('100.00 EUR')
    expect(e.getByTestId('sum-later')).toHaveTextContent('Planned after 30 Nov')
    expect(e.getByTestId('sum-later')).toHaveTextContent('60.00 EUR')
    expect(e.getByTestId('sum-fees')).toHaveTextContent('Planned fees')
    expect(e.getByTestId('sum-fees')).toHaveTextContent('5.00 EUR')
    for (const [row, mark] of [['sum-overdue', 'Plan missed, was 2026-11-10'], ['sum-upcoming', 'Planned for 2026-12-04']] as const) {
      await userEvent.click(within(e.getByTestId(row)).getByRole('button'))
      expect(await within(e.getByTestId(row)).findByText(mark)).toBeInTheDocument()
    }
    // A currency with no plan effect has no rows for them.
    const g = within(screen.getByTestId('outlook-GBP'))
    expect(g.queryByTestId('sum-later')).toBeNull()
    expect(g.queryByTestId('sum-fees')).toBeNull()
  })

  it('shows the converted totals without calling a rates endpoint, and links to the rates page only with rates:read', async () => {
    responder = () => ({ status: 200, json: outlook() })
    // A role without rates:read (D-FX-R): the totals carry their own rates, so nothing here needs the rates API.
    calls = installApi({ ...signedIn(undefined, ['commitments:read', 'connections:read']), ['GET ' + PATH]: (r) => responder(r) })
    const first = renderApp('/outlook?currency=EUR')
    expect(await screen.findByRole('region', { name: 'Converted to EUR (secondary)' })).toBeInTheDocument()
    expect(screen.queryByTestId('outlook-rates-link')).toBeNull()
    expect(calls.some((c) => c.path.startsWith('/api/v1/rates'))).toBe(false)
    first.unmount()
    calls = installApi({ ...signedIn(), ['GET ' + PATH]: (r) => responder(r) })
    renderApp('/outlook?currency=EUR')
    expect(await screen.findByTestId('outlook-rates-link')).toBeInTheDocument()
  })

  it('flags the converted aggregate as incomplete and secondary, with the excluded rate', async () => {
    // GBP converts (a rate is used) while a third currency cannot: the figures are shown, with the exclusion beside them.
    const base = outlook()
    const usdStale = withState({ ...base.accounts[0]!, id: 'a4', name: 'Dollars', currency: 'USD', balances: [{ ...base.accounts[0]!.balances[0]!, amount: { amount: '10.00', currency: 'USD' } }] }, 'stale')
    responder = () => ({ status: 200, json: outlook({ accounts: [...base.accounts, usdStale], converted: { ...base.converted!, included: [{ currency: 'EUR', rate: null, age_seconds: null, from_cache: false, refresh_failed: false },
      { currency: 'USD', rate: { provider: 'frankfurter', source: 'ECB', base: 'USD', quote: 'EUR', value: '0.9000', date: '2026-11-16', retrieved_at: '2026-11-16T09:00:00Z', confirmed_through: '2026-11-16' }, age_seconds: 60, from_cache: false, refresh_failed: false }] } }) })
    renderApp('/outlook?currency=EUR')
    const conv = await screen.findByRole('region', { name: 'Converted to EUR (secondary)' })
    expect(within(conv).getByText('Incomplete')).toBeInTheDocument()
    expect(within(conv).getByText('1 of 2 balances not refreshed in 24 h')).toBeInTheDocument()
    expect(within(conv).getByText('Balance minus commitments still due').nextElementSibling).toHaveTextContent(/≈.*940\.50/)
    expect(within(conv).getByText(/GBP is not included: the exchange rate was last retrieved too long ago/)).toHaveTextContent('1 GBP = 1.1500 EUR, rate of 2026-11-09 from frankfurter (ECB)')
    expect(calls.find((c) => c.path === PATH)!.query.get('currency')).toBe('EUR')
  })

  it('shows account freshness and why an account is not counted', async () => {
    responder = () => ({ status: 200, json: outlook() })
    renderApp('/outlook')
    expect(within(await screen.findByTestId('account-a2')).getByText('Stale')).toBeInTheDocument()
    expect(within(screen.getByTestId('account-a3')).getByText(/Not counted: the bank has reported no balance/)).toBeInTheDocument()
  })

  it('says why a savings account or a card is not in the balance (ADR-0093)', async () => {
    const base = outlook()
    const [main, pounds] = base.accounts as [OutlookAccount, OutlookAccount]
    responder = () => ({ status: 200, json: outlook({ accounts: [
      main,
      { ...pounds, id: 'a4', purpose: 'savings', purpose_source: 'user', counted: false, not_counted_reason: 'purpose_not_counted' },
      { ...pounds, id: 'a5', purpose: 'credit_card', purpose_source: 'provider', counted: false, not_counted_reason: 'owed' },
    ] }) })
    renderApp('/outlook')
    expect(within(await screen.findByTestId('account-a4')).getByText(/Not counted: this account's purpose does not count toward the balance/)).toBeInTheDocument()
    expect(within(screen.getByTestId('account-a5')).getByText(/money owed and is never added to the balance/)).toBeInTheDocument()
  })

  it('says balances are not shown without the grant', async () => {
    calls = installApi({ ...signedIn(undefined, ['commitments:read']), ['GET ' + PATH]: (r) => responder(r) })
    responder = () => ({ status: 200, json: outlook({ balances: { shown: false, note: 'Bank balances are not shown: they need the connections:read grant.', stale_after_seconds: null }, accounts: [], converted: null,
      currencies: outlook().currencies.map((l) => ({ ...l, balance: null, balance_less_still_due: null, account_count: 0, stale_account_count: 0, oldest_balance_obtained_at: null, balance_as_of: null, payments_after_balance: null })) }) })
    renderApp('/outlook')
    expect(await screen.findByText(/need the connections:read grant/)).toBeInTheDocument()
    // Said above the figures too, not only under "About these figures".
    expect(screen.getByRole('note')).toHaveTextContent('You cannot read bank connections.')
    expect(screen.getByTestId('outlook-EUR')).toHaveTextContent('Bank balance not shown.')
    expect(within(screen.getByTestId('outlook-EUR')).queryByTestId('sum-now')).toBeNull()
    expect(screen.queryByRole('region', { name: /^Accounts counted/ })).toBeNull()
    // Without balances there is no difference to show.
    expect(screen.queryByText('Balance minus commitments still due')).toBeNull()
  })

  it('moves the window and keeps the last data when a refresh fails', async () => {
    let n = 0
    responder = (r) => (n++ === 0 ? { status: 200, json: outlook() } : r.query.get('through') === '2026-12' ? { status: 200, json: outlook({ window: { from: '2026-09', through: '2026-12', truncated: false, not_recorded_count: 0 } }) } : { status: 500, json: { code: 'internal', message: 'boom', request_id: 'r' } })
    renderApp('/outlook')
    await screen.findByTestId('outlook-EUR')
    await userEvent.click(screen.getByRole('button', { name: 'End of December' }))
    await waitFor(() => expect(screen.getByTestId('outlook-window')).toHaveTextContent(/through December 2026$/))
    expect(screen.getByRole('combobox', { name: 'Until' })).toHaveValue('2026-12')
    expect(screen.getByRole('button', { name: 'End of December' })).toHaveAttribute('aria-pressed', 'true')
    expect(calls.filter((c) => c.path === PATH).at(-1)!.query.get('through')).toBe('2026-12')
  })

  it('shows the failed state when nothing has loaded', async () => {
    responder = () => ({ status: 400, json: { code: 'validation_failed', message: 'through is out of range', request_id: 'r1' } })
    renderApp('/outlook')
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the outlook')
  })

  it('shows the balance date with each balance and the payments recorded after it, never netting them in', async () => {
    responder = () => ({ status: 200, json: outlook() })
    renderApp('/outlook')
    const e = within(await screen.findByTestId('outlook-EUR'))
    expect(e.getByTestId('sum-now')).toHaveTextContent('Now')
    expect(e.getByTestId('outlook-balance-meta-EUR')).toHaveTextContent(/^1 account · fetched .* · bank date 2026-11-15/)
    expect(e.getAllByText(/1.200.50/).length).toBeGreaterThan(0)
    const note = screen.getByTestId('outlook-after-EUR')
    expect(note).toHaveTextContent(/^This difference may be too high\. 2 payments \(35\.00\sEUR.*\) recorded as paid after this balance's date are already off "still due" but may not be in the bank balance yet\. The balance is shown as the bank reported it\.$/)
    // No caveat when nothing was recorded after the balance's date.
    expect(screen.queryByTestId('outlook-after-GBP')).toBeNull()
    expect(screen.getByTestId('outlook-balance-meta-GBP')).toHaveTextContent('bank date 2026-11-13')
  })

  it('shows only the explanation when nothing besides the reporting currency converts', async () => {
    responder = () => ({ status: 200, json: outlook({ converted: { ...outlook().converted!, excluded: [{ currency: 'GBP', status: 'missing', reason: 'no_provider', rate: null }] } }) })
    renderApp('/outlook?currency=EUR')
    const conv = await screen.findByRole('region', { name: 'Converted to EUR (secondary)' })
    expect(within(conv).getByText(/no other currency could be converted/)).toBeInTheDocument()
    expect(within(conv).getByText(/GBP: no exchange-rate provider is configured/)).toBeInTheDocument()
    expect(conv.querySelector('dl')).toBeNull()
    expect(within(conv).queryByText(/940.50/)).toBeNull()
  })

  it('leaves the converted section out when every amount is already in the reporting currency (only when relevant)', async () => {
    responder = () => ({ status: 200, json: outlook({ converted: { ...outlook().converted!, complete: true, excluded: [] } }) })
    renderApp('/outlook?currency=EUR')
    await screen.findByTestId('outlook-EUR')
    expect(screen.queryByRole('region', { name: /^Converted to/ })).toBeNull()
    expect(screen.queryByTestId('outlook-converted-none')).toBeNull()
  })

  it('says how many occurrences before tracking started are not counted, and how fresh is fresh', async () => {
    responder = () => ({ status: 200, json: outlook({ window: { from: '2025-12', through: '2026-11', truncated: false, not_recorded_count: 3 }, balances: { ...outlook().balances, stale_after_seconds: 5400 } }) })
    renderApp('/outlook')
    expect(await screen.findByTestId('outlook-not-recorded')).toHaveTextContent('3 occurrences were due before the commitments they belong to were created, so they are left out of these figures. They show as "not recorded" in the monthly view for the month they were due.')
    expect(screen.getByTestId('outlook-stale-GBP')).toHaveTextContent('1 of 1 balance not refreshed in 90 min.')
    expect(screen.getByTestId('outlook-window')).toHaveTextContent('Everything still owed since your first commitment started (December 2025), through November 2026')
  })

  it('words the not-fresh count by state, so an account refreshed recently but now needing reconnect is not called stale', async () => {
    const base = outlook()
    responder = () => ({ status: 200, json: outlook({
      accounts: base.accounts.map((a) => (a.id === 'a2' ? withState(a, 'reconnect_required') : a)),
    }) })
    renderApp('/outlook')
    const g = within(await screen.findByTestId('outlook-GBP'))
    expect(g.getByTestId('outlook-stale-GBP')).toHaveTextContent('1 of 1 balance not fresh: 1 needs reconnect.')
    expect(g.queryByText(/not refreshed in/)).toBeNull()
  })

  it('names each state when the not-fresh balances differ, and says "not refreshed" only for stale ones', async () => {
    const base = outlook()
    const eur = base.accounts[0]!
    responder = () => ({ status: 200, json: outlook({
      currencies: base.currencies.map((l) => (l.currency === 'EUR' ? { ...l, account_count: 3, stale_account_count: 2 } : l)),
      accounts: [...base.accounts, withState(eur, 'disconnected', 'a6'), withState(eur, 'stale', 'a7')],
    }) })
    installApi({ ...signedIn(), ['GET ' + PATH]: (r) => responder(r), 'GET /api/v1/bank-connections': banks(connection({ id: 'c1', status: 'disconnected' })) })
    renderApp('/outlook')
    const e = within(await screen.findByTestId('outlook-EUR'))
    await waitFor(() => expect(e.getByTestId('outlook-stale-EUR')).toHaveTextContent('2 of 3 balances not fresh: 1 disconnected, 1 stale.'))
    expect(e.queryByText(/not refreshed in/)).toBeNull()
  })

  it('names a failed refresh and a never-refreshed account by their own state', async () => {
    const base = outlook()
    responder = () => ({ status: 200, json: outlook({
      accounts: base.accounts.map((a) => (a.id === 'a2' ? withState(a, 'failed') : a)),
    }) })
    renderApp('/outlook')
    expect(within(await screen.findByTestId('outlook-GBP')).getByTestId('outlook-stale-GBP')).toHaveTextContent('1 of 1 balance not fresh: 1 last refresh failed.')
  })

  // The note reads each balance as the line above it does: the account read with its bank's access.
  const AT = '2026-11-13T08:00:00Z'
  const RENEWED = '2026-11-14T08:00:00Z'
  const refusal = { kind: 'reconnect_required' as const, code: 'EXPIRED_SESSION' }
  const renewed = connection({ id: 'c1', consent_granted_at: RENEWED, freshness: 'failed', last_refresh_run: run({ started_at: AT, outcome: 'failed', error: refusal }) })
  const refusedAt = (a: OutlookAccount, lastSuccess: string | null): OutlookAccount => ({ ...a, freshness: { ...a.freshness, state: 'failed', stale: true, last_success_at: lastSuccess, last_attempt_at: AT, last_error_kind: 'reconnect_required' } })

  it.each<[string, BankConnection, (a: OutlookAccount) => OutlookAccount, string, RegExp]>([
    ['renewed, figures from before', renewed, (a) => refusedAt(a, AT), '1 of 1 balance not fresh: 1 not fetched since renewal.', /stale/i],
    ['renewed, never fetched', renewed, (a) => refusedAt(a, null), '1 of 1 balance not fresh: 1 not fetched yet.', /not fetched/i],
    ['never fetched', connection({ id: 'c1' }), (a) => withState(a, 'never_refreshed'), '1 of 1 balance not fresh: 1 not fetched yet.', /not fetched/i],
    ['application off', connection({ id: 'c1', status: 'disconnected', schedule: noProvider }), (a) => withState(a, 'disconnected'), '1 of 1 balance not fresh: 1 with application off.', /application off/i],
    ['access ended', reconnectRequired({ id: 'c1' }), (a) => a, '1 of 1 balance not fresh: 1 needs reconnect.', /reconnect/i],
  ])('says in the note what the balance line says: %s', async (_, c, change, note, line) => {
    const base = outlook()
    installApi({
      ...signedIn(),
      ['GET ' + PATH]: ok(outlook({ accounts: base.accounts.map((a) => (a.id === 'a2' ? change(a) : a)) })),
      'GET /api/v1/bank-connections': banks(c),
    })
    renderApp('/outlook')
    const g = within(await screen.findByTestId('outlook-GBP'))
    await waitFor(() => expect(g.getByTestId('outlook-stale-GBP')).toHaveTextContent(note))
    expect(g.getByTestId('outlook-balance-meta-GBP')).toHaveTextContent(line)
  })

  it('gives the count only when why one balance reads as disconnected is not known', async () => {
    const base = outlook()
    responder = () => ({ status: 200, json: outlook({
      currencies: base.currencies.map((l) => (l.currency === 'EUR' ? { ...l, account_count: 3, stale_account_count: 2 } : l)),
      accounts: [...base.accounts, withState(base.accounts[0]!, 'disconnected', 'a6'), withState(base.accounts[0]!, 'stale', 'a7')],
    }) })
    renderApp('/outlook')
    const e = within(await screen.findByTestId('outlook-EUR'))
    expect(e.getByTestId('outlook-stale-EUR')).toHaveTextContent(/^2 of 3 balances not fresh\.$/)
  })

  it('orders the states worst first', async () => {
    const base = outlook()
    const eur = base.accounts[0]!
    installApi({
      ...signedIn(),
      ['GET ' + PATH]: ok(outlook({
        currencies: base.currencies.map((l) => (l.currency === 'EUR' ? { ...l, account_count: 4, stale_account_count: 4 } : l)),
        accounts: [withState(eur, 'never_refreshed', 'n'), refusedAt({ ...eur, id: 'r1' }, AT), refusedAt({ ...eur, id: 'r2' }, AT), { ...withState(eur, 'reconnect_required', 'x'), connection_id: 'c2' }],
      })),
      'GET /api/v1/bank-connections': banks(renewed, reconnectRequired({ id: 'c2' })),
    })
    renderApp('/outlook')
    const e = within(await screen.findByTestId('outlook-EUR'))
    await waitFor(() => expect(e.getByTestId('outlook-stale-EUR')).toHaveTextContent('4 of 4 balances not fresh: 1 needs reconnect, 2 not fetched since renewal, 1 not fetched yet.'))
  })

  it('falls back to a plain "not fresh" when the states cannot be matched to the count', async () => {
    const base = outlook()
    responder = () => ({ status: 200, json: outlook({ accounts: base.accounts.map((a) => withState(a, 'fresh')) }) })
    renderApp('/outlook')
    const g = within(await screen.findByTestId('outlook-GBP'))
    expect(g.getByTestId('outlook-stale-GBP')).toHaveTextContent(/^1 of 1 balance not fresh\./)
    expect(g.queryByText(/not refreshed in/)).toBeNull()
  })

  it('does not refer to figures above when the reporting currency has no line', async () => {
    const base = outlook()
    responder = () => ({ status: 200, json: outlook({
      currencies: [base.currencies[1]!],
      accounts: base.accounts.filter((a) => a.id !== 'a1'),
      converted: { currency: 'USD', complete: false, still_due: { amount: '7.50', currency: 'GBP' }, overdue: { amount: '7.50', currency: 'GBP' }, balance: null, balance_less_still_due: null,
        balance_account_count: 0, stale_balance_account_count: 0, included: [], excluded: [{ currency: 'GBP', status: 'stale', reason: 'not_retrieved_recently', rate: null }] },
    }) })
    renderApp('/outlook?currency=USD')
    const conv = await screen.findByRole('region', { name: 'Converted to USD (secondary)' })
    expect(within(conv).getByText(/There are no USD amounts on this page; the others are not included:/)).toBeInTheDocument()
    expect(conv).not.toHaveTextContent('figures above')
    expect(within(conv).getByText(/GBP: the exchange rate was last retrieved too long ago/)).toBeInTheDocument()
  })

  it('shows no converted section when no amount is recorded at all, only the empty state', async () => {
    responder = () => ({ status: 200, json: outlook({ currencies: [], accounts: [], converted: { currency: 'USD', complete: true, still_due: { amount: '0.00', currency: 'USD' }, overdue: { amount: '0.00', currency: 'USD' }, balance: null, balance_less_still_due: null,
      balance_account_count: 0, stale_balance_account_count: 0, included: [], excluded: [] } }) })
    renderApp('/outlook?currency=USD')
    expect(await screen.findByRole('heading', { name: 'Nothing to compare yet' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: /^Converted to/ })).toBeNull()
  })

  it('says the payments-after-balance caveat with the comparison it qualifies', async () => {
    responder = () => ({ status: 200, json: outlook() })
    renderApp('/outlook')
    await screen.findByTestId('outlook-EUR')
    expect(screen.getByTestId('comparison-EUR')).toContainElement(screen.getByTestId('outlook-after-EUR'))
    // The GBP line has no payments after its balance, so it has no caveat.
    expect(within(screen.getByTestId('comparison-GBP')).queryByRole('note')).toBeNull()
  })

  it('says "updated", not "fetched", for the page\'s own time when it is offline, stale or could not refresh', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      let n = 0
      responder = () => (n++ === 0 ? { status: 200, json: outlook() } : { status: 400, json: { code: 'invalid', message: 'boom', request_id: 'r' } })
      renderApp('/outlook')
      await screen.findByTestId('outlook-EUR')
      await act(() => vi.advanceTimersByTimeAsync(STALE_AFTER_MS + 60_000))
      const strip = screen.getByRole('region', { name: 'Data freshness' })
      expect(strip).toHaveTextContent(/Stale, updated \d+ min ago/)
      const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
      act(() => void window.dispatchEvent(new Event('offline')))
      expect(strip).toHaveTextContent(/Showing the outlook updated \d+ min ago/)
      onLine.mockRestore()
      act(() => void window.dispatchEvent(new Event('online')))
      await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('button', { name: 'Refresh' }))
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/last data received, updated \d+ min ago/))
      expect(strip).not.toHaveTextContent('fetched')
    } finally {
      vi.useRealTimers()
    }
  })

  it('offers no bank to connect in the empty state when the outlook shows no balances, whatever /me says', async () => {
    // As for the read-only role before /me has arrived: only the outlook's own answer is there.
    responder = () => ({ status: 200, json: outlook({ currencies: [], converted: null, accounts: [], balances: { shown: false, note: 'Bank balances are not shown.', stale_after_seconds: null } }) })
    renderApp('/outlook')
    expect(await screen.findByRole('heading', { name: 'Nothing to compare yet' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /connect a bank/ })).toBeNull()
  })

  it('points the empty state at the Connections page', async () => {
    responder = () => ({ status: 200, json: outlook({ currencies: [], converted: null, accounts: [] }) })
    renderApp('/outlook')
    expect(await screen.findByRole('link', { name: 'connect a bank on the Connections page' })).toHaveAttribute('href', '/connections')
  })

  it('lists every account with its purpose, your change beside the bank type, and why it is not counted', async () => {
    const base = outlook()
    const [main, pounds] = base.accounts as [OutlookAccount, OutlookAccount]
    responder = () => ({ status: 200, json: outlook({ accounts: [
      { ...main, purpose: 'day_to_day', purpose_source: 'provider', provider_account_type: 'CACC' },
      { ...pounds, id: 'a4', name: 'Rainy day', purpose: 'emergency_fund', purpose_source: 'user', provider_account_type: 'SVGS', counted: false, not_counted_reason: 'purpose_not_counted' },
    ] }) })
    renderApp('/outlook')
    // The heading counts the counted accounts only (1 of the 2 listed), as the card's "N accounts" does.
    const table = within(await screen.findByRole('region', { name: 'Accounts counted 1' }))
    expect(table.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Account', 'Purpose', 'Bank data', 'Balance', 'In the balance above'])
    const main_ = within(table.getByTestId('account-a1'))
    expect(main_.getByText('Day-to-day')).toBeInTheDocument()
    expect(main_.getByText('bank type Current (CACC)')).toBeInTheDocument()
    expect(main_.getByText('Counted')).toBeInTheDocument()
    expect(main_.queryByText('Set by you')).toBeNull()
    const rainy = within(table.getByTestId('account-a4'))
    expect(rainy.getByText('Emergency fund')).toBeInTheDocument()
    expect(rainy.getByText('Set by you')).toBeInTheDocument()
    expect(rainy.getByText('bank type Savings (SVGS)')).toBeInTheDocument()
    expect(rainy.getByText("Not counted: this account's purpose does not count toward the balance.")).toBeInTheDocument()
  })

  it('shows the stale note under the bars from the server dates, and none for a recent balance', async () => {
    const base = outlook()
    responder = () => ({ status: 200, json: outlook({ currencies: [{ ...base.currencies[0]!, balance_as_of: '2026-10-31', stale_account_count: 1 }, base.currencies[1]!] }) })
    renderApp('/outlook')
    // The note names the fetch clock only; the bank date and its age are on the balance line, not repeated here.
    const note = await screen.findByTestId('outlook-stale-EUR')
    expect(note).toHaveTextContent('1 of 1 balance not fresh.')
    expect(note).not.toHaveTextContent('days old')
    expect(screen.getByTestId('outlook-stale-GBP')).not.toHaveTextContent('days old')
  })

  it("shows the bank date's age on a stale balance line, as well as Stale", async () => {
    const base = outlook()
    const staleA1 = base.accounts.map((a) => (a.id === 'a1' ? { ...a, freshness: { ...a.freshness, state: 'stale' as const, stale: true } } : a))
    responder = () => ({ status: 200, json: outlook({ accounts: staleA1, currencies: [{ ...base.currencies[0]!, balance_as_of: '2026-10-31', stale_account_count: 1 }, base.currencies[1]!] }) })
    renderApp('/outlook')
    const meta = await screen.findByTestId('outlook-balance-meta-EUR')
    // Fetched 16 Nov, bank date 31 Oct: 16 days. The age is said beside the bank date, whatever the state.
    expect(meta.textContent).toMatch(/bank date 2026-10-31\s·\s16 days old\s·\sStale/)
  })

  it('offers the through, convert and bucket choices in the header row and keeps them in the address', async () => {
    responder = () => ({ status: 200, json: outlook() })
    renderApp('/outlook')
    const through = await screen.findByRole('combobox', { name: 'Until' })
    expect([...through.querySelectorAll('option')].map((o) => o.textContent).slice(0, 2)).toEqual(['2026-11-30', '2026-12-31'])
    await userEvent.selectOptions(through, '2027-02')
    await waitFor(() => expect(calls.filter((c) => c.path === PATH).at(-1)!.query.get('through')).toBe('2027-02'))
    const convert = screen.getByRole('combobox', { name: 'Convert to' })
    await userEvent.selectOptions(convert, 'GBP')
    await waitFor(() => expect(calls.filter((c) => c.path === PATH).at(-1)!.query.get('currency')).toBe('GBP'))
  })

  it('offers no conversion choice when there is one currency only', async () => {
    const base = outlook()
    responder = () => ({ status: 200, json: outlook({ currencies: [base.currencies[0]!], converted: null }) })
    renderApp('/outlook')
    await screen.findByTestId('outlook-EUR')
    expect(screen.queryByRole('combobox', { name: 'Convert to' })).toBeNull()
  })
})

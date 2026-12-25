import { onlineManager, QueryClient } from '@tanstack/react-query'
import { asksAndKeeps, closedUnasked, closesAtOnce, discards } from '@/test/close-question'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { waitClickable } from '@/test/clickable'
import { makeQueryClient } from '@/lib/query'
import { installApi, renderApp, session, signedIn, type Reply, type Req } from '@/test/fake-api'
import { manualPaymentsKey } from './api'
import { matchesKey } from '@/features/matches/api'
import { bankPaidCount } from './month-model'
import { item, payment, summary } from './fixtures'
import { account, connection, outage, run } from '@/features/banking/fixtures'
import type { BankAccount, BankConnection } from '@/features/banking/types'
import type { MonthSummary } from './types'

// jsdom has no pointer capture; Radix Toast and DropdownMenu call it on pointer events (as in home-page.test).
beforeAll(() => {
  const p = Element.prototype as unknown as Record<string, unknown>
  p.hasPointerCapture ??= () => false
  p.setPointerCapture ??= () => {}
  p.releasePointerCapture ??= () => {}
  p.scrollIntoView ??= () => {}
})


let calls: Req[]
let responder: (c: Req) => Reply | Promise<Reply>

const json = (status: number, body: unknown): Reply => ({ status, json: body })
const noContent = (): Reply => ({ status: 204 })
const MONTH = '/api/v1/occurrences/summary'
const PAY = '/api/v1/occurrences/a/manual-payments'
const OVERRIDE = '/api/v1/occurrences/a/status-override'
const saved = (version = 3, amount = '10.00') => json(201, { id: 'p1', occurrence_id: 'a', amount: { amount, currency: 'EUR' }, paid_on: '2026-11-21', version })

let banks: Reply
beforeEach(() => {
  banks = json(200, { items: [], next_cursor: null })
  calls = installApi({
    ...signedIn(),
    'GET /api/v1/bank-connections': () => banks,
    ['GET ' + MONTH]: (r) => responder(r),
    ['POST ' + PAY]: (r) => responder(r),
    ['DELETE ' + PAY + '/p1']: (r) => responder(r),
    ['PUT ' + OVERRIDE]: (r) => responder(r),
    ['DELETE ' + OVERRIDE]: (r) => responder(r),
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

const open = (client?: QueryClient) => renderApp('/month?month=2026-11', client)
const sheet = (name = 'Record a payment') => screen.findByRole('dialog', { name })
const toast = (text: string | RegExp) => screen.findAllByText(text).then((all) => all[0]!)
// Undo in a Toast: wait until the button is clickable (no Sheet, menu or Toast viewport lock above it), then click.
const clickUndo = async () => {
  const undo = await screen.findByRole('button', { name: 'Undo' })
  await waitClickable(undo)
  await userEvent.click(undo)
}

describe('Month page', () => {
  it('loads the month from the summary endpoint, with the month as h1 and its description', async () => {
    responder = () => json(200, summary([item('a')]))
    open()
    expect(await screen.findByText('Rent a')).toBeInTheDocument()
    expect(calls.find((c) => c.path === MONTH)!.query.get('month')).toBe('2026-11')
    expect(screen.getByRole('heading', { level: 1, name: 'November 2026' })).toBeInTheDocument()
    expect(screen.getByText(/Statuses as of/)).toHaveTextContent('Statuses as of 2026-11-21')
    await waitFor(() => expect(screen.getByTestId('month-bank-line')).toHaveTextContent('no bank connected'))
  })

  it('names the neighbouring months on the arrows, and offers Today only away from the current month', async () => {
    responder = (r) => json(200, summary([item('a')], { month: r.query.get('month') ?? '2026-11' }))
    renderApp('/month?month=2026-10')
    expect(await screen.findByRole('button', { name: 'Previous month, September 2026' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next month, November 2026' })).toBeInTheDocument()
    // The signed-in fixture's reporting day is 2026-11-30.
    await userEvent.click(await screen.findByRole('button', { name: 'Today, November 2026' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'November 2026' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Today/ })).toBeNull()
  })

  it('shows the failed state when the server errors, and recovers on retry', async () => {
    let n = 0
    responder = () => (n++ < 1 ? json(400, { code: 'validation_failed', message: 'month is out of range', request_id: 'r1' }) : json(200, summary([item('a')])))
    open()
    expect(await screen.findByRole('alert')).toHaveTextContent('month is out of range')
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Rent a')).toBeInTheDocument()
  })

  it('a request that never reaches the server shows the offline state, not a failure', async () => {
    responder = () => {
      throw new TypeError('Failed to fetch')
    }
    open(new QueryClient({ defaultOptions: { queries: { retry: false } } }))
    expect(await screen.findByText(/No month has loaded yet/)).toBeInTheDocument()
    expect(screen.queryByText('Could not load this month')).toBeNull()
  })

  it('records a payment in the Sheet: Not confirmed yet while pending, saved only after the server answers, then Undo from the Toast', async () => {
    let release: (r: Reply) => void = () => {}
    const posted = new Promise<Reply>((res) => (release = res))
    let paid = false
    responder = (c) => {
      if (c.method === 'POST') return posted
      if (c.method === 'DELETE') {
        paid = false
        return noContent()
      }
      return json(200, paid ? summary([item('a', { payment: payment({ status: 'paid' }) })]) : summary([item('a')]))
    }
    const client = makeQueryClient()
    // A payment also changes which match decisions can still be undone: the match lists load again (ADR-0045).
    client.setQueryData([...matchesKey, 'recent'], [])
    open(client)
    await userEvent.click(await screen.findByRole('button', { name: 'Record a payment' }))
    const dialog = await sheet()
    const form = within(dialog).getByRole('form', { name: 'Record a payment' })
    expect(within(form).getByLabelText(/Amount paid/)).toHaveValue('10.00') // the server's outstanding amount, not computed here
    expect(within(form).getByLabelText('Paid on (YYYY-MM-DD)')).toHaveValue('2026-11-21')
    await userEvent.click(within(form).getByRole('button', { name: 'Save payment' }))
    expect(await within(form).findByText('Not confirmed yet')).toBeInTheDocument()
    const post = calls.find((c) => c.method === 'POST')!
    expect(post.path).toBe(PAY)
    expect(post.headers['X-CSRF-Token']).toBe('csrf-abc')
    expect(post.body).toEqual({ amount: { amount: '10.00', currency: 'EUR' }, paid_on: '2026-11-21' })

    paid = true
    release(saved(3, '12.50')) // the server's answer, not the 10.00 typed in the form
    const root = (await toast('Payment recorded for Rent a')).closest('li')!
    await waitFor(() => expect(client.getQueryState([...matchesKey, 'recent'])?.isInvalidated).toBe(true))
    // The Toast shows the amount the server saved (the POST answer), exact and with its currency.
    expect(root.querySelector('[data-amount="visual"]')).toHaveTextContent('12.50' + '\u202f' + 'EUR', { normalizeWhitespace: false })
    expect(within(root).getByText('12.50 Euro')).toHaveClass('sr-only')
    expect(root).not.toHaveTextContent('10.00')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Record a payment' })).toBeNull())
    await waitFor(() => expect(screen.getByTestId('occurrence-row')).toHaveAttribute('data-group', 'paid'))

    await clickUndo()
    const del = await waitFor(() => calls.find((c) => c.method === 'DELETE')!)
    expect(del.path).toBe(PAY + '/p1')
    expect(del.headers['If-Match']).toBe('"3"')
    await waitFor(() => expect(screen.getByTestId('occurrence-row')).toHaveAttribute('data-group', 'upcoming'))
    // A match card reads the occurrence's record list to say what counts again (X5k): Undo marks it stale too.
    expect(client.getQueryState(manualPaymentsKey('a'))?.isInvalidated ?? true).toBe(true)
  })

  it('a failed save says it was not saved, keeps the typed values and changes no status', async () => {
    responder = (c) => (c.method === 'POST' ? json(422, { code: 'validation_failed', message: 'amount must be a decimal', field: 'amount', request_id: 'r' }) : json(200, summary([item('a')])))
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Record a payment' }))
    const form = within(await sheet()).getByRole('form', { name: 'Record a payment' })
    const amount = within(form).getByLabelText(/Amount paid/)
    await userEvent.clear(amount)
    await userEvent.type(amount, 'abc')
    await userEvent.click(within(form).getByRole('button', { name: 'Save payment' }))
    const alert = await within(form).findByRole('alert')
    expect(alert).toHaveTextContent('Payment not saved')
    expect(amount).toHaveValue('abc')
    expect(screen.queryByText(/Payment recorded for/)).toBeNull()
  })

  it('an undo of a record that changed elsewhere says it was not deleted, and offers no other try', async () => {
    responder = (c) => {
      if (c.method === 'POST') return saved(1)
      if (c.method === 'DELETE') return json(409, { code: 'version_conflict', message: 'the payment changed', request_id: 'r' })
      return json(200, summary([item('a')]))
    }
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Record a payment' }))
    await userEvent.click(within(await sheet()).getByRole('button', { name: 'Save payment' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Record a payment' })).toBeNull())
    await clickUndo()
    expect(await toast(/The record changed elsewhere since you made it, so it was not deleted/)).toBeInTheDocument()
  })

  it('opens the Sheet from a row for that occurrence, and returns focus to the row button when it closes', async () => {
    responder = () => json(200, summary([item('a'), item('b')]))
    open()
    const opener = await screen.findByRole('button', { name: /^Record payment for Rent b/ })
    await userEvent.click(opener)
    const dialog = await sheet()
    expect(within(dialog).getByTestId('panel-occurrence')).toHaveTextContent('Rent b')
    expect(within(dialog).queryByLabelText('Occurrence')).toBeNull() // a row's form stays on that row
    await waitFor(() => expect(within(dialog).getByLabelText(/Amount paid/)).toHaveFocus())
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(opener).toHaveFocus())
  })

  it('returns focus to the row ⋯ button after a Sheet opened from its menu', async () => {
    responder = () => json(200, summary([item('a')]))
    open()
    const menu = await screen.findByRole('button', { name: /^Actions for Rent a/ })
    await userEvent.click(menu)
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Details' }))
    const dialog = await sheet('Rent a')
    expect(dialog).toHaveTextContent('Original due date 2026-11-25')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(menu).toHaveFocus())
  })

  it('returns focus to the header button when the Sheet opened from it is cancelled', async () => {
    responder = () => json(200, summary([item('a')]))
    open()
    const header = await screen.findByRole('button', { name: 'Record a payment' })
    await userEvent.click(header)
    await userEvent.click(within(await sheet()).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(header).toHaveFocus())
  })

  it('the Sheet opened from the header lets you choose the occurrence', async () => {
    responder = () => json(200, summary([item('a'), item('b')]))
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Record a payment' }))
    const dialog = await sheet()
    await userEvent.selectOptions(within(dialog).getByLabelText('Occurrence'), 'b')
    expect(within(dialog).getByTestId('panel-occurrence')).toHaveTextContent('Rent b')
  })

  it('the primary action is disabled in an empty month and when every occurrence is paid', async () => {
    responder = () => json(200, summary([]))
    const { unmount } = open()
    expect(await screen.findByRole('button', { name: 'Record a payment' })).toBeDisabled()
    unmount()
    responder = () => json(200, summary([item('a', { payment: payment({ status: 'paid' }) })]))
    open()
    await screen.findByText('Rent a')
    expect(screen.getByRole('button', { name: 'Record a payment' })).toBeDisabled()
  })

  it('does not switch occurrence when the one in the Sheet is paid elsewhere: says so and cannot save', async () => {
    let gone = false
    responder = () => json(200, summary(gone ? [item('b')] : [item('a'), item('b')]))
    const client = makeQueryClient()
    open(client)
    await userEvent.click(await screen.findByRole('button', { name: /^Record payment for Rent a/ }))
    const dialog = await sheet()
    const amount = within(dialog).getByLabelText(/Amount paid/)
    await userEvent.clear(amount)
    await userEvent.type(amount, '7.00')
    gone = true
    await client.invalidateQueries({ queryKey: ['occurrences', 'summary'] })
    expect(await within(dialog).findByText(/is no longer unpaid/, { selector: 'p' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Save payment' })).toBeDisabled()
    expect(amount).toHaveValue('7.00')
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
  })

  it('Record a payment skips a cancelled row and opens the first unpaid one', async () => {
    const cancelled = payment({ status: 'cancelled', derived_status: 'cancelled', timing: null, outstanding_amount: { amount: '0.00', currency: 'EUR' } })
    calls = installApi({
      ...signedIn(),
      ['GET ' + MONTH]: (r) => responder(r),
      ['POST /api/v1/occurrences/b/manual-payments']: (r) => responder(r),
    })
    responder = (c) => (c.method === 'POST' ? json(201, { id: 'p9', occurrence_id: 'b', amount: { amount: '10.00', currency: 'EUR' }, paid_on: '2026-11-21', version: 1 }) : json(200, summary([item('a', { payment: cancelled }), item('b')])))
    open()
    await screen.findByText('Rent a')
    await userEvent.click(screen.getByRole('button', { name: 'Record a payment' }))
    await userEvent.click(within(await sheet()).getByRole('button', { name: 'Save payment' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.path).toBe('/api/v1/occurrences/b/manual-payments'))
  })
})

describe('Month page: suggestion pointers', () => {
  it('points an unpaid row with a waiting bank suggestion to that occurrence on /matches, and no other row', async () => {
    responder = () => json(200, summary([item('a'), item('b')]))
    calls = installApi({
      ...signedIn(),
      ['GET ' + MONTH]: (r) => responder(r),
      'GET /api/v1/payment-matches': (r) => ({ json: { items: r.query.get('state') === 'suggested' ? [{ id: 'm1', occurrence_id: 'a', transaction: { description: 'RENT NOV', amount: { amount: '-10.00', currency: 'EUR' } } }] : [], next_cursor: null } }),
    })
    open()
    const pointer = await screen.findByTestId('suggestion-waiting')
    expect(pointer).toHaveTextContent('A bank transaction may pay this: RENT NOV')
    expect(pointer).toHaveAttribute('href', '/matches?occurrence=a')
    expect(screen.getAllByTestId('suggestion-waiting')).toHaveLength(1)
    expect(pointer.closest('li')).toHaveTextContent('Rent a')
  })

  it('reads every page of the waiting suggestions', async () => {
    responder = () => json(200, summary([item('a'), item('b')]))
    calls = installApi({
      ...signedIn(),
      ['GET ' + MONTH]: (r) => responder(r),
      'GET /api/v1/payment-matches': (r) => ({
        json: r.query.get('state') !== 'suggested' ? { items: [], next_cursor: null }
          : r.query.get('cursor') ? { items: [{ id: 'm2', occurrence_id: 'b', transaction: null }], next_cursor: null }
          : { items: [{ id: 'm1', occurrence_id: 'a', transaction: null }], next_cursor: 'c2' },
      }),
    })
    open()
    await waitFor(() => expect(screen.getAllByTestId('suggestion-waiting')).toHaveLength(2))
  })
})

describe('Month page: the bank part of the description', () => {
  const withBank = (state: string, ...connections: BankConnection[]): MonthSummary => {
    banks = json(200, { items: connections, next_cursor: null })
    const s = summary([item('a', { payment: payment({ status: 'paid', bank_evidence_count: 1, evidence_count: 1 }) })])
    const at = '2026-11-21T09:00:00Z'
    const bank = { available: true, connections: 1, state: state as 'fresh', last_success_at: at, note: '', reading: state as 'fresh', banks: 1, banks_affected: 1, accounts: 1, bank_date: null, oldest_success_at: at }
    return { ...s, freshness: { ...s.freshness, bank } }
  }
  const fetched = (over: Partial<BankAccount['freshness']> = {}, balanceDate = '2026-11-20') =>
    account({
      freshness: { ...account().freshness, ...over },
      balances: [{ type: 'booked', amount: { amount: '1.00', currency: 'EUR' }, reference_date: balanceDate, obtained_at: '2026-11-21T08:00:00Z' }],
    })
  const line = async (words: RegExp) => {
    open()
    const el = await screen.findByTestId('month-bank-line')
    await waitFor(() => expect(el).toHaveTextContent(words))
    return el
  }

  it('says current only for a fresh fetch, with the fetch age and the bank matches', async () => {
    const s = withBank('fresh', connection({ accounts: [fetched()] }))
    responder = () => json(200, s)
    await line(/^bank data current, fetched/)
    expect(screen.getByText('1 commitment paid by a bank match')).toBeInTheDocument()
  })

  // The server's summary says "fresh" or something older in each of these: the connections decide, as on Accounts.
  const renewed = connection({
    consent_granted_at: '2026-11-21T10:00:00Z',
    freshness: 'failed',
    accounts: [fetched({ state: 'failed', last_error: { kind: 'reconnect_required', code: 'EXPIRED_SESSION' } })],
    last_refresh_run: run({ outcome: 'failed', error: { kind: 'reconnect_required', code: 'EXPIRED_SESSION' } }),
  })
  it.each([
    ['access that was renewed and not fetched since', 'failed', renewed, /^bank data stale, fetched/],
    ['an old bank date', 'fresh', connection({ accounts: [fetched({}, '2026-11-01')] }), /^bank date 2026-11-01, fetched/],
    ['an application that is off', 'disconnected', connection({ status: 'disconnected', schedule: { state: 'no_provider', next_attempt_at: null, consecutive_failures: 0 }, accounts: [fetched()] }), /^application off, fetched/],
    ['ended access that the stored status does not say yet', 'failed', connection({ freshness: 'failed', last_error: { kind: 'reconnect_required', code: 'X' }, accounts: [fetched()] }), /^reconnect needed, fetched/],
    ['a failed refresh', 'failed', outage({ accounts: [fetched({ state: 'failed' })] }), /^bank refresh failed, fetched/],
    ['a bank that was never fetched', 'never_refreshed', connection({ freshness: 'never_refreshed', accounts: [fetched({ state: 'never_refreshed', last_success_at: null })] }), /^not fetched yet$/],
    ['a bank you disconnected', 'disconnected', connection({ status: 'disconnected', freshness: 'disconnected' }), /^no bank is being fetched$/],
  ])('reads %s as Accounts does', async (_, server, c, words) => {
    const s = withBank(server, c)
    responder = () => json(200, s)
    await line(words)
    expect(screen.queryByText(/bank data current/)).toBeNull()
  })

  // Of two banks, only some are affected: the line says how many, as the top bar does.
  const other = { id: 'conn-2', institution: { id: 'n', name: 'North Bank', country: 'FI' } }
  it.each([
    ['renewed access', renewed, /^1 of 2 banks stale, fetched/],
    ['a failed refresh', outage({ accounts: [fetched({ state: 'failed' })] }), /^bank refresh failed \(1 of 2 banks\), fetched/],
    ['ended access', connection({ freshness: 'reconnect_required', status: 'reconnect_required', needs_reconnect: true, accounts: [fetched()] }), /^reconnect needed \(1 of 2 banks\), fetched/],
    ['an application that is off', connection({ status: 'disconnected', schedule: { state: 'no_provider', next_attempt_at: null, consecutive_failures: 0 }, accounts: [fetched()] }), /^application off \(1 of 2 banks\), fetched/],
  ])('counts the banks with %s', async (_, c, words) => {
    const s = withBank('fresh', connection({ ...other, accounts: [fetched()] }), c)
    responder = () => json(200, s)
    await line(words)
  })

  it('reads the bank connections again on Refresh', async () => {
    const s = withBank('fresh', connection({ accounts: [fetched()] }))
    responder = () => json(200, s)
    await line(/^bank data current, fetched/)
    banks = json(200, { items: [outage({ accounts: [fetched({ state: 'failed' })] })], next_cursor: null })
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(screen.getByTestId('month-bank-line')).toHaveTextContent(/^bank refresh failed, fetched/))
  })

  it('does not call unreadable connections "not connected"', async () => {
    banks = json(400, { code: 'validation_failed', message: 'no', request_id: 'r' })
    responder = () => json(200, summary([item('a')]))
    await line(/^bank state not read$/)
  })

  it('keeps the server summary for a person who may not read the connections', async () => {
    const s = withBank('failed')
    calls = installApi({ ...signedIn(undefined, ['commitments:read']), ['GET ' + MONTH]: () => json(200, s) })
    await line(/^bank refresh failed, fetched/)
    expect(calls.some((c) => c.path === '/api/v1/bank-connections')).toBe(false)
  })
})

describe('Month page: status set by hand', () => {
  const evidenced = () => summary([item('a', { version: 4, payment: payment({ status: 'partially_paid', manual_evidence_count: 1, evidence_count: 1, paid_amount: { amount: '5.00', currency: 'EUR' }, outstanding_amount: { amount: '5.00', currency: 'EUR' } }) })])

  it('Mark paid… needs a reason, sends it with the version, and the Toast undoes it', async () => {
    let marked = false
    responder = (c) => {
      if (c.method === 'PUT') {
        marked = true
        return json(200, { id: 'a', version: 5 })
      }
      if (c.method === 'DELETE') {
        marked = false
        return json(200, { id: 'a', version: 6 })
      }
      return json(200, marked ? summary([item('a', { version: 5, payment: payment({ status: 'paid', manual_evidence_count: 1, evidence_count: 1, override: { status: 'paid', reason: 'cash', set_at: '2026-11-21T10:00:00Z', applied: true } }) })]) : evidenced())
    }
    open()
    await userEvent.click(await screen.findByRole('button', { name: /^Actions for Rent a/ }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Mark paid…' }))
    const dialog = await sheet('Mark Rent a paid')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark paid' }))
    expect(within(dialog).getByLabelText(/Reason/)).toHaveAttribute('aria-invalid', 'true')
    expect(calls.some((c) => c.method === 'PUT')).toBe(false)
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'cash')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark paid' }))
    expect(await toast('Marked Rent a as paid')).toBeInTheDocument()
    const put = calls.find((c) => c.method === 'PUT')!
    expect(put.path).toBe(OVERRIDE)
    expect(put.headers['If-Match']).toBe('"4"')
    expect(put.body).toEqual({ status: 'paid', reason: 'cash' })
    await waitFor(() => expect(document.querySelector('[data-provenance="override"]')).not.toBeNull())
    await clickUndo()
    await waitFor(() => expect(calls.find((c) => c.method === 'DELETE')?.headers['If-Match']).toBe('"5"'))
    await waitFor(() => expect(document.querySelector('[data-provenance="override"]')).toBeNull())
  })

  it('Undo override sends the version and says what happened; its own Undo sets the override again', async () => {
    const withOverride = summary([item('a', { version: 7, payment: payment({ status: 'paid', manual_evidence_count: 1, evidence_count: 1, override: { status: 'paid', reason: 'cash', set_at: '2026-11-21T10:00:00Z', applied: true } }) })])
    responder = (c) => (c.method === 'DELETE' ? json(200, { id: 'a', version: 8 }) : c.method === 'PUT' ? json(200, { id: 'a', version: 9 }) : json(200, withOverride))
    open()
    await userEvent.click(await screen.findByRole('button', { name: /^Actions for Rent a/ }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Undo override' }))
    expect(await toast('Override undone for Rent a')).toBeInTheDocument()
    expect(calls.find((c) => c.method === 'DELETE')!.headers['If-Match']).toBe('"7"')
    // The menu closed on the item's select; its modal layer clears the page's pointer-events only once it has unmounted.
    await clickUndo()
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ status: 'paid', reason: 'cash' }))
    expect(calls.find((c) => c.method === 'PUT')!.headers['If-Match']).toBe('"8"')
  })
})


describe('Month page review round 2 (PR 293)', () => {
  it('a read-only session (commitments:read and organisation:read only) gets no header Record a payment and no row actions that save', async () => {
    calls = installApi({ ...signedIn(session(), ['commitments:read', 'organisation:read']), ['GET ' + MONTH]: () => json(200, summary([item('a'), item('b')])) })
    open()
    expect(await screen.findByText('Rent a')).toBeInTheDocument()
    await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/me')).toBe(true))
    // Give /me time to land: the header must stay without the primary action.
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByRole('button', { name: 'Record a payment' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Record payment for / })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /^Actions for Rent a/ }))
    expect(await screen.findByRole('menuitem', { name: 'Details' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Record payment' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Plan a later date' })).toBeNull()
  })

  it('counts only fully paid rows settled by bank evidence as "paid by a bank match"', () => {
    const bank = { bank_evidence_count: 1, evidence_count: 1 }
    expect(
      bankPaidCount([
        item('a', { payment: payment({ status: 'paid', ...bank }) }),
        item('b', { payment: payment({ status: 'partially_paid', ...bank }) }),
        item('c', { payment: payment({ status: 'upcoming', ...bank, unconverted_currencies: ['GBP'] }) }),
        item('d', { payment: payment({ status: 'paid', ...bank, override: { status: 'paid', reason: 'x', set_at: '2026-11-20T10:00:00Z', applied: true } }) }),
        item('e', { payment: payment({ status: 'paid', manual_evidence_count: 1, evidence_count: 1 }) }),
      ]),
    ).toBe(1)
  })

  it('the description does not call a partly paid bank-matched row paid by a bank match', async () => {
    const s = summary([item('a', { payment: payment({ status: 'partially_paid', bank_evidence_count: 1, evidence_count: 1 }) })])
    responder = () => json(200, { ...s, freshness: { ...s.freshness, bank: { available: true, connections: 1, state: 'fresh', last_success_at: '2026-11-21T09:00:00Z', note: '' } } })
    open()
    expect(await screen.findByText('no bank matches this month')).toBeInTheDocument()
  })

  it('keeps saving on with stale or failed bank data; only offline turns it off (C-UI-STALE-SAVE-1)', async () => {
    const s = summary([item('a')])
    responder = () => json(200, { ...s, freshness: { ...s.freshness, bank: { available: true, connections: 1, state: 'failed', last_success_at: '2026-11-01T09:00:00Z', note: '' } } })
    open()
    expect(await screen.findByRole('button', { name: 'Record a payment' })).toBeEnabled()
    expect(screen.getByRole('button', { name: /^Record payment for Rent a/ })).toBeEnabled()
  })
})

describe('Month page: the question before a Sheet drops what was entered (C-S10-UI-8)', () => {
  const record = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Record a payment' }))
    return sheet()
  }
  const rows = () => json(200, summary([item('a'), item('b')]))

  it('Record a payment: asks for a typed amount or date and another occurrence, not for an untouched form', async () => {
    const user = userEvent.setup()
    responder = rows
    open()
    await closesAtOnce(user, await record())

    let dialog = await record()
    const amount = within(dialog).getByLabelText(/Amount paid/)
    await user.clear(amount)
    await user.type(amount, '4.00')
    await asksAndKeeps(user, dialog, amount)
    expect(amount).toHaveValue('4.00')
    await discards(user, dialog)

    dialog = await record()
    await user.type(within(dialog).getByLabelText('Paid on (YYYY-MM-DD)'), '{Backspace}0')
    await discards(user, dialog)

    dialog = await record()
    const choice = within(dialog).getByLabelText('Occurrence')
    await user.selectOptions(choice, 'b')
    await asksAndKeeps(user, dialog, choice)
    // Back to what the form opened with: nothing to lose.
    await user.selectOptions(choice, 'a')
    await closesAtOnce(user, dialog)
  })

  it('Record a payment: Cancel and a confirmed save close without asking', async () => {
    const user = userEvent.setup()
    responder = (c) => (c.method === 'POST' ? saved() : rows())
    open(makeQueryClient())
    let dialog = await record()
    await user.type(within(dialog).getByLabelText(/Amount paid/), '1')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await closedUnasked(dialog)

    dialog = await record()
    const amount = within(dialog).getByLabelText(/Amount paid/)
    await user.clear(amount)
    await user.type(amount, '10.00{Backspace}1')
    await user.click(within(dialog).getByRole('button', { name: 'Save payment' }))
    await closedUnasked(dialog)
  })

  it('Mark paid: asks for a typed reason, and not after the save', async () => {
    const user = userEvent.setup()
    const evidenced = summary([item('a', { version: 4, payment: payment({ status: 'partially_paid', manual_evidence_count: 1, evidence_count: 1 }) })])
    responder = (c) => (c.method === 'PUT' ? json(200, { id: 'a', version: 5 }) : json(200, evidenced))
    open()
    const openSheet = async () => {
      await user.click(await screen.findByRole('button', { name: /^Actions for Rent a/ }))
      await user.click(await screen.findByRole('menuitem', { name: 'Mark paid…' }))
      return sheet('Mark Rent a paid')
    }
    await closesAtOnce(user, await openSheet())

    let dialog = await openSheet()
    const reason = within(dialog).getByLabelText(/Reason/)
    await user.type(reason, 'cash')
    await asksAndKeeps(user, dialog, reason)
    await discards(user, dialog)

    dialog = await openSheet()
    expect(within(dialog).getByLabelText(/Reason/)).toHaveValue('')
    await user.type(within(dialog).getByLabelText(/Reason/), 'cash')
    await user.click(within(dialog).getByRole('button', { name: 'Mark paid' }))
    await closedUnasked(dialog)
  })
})

describe('Month page: what the payment Sheet counts as entered', () => {
  const record = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Record a payment' }))
    return sheet()
  }

  it('a reload that brings the next day or another amount owed is not something the person entered', async () => {
    const user = userEvent.setup()
    const client = makeQueryClient()
    responder = () => json(200, summary([item('a'), item('b')]))
    open(client)
    const dialog = await record()
    responder = () => json(200, summary([item('a', { payment: payment({ outstanding_amount: { amount: '6.00', currency: 'EUR' } }) }), item('b')], { as_of: '2026-11-22' }))
    await act(() => client.invalidateQueries({ queryKey: ['occurrences'] }))
    const choice = within(dialog).getByLabelText('Occurrence')
    await user.selectOptions(choice, 'b')
    await user.selectOptions(choice, 'a')
    expect(within(dialog).getByLabelText(/Amount paid/)).toHaveValue('6.00')
    expect(within(dialog).getByLabelText('Paid on (YYYY-MM-DD)')).toHaveValue('2026-11-21')
    await closesAtOnce(user, dialog)
  })
})

describe('Month page: closing the payment Sheet while the save waits or runs (C-S10-UI-10)', () => {
  afterEach(() => act(() => onlineManager.setOnline(true)))
  const posts = () => calls.filter((c) => c.method === 'POST')
  const settle = () => act(() => new Promise((r) => setTimeout(r, 50)))
  const typed = async (user: ReturnType<typeof userEvent.setup>, value: string) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Record a payment' }))
    const dialog = await sheet()
    const amount = within(dialog).getByLabelText(/Amount paid/)
    await user.clear(amount)
    await user.type(amount, value)
    return dialog
  }
  const rows = () => json(200, summary([item('a'), item('b')]))

  it('a payment dropped while it waited for the network is never sent', async () => {
    const user = userEvent.setup()
    responder = (c) => (c.method === 'POST' ? saved(3, '1.00') : rows())
    const client = makeQueryClient()
    open(client)
    const dialog = await typed(user, '1.00')
    act(() => onlineManager.setOnline(false))
    await user.click(within(dialog).getByRole('button', { name: 'Save payment' }))
    await within(dialog).findByText('Not confirmed yet')
    await user.click(within(dialog).getByRole('button', { name: 'Close' }))
    await user.click(await screen.findByRole('button', { name: 'Keep waiting' }))
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByRole('alertdialog', { name: 'Close without saving?' })).toHaveTextContent('it is dropped and never sent')
    await user.click(screen.getByRole('button', { name: 'Close without saving' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await act(async () => onlineManager.setOnline(true))
    await settle()
    expect(posts()).toEqual([])
    expect(client.getMutationCache().getAll()).toEqual([])
  })

  it('a payment that is out is never called lost; closed over, it is said with its Undo and leaves the next Sheet alone', async () => {
    const user = userEvent.setup()
    let answer: (r: Reply) => void = () => {}
    responder = (c) => (c.method === 'POST' ? new Promise<Reply>((r) => (answer = r)) : rows())
    open(makeQueryClient())
    const dialog = await typed(user, '1.00')
    await user.click(within(dialog).getByRole('button', { name: 'Save payment' }))
    await waitFor(() => expect(posts()).toHaveLength(1))
    await user.keyboard('{Escape}')
    const asked = await screen.findByRole('alertdialog', { name: 'Close this form?' })
    expect(asked).toHaveTextContent('was sent and may be saved')
    expect(asked).not.toHaveTextContent(/lost|without saving/i)
    await user.click(within(asked).getByRole('button', { name: 'Close anyway' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())

    const next = await typed(user, '2.00')
    await act(async () => answer(saved(3, '1.00')))
    expect(await toast('Payment recorded for Rent a')).toBeInTheDocument()
    expect(next).toBeInTheDocument()
    expect(within(next).getByLabelText(/Amount paid/)).toHaveValue('2.00')
  })

  it('after a lost answer the form says that the payment may be recorded, and so does the notice once it is closed', async () => {
    const user = userEvent.setup()
    responder = (c) => (c.method === 'POST' ? json(502, { code: 'bad_gateway', message: 'no answer' }) : rows())
    open()
    const dialog = await typed(user, '1.00')
    await user.click(within(dialog).getByRole('button', { name: 'Save payment' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Payment not confirmed')
    expect(within(dialog).getByRole('alert')).not.toHaveTextContent('Nothing was recorded')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await user.click(await screen.findByRole('button', { name: 'Close anyway' }))
    expect(await toast('The payment for Rent a due 2026-11-25 is not confirmed as saved')).toBeInTheDocument()
  })

  it('knows a status set by hand again when its answer was lost', async () => {
    const user = userEvent.setup()
    let held = { version: 4, override: null as { status: string; reason: string } | null }
    const evidenced = summary([item('a', { version: 4, payment: payment({ status: 'partially_paid', manual_evidence_count: 1, evidence_count: 1 }) })])
    calls = installApi({
      ...signedIn(),
      ['GET ' + MONTH]: json(200, evidenced),
      'GET /api/v1/occurrences/a': () => json(200, { id: 'a', version: held.version, payment: { override: held.override } }),
      ['PUT ' + OVERRIDE]: (r) => {
        if (r.headers['If-Match'] !== `"${held.version}"`) return json(409, { code: 'version_conflict', message: 'the occurrence changed' })
        held = { version: held.version + 1, override: r.body as { status: string; reason: string } }
        throw new TypeError('Failed to fetch')
      },
    })
    open()
    await user.click(await screen.findByRole('button', { name: /^Actions for Rent a/ }))
    await user.click(await screen.findByRole('menuitem', { name: 'Mark paid…' }))
    const dialog = within(await sheet('Mark Rent a paid'))
    const press = () => user.click(dialog.getByRole('button', { name: 'Mark paid' }))
    await user.type(dialog.getByLabelText(/Reason/), 'cash')
    await press()
    await dialog.findByText('Not confirmed')
    await user.type(dialog.getByLabelText(/Reason/), ', receipt')
    await press()
    expect(await dialog.findByText('Your earlier save was stored. What you changed after it is not saved yet: save again.')).toBeInTheDocument()
    expect(dialog.queryByText(/Nothing changed/)).toBeNull()
    await press()
    await dialog.findByText('Not confirmed')
    await press()
    expect(await toast('Marked Rent a as paid')).toBeInTheDocument()
    expect(calls.filter((c) => c.method === 'PUT').map((c) => c.headers['If-Match'])).toEqual(['"4"', '"4"', '"5"', '"5"'])
  })

  it('a status set by hand that is refused after closing is said', async () => {
    const user = userEvent.setup()
    let answer: (r: Reply) => void = () => {}
    const evidenced = summary([item('a', { version: 4, payment: payment({ status: 'partially_paid', manual_evidence_count: 1, evidence_count: 1 }) })])
    responder = (c) => (c.method === 'PUT' ? new Promise<Reply>((r) => (answer = r)) : json(200, evidenced))
    open()
    await user.click(await screen.findByRole('button', { name: /^Actions for Rent a/ }))
    await user.click(await screen.findByRole('menuitem', { name: 'Mark paid…' }))
    const dialog = await sheet('Mark Rent a paid')
    await user.type(within(dialog).getByLabelText(/Reason/), 'cash')
    await user.click(within(dialog).getByRole('button', { name: 'Mark paid' }))
    await user.click(await within(dialog).findByRole('button', { name: 'Cancel' }))
    await user.click(await screen.findByRole('button', { name: 'Close anyway' }))
    await act(async () => answer(json(409, { code: 'payment_evidence_required', message: 'no payment counts' })))
    expect(await toast('The status was not saved')).toBeInTheDocument()
    expect(await toast('no payment counts')).toBeInTheDocument()
  })
})

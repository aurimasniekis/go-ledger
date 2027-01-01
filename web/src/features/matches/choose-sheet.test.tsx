import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { scrollToEnd } from '@/test/scroll'
import userEvent from '@testing-library/user-event'
import { onlineManager } from '@tanstack/react-query'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { makeQueryClient } from '@/lib/query'
import { ALL_GRANTS, fail, installApi, ok, renderApp, session, signedIn, type Handler, type Req } from '@/test/fake-api'
import { tx } from '@/features/bank-data/fixtures'
import type { BankTransaction } from '@/features/bank-data/types'
import { match, occurrence } from './fixtures'
import type { PaymentMatch } from './types'

// Choosing the payment by hand (C-HAND-1, C-HAND-2), from the Matches page opened for one occurrence and from its Closed
// list. The whole path against the real server is e2e/choose-payment.spec.ts.

beforeAll(() => {
  const p = Element.prototype as unknown as Record<string, unknown>
  p.hasPointerCapture ??= () => false
  p.setPointerCapture ??= () => {}
  p.releasePointerCapture ??= () => {}
  p.scrollIntoView ??= () => {}
})

const eur = (amount: string) => ({ amount, currency: 'EUR' })
const me = { kind: 'user', user_id: session().user_id, via: 'session' as const }
let calls: Req[]
let bank: BankTransaction[]
let store: PaymentMatch[]
let extra: Record<string, Handler>
let occ: Record<string, unknown>

const PATH = 'POST /api/v1/payment-matches'
/** What the server does with a good request. */
const keep = (r: Req) => {
  const b = r.body as { transaction_id: string; occurrence_id: string; amount: { amount: string; currency: string } }
  const m = match('new' + store.length, { ...b, origin: 'user', state: 'confirmed', counts_as_evidence: true, created_by: me, decided_by: me, decided_at: '2026-11-30T10:00:00Z' })
  store.push(m)
  return ok(m, 201)
}
const start = (path = '/matches?occurrence=occ-a', grants = ALL_GRANTS) => {
  const among = (r: Req, key: 'state' | 'occurrence_id' | 'transaction_id', v: string | null) => r.query.getAll(key).length === 0 || r.query.getAll(key).includes(v ?? '')
  calls = installApi({
    ...signedIn(session(), grants),
    'GET /api/v1/payment-matches': (r) => ok({ items: store.filter((m) => among(r, 'state', m.state) && among(r, 'occurrence_id', m.occurrence_id) && among(r, 'transaction_id', m.transaction_id) && (r.query.get('needs_review') !== 'true' || m.needs_review)), next_cursor: null }),
    'GET /api/v1/payment-matches/counts': ok({ to_review: 0, confirmed: 0, closed: 1 }),
    'GET /api/v1/occurrences/occ-a': () => ok(occ),
    'GET /api/v1/occurrences/occ-b': ok({ ...occurrence('b'), due_date: '2026-11-03' }),
    'GET /api/v1/commitments/c-a': ok({ id: 'c-a', name: 'Video service' }),
    'GET /api/v1/commitments/c-b': ok({ id: 'c-b', name: 'Gym' }),
    'GET /api/v1/transactions': (r) => {
      const [from, to, q] = [r.query.get('date[gte]'), r.query.get('date[lte]'), r.query.get('q')]
      const items = bank.filter((t) => (!from || t.date >= from) && (!to || t.date <= to) && (!q || t.counterparty!.toLowerCase().includes(q)))
      return ok({ items: r.query.get('order') === 'oldest' ? items.sort((a, b) => a.date.localeCompare(b.date)) : items.sort((a, b) => b.date.localeCompare(a.date)), next_cursor: null })
    },
    [PATH]: keep,
    ...extra,
  })
  return renderApp(path, makeQueryClient())
}
const posts = () => calls.filter((c) => c.method === 'POST')
const user = userEvent.setup()
const open = async () => {
  await user.click(await screen.findByRole('button', { name: 'Choose the payment…' }))
  return screen.findByRole('dialog')
}
const pick = async (dialog: HTMLElement, name: RegExp) => user.click(await within(dialog).findByRole('button', { name }))
const saveButton = (dialog: HTMLElement) => within(dialog).findByRole('button', { name: 'Match this payment' })

beforeEach(() => {
  occ = { ...occurrence('a'), amount: eur('10.00'), payment: { status: 'upcoming', timing: null, paid_amount: eur('0.00'), outstanding_amount: eur('10.00') } }
  bank = [
    tx('t-coffee', { amount: eur('-2.40'), date: '2026-11-25', counterparty: 'Corner Cafe', description: 'CARD' }),
    tx('tx-a', { amount: eur('-10.00'), date: '2026-11-29', counterparty: 'Cinelo', description: 'VIDEO' }),
    tx('t-more', { amount: eur('-12.50'), date: '2026-11-20', counterparty: 'Northlease', description: 'CARD' }),
    tx('t-less', { amount: eur('-4.00'), date: '2026-11-19', counterparty: 'Parkway', description: 'CARD' }),
    tx('t-gym', { amount: eur('-10.00'), date: '2026-11-24', counterparty: 'Fitness', description: 'CARD', matches: [{ id: 'm9', occurrence_id: 'occ-b', state: 'confirmed', commitment_name: 'Gym', due_date: '2026-11-03', amount: eur('10.00') }] as never }),
    tx('t-wait', { amount: eur('-3.00'), date: '2026-11-26', counterparty: 'Kiosk', description: 'CARD', booking_status: 'pending', countable: false }),
  ]
  store = [match('a', { state: 'rejected', decided_by: me, decided_at: '2026-11-27T10:00:00Z' })]
  extra = {}
})
afterEach(() => {
  onlineManager.setOnline(true)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  setCsrfToken(null)
})

describe('the list of payments', () => {
  it('leads with the same amount, says what was decided before, and why one cannot be chosen', async () => {
    start()
    const dialog = await open()
    const list = await within(dialog).findByRole('list', { name: 'Bank payments' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows[1]).toHaveTextContent(/Cinelo.*You rejected this on 2026-11-27\..*Same amount/)
    // The gym's has the same amount and is nearer, and pays something else.
    expect(rows[0]).toHaveTextContent('Already assigned: it pays Gym, due 2026-11-03.')
    expect(within(rows[0]!).queryByRole('button')).not.toBeInTheDocument()
    const waits = rows.find((r) => r.textContent!.includes('Kiosk'))!
    // One the bank has not booked can be chosen, and says so.
    expect(within(waits).getByTestId('pending-at-bank')).toBeInTheDocument()
    expect(within(waits).getByRole('button')).toBeEnabled()
    expect(calls.filter((c) => c.path === '/api/v1/transactions').every((c) => c.query.get('direction') === 'out' && c.query.get('currency') === 'EUR')).toBe(true)
  })

  it('a payment pending at the bank says before the save what that means', async () => {
    start()
    const dialog = await open()
    await pick(dialog, /Kiosk/)
    expect(await within(dialog).findByTestId('pending-note')).toHaveTextContent('If the bank books another amount or drops it, Ledger asks you again')
  })

  it('leads with the same amount past a crowd of nearer small purchases, and shows the rest on request', async () => {
    bank = [...Array.from({ length: 60 }, (_, i) => tx('s' + i, { amount: eur('-1.' + (10 + i)), date: '2026-11-25', counterparty: 'Shop ' + i, description: 'CARD' })), tx('exact', { amount: eur('-10.00'), date: '2026-11-12', counterparty: 'Cinelo', description: 'VIDEO' })]
    store = []
    start()
    const dialog = await open()
    const list = await within(dialog).findByRole('list', { name: 'Bank payments' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(40)
    expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('Cinelo')
    act(() => scrollToEnd())
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(61))
    expect(within(dialog).queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument()
  })

  it('moves no row when one side of the due date answers before the other', async () => {
    const many = (from: string, day: string) => Array.from({ length: 120 }, (_, i) => tx(from + i, { amount: eur('-1.' + (100 + i)), date: day, counterparty: from + i, description: 'CARD' }))
    bank = [...many('early', '2026-11-20'), ...many('late', '2027-01-20')]
    store = []
    let release = () => {}
    const held = new Promise<void>((r) => (release = r))
    extra = {
      'GET /api/v1/transactions': async (r) => {
        const late = !!r.query.get('date[gte]')
        const from = Number(r.query.get('cursor') ?? 0)
        if (late && from) await held
        const side = bank.filter((t) => t.id.startsWith(late ? 'late' : 'early'))
        return ok({ items: side.slice(from, from + 100), next_cursor: from + 100 < side.length ? String(from + 100) : null })
      },
    }
    start()
    const dialog = await open()
    const list = await within(dialog).findByRole('list', { name: 'Bank payments' })
    const ids = () => within(list).getAllByRole('listitem').map((li) => li.textContent)
    act(() => scrollToEnd())
    await waitFor(() => expect(ids()).toHaveLength(200), { timeout: 10_000 })
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/v1/transactions' && c.query.get('cursor'))).toHaveLength(2), { timeout: 10_000 })
    const shown = ids()
    await act(() => new Promise<void>((r) => setTimeout(r, 100)))
    expect(ids()).toEqual(shown)
    release()
    await waitFor(() => expect(ids()).toHaveLength(240), { timeout: 10_000 })
    expect(ids().slice(0, 200)).toEqual(shown)
  }, 30_000)

  it('searches, walks with the arrows, and Back keeps the search and the place', async () => {
    start()
    const dialog = await open()
    const search = await within(dialog).findByRole('searchbox', { name: 'Find a payment' })
    await user.type(search, 'cin')
    await waitFor(() => expect(within(dialog).getAllByRole('listitem')).toHaveLength(1))
    await user.keyboard('{ArrowDown}')
    const row = within(dialog).getByRole('button', { name: /Cinelo/ })
    expect(row).toHaveFocus()
    await user.keyboard('{Enter}')
    await user.click(await within(dialog).findByRole('button', { name: 'Back' }))
    expect(within(dialog).getByRole('searchbox')).toHaveValue('cin')
    await waitFor(() => expect(within(dialog).getByRole('button', { name: /Cinelo/ })).toHaveFocus())
  })

  it('is not offered when the occurrence is paid, nor without the grants it needs', async () => {
    occ = { ...occ, payment: { status: 'paid' } }
    const { unmount } = start()
    await screen.findByTestId('matches-occurrence-note')
    await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/occurrences/occ-a')).toBe(true))
    expect(screen.queryByRole('button', { name: 'Choose the payment…' })).not.toBeInTheDocument()
    unmount()
    occ = { ...occ, payment: { status: 'upcoming' } }
    start('/matches?occurrence=occ-a', ALL_GRANTS.filter((g) => g !== 'commitments:write'))
    await screen.findByTestId('matches-occurrence-note')
    expect(screen.queryByRole('button', { name: 'Choose the payment…' })).not.toBeInTheDocument()
  })
})

describe('what it means, and the save', () => {
  it('makes one confirmed match, and the rejection stays', async () => {
    start()
    const dialog = await open()
    await pick(dialog, /Cinelo/)
    expect(await within(dialog).findByTestId('meaning')).toHaveTextContent('The amounts are equal. It then reads as paid.')
    expect(within(dialog).getByTestId('before')).toHaveTextContent('You rejected this on 2026-11-27. That stays in the history')
    await user.click(await saveButton(dialog))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(posts().map((p) => p.body)).toEqual([{ transaction_id: 'tx-a', occurrence_id: 'occ-a', amount: eur('10.00') }])
    expect((await screen.findByText('Payment matched')).closest('[data-toast]')).toHaveTextContent('Cinelo')
    expect(store.map((m) => m.state)).toEqual(['rejected', 'confirmed'])
  })

  it('says how much less it is, and needs no yes for that', async () => {
    start()
    const dialog = await open()
    await pick(dialog, /Parkway/)
    expect(await within(dialog).findByTestId('meaning')).toHaveTextContent(/6\.00.*less than what is due\. It then reads as partly paid/)
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument()
  })

  it('a larger payment needs its own yes, and only then is the overpayment allowed', async () => {
    start()
    const dialog = await open()
    await pick(dialog, /Northlease/)
    expect(await within(dialog).findByTestId('meaning')).toHaveTextContent(/2\.50.*more than what is still due/)
    await user.click(await saveButton(dialog))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Tick this first')
    expect(within(dialog).getByRole('checkbox')).toHaveFocus()
    expect(posts()).toEqual([])
    await user.click(within(dialog).getByRole('checkbox'))
    await user.click(await saveButton(dialog))
    await waitFor(() => expect(posts()[0]?.body).toEqual({ transaction_id: 't-more', occurrence_id: 'occ-a', amount: eur('12.50'), allow_overpayment: true }))
  })
})

describe('a payment already recorded by hand', () => {
  const recorded = { id: 'p1', occurrence_id: 'occ-a', amount: eur('4.00'), paid_on: '2026-11-19', version: 1, replaced_by_match_id: null }
  let records: (typeof recorded)[]
  beforeEach(() => {
    records = [recorded]
    // 4.00 of 10.00 is recorded by hand: 6.00 is still due.
    occ = { ...occ, payment: { status: 'partially_paid', timing: null, paid_amount: eur('4.00'), outstanding_amount: eur('6.00'), manual_evidence_count: 1 } }
    extra['GET /api/v1/occurrences/occ-a/manual-payments'] = () => ok({ items: records })
    extra['DELETE /api/v1/occurrences/occ-a/manual-payments/p1'] = () => {
      records = []
      occ = { ...occ, payment: { status: 'upcoming', timing: null, paid_amount: eur('0.00'), outstanding_amount: eur('10.00'), manual_evidence_count: 0 } }
      return ok(undefined, 204)
    }
  })

  it.each([
    ['equal', '-6.00'],
    ['smaller', '-4.00'],
  ])('%s: it is named, nothing is green, and counting both needs its own tick', async (_, amount) => {
    bank = [tx('t-less', { amount: eur(amount), date: '2026-11-19', counterparty: 'Parkway', description: 'CARD' })]
    start()
    const dialog = await open()
    await pick(dialog, /Parkway/)
    const meaning = await within(dialog).findByTestId('meaning')
    await waitFor(() => expect(meaning).toHaveTextContent(/Already recorded by hand: 4\.00.*on 2026-11-19\. If that is this same payment, it would count twice\./))
    expect(meaning.className).not.toContain('bg-status-paid-bg')
    await user.click(await saveButton(dialog))
    expect(within(dialog).getByRole('checkbox', { name: /Count both/ })).toHaveFocus()
    expect(posts()).toEqual([])
    await user.click(within(dialog).getByRole('checkbox', { name: /Count both/ }))
    await user.click(await saveButton(dialog))
    await waitFor(() => expect(posts()).toHaveLength(1))
  })

  it('the record can be taken back by its own question, and then the payment counts once', async () => {
    start()
    const dialog = await open()
    await pick(dialog, /Cinelo/)
    await user.click(await within(dialog).findByRole('button', { name: /Take back the record of 4\.00/ }))
    expect(calls.filter((c) => c.method === 'DELETE')).toEqual([])
    await user.click(within(dialog).getByRole('button', { name: 'Take it back now' }))
    await waitFor(() => expect(within(dialog).queryByTestId('take-back')).not.toBeInTheDocument())
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument()
    expect(within(dialog).getByTestId('meaning')).toHaveTextContent('The amounts are equal. It then reads as paid.')
    expect(posts()).toEqual([])
    await user.click(await saveButton(dialog))
    await waitFor(() => expect(posts()).toHaveLength(1))
  })
})

describe('the yes, and the press', () => {
  it('what is due changed since the yes: nothing is sent, and it is asked again with the new amounts', async () => {
    start()
    const dialog = await open()
    await pick(dialog, /Northlease/)
    await user.click(await within(dialog).findByRole('checkbox'))
    // Recorded in another tab: nothing is due any more.
    occ = { ...occ, payment: { status: 'paid', timing: null, paid_amount: eur('10.00'), outstanding_amount: eur('0.00') } }
    await user.click(await saveButton(dialog))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Not sent: what is due changed')
    expect(posts()).toEqual([])
    await waitFor(() => expect(within(dialog).getByTestId('meaning')).toHaveTextContent(/12\.50.*more than what is still due/))
    expect(within(dialog).getByRole('checkbox')).not.toBeChecked()
    await user.click(within(dialog).getByRole('checkbox'))
    await user.click(await saveButton(dialog))
    await waitFor(() => expect(posts()).toHaveLength(1))
  })

  it('a double press sends one request and never says nothing was saved', async () => {
    start()
    const dialog = await open()
    await pick(dialog, /Cinelo/)
    await within(dialog).findByTestId('meaning')
    const form = within(dialog).getByRole('form')
    act(() => {
      fireEvent.submit(form)
      fireEvent.submit(form)
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(posts()).toHaveLength(1)
    expect(screen.queryByText(/Nothing was saved/)).not.toBeInTheDocument()
  })

  it('unpaid set by hand: it does not claim that it then reads as paid', async () => {
    occ = { ...occ, payment: { status: 'unpaid', timing: null, paid_amount: eur('0.00'), outstanding_amount: eur('10.00'), override: { status: 'unpaid', applied: true } } }
    start()
    const dialog = await open()
    await pick(dialog, /Cinelo/)
    const meaning = await within(dialog).findByTestId('meaning')
    expect(meaning).toHaveTextContent('the status stays unpaid, as it was set by hand')
    expect(meaning).not.toHaveTextContent('reads as paid')
  })
})

describe('refused: in words, with everything still chosen', () => {
  it.each([
    ['already assigned', fail(409, 'transaction_over_allocated', 'x'), 'assigned to something else meanwhile'],
    ['not reported', fail(409, 'transaction_not_countable', 'x'), 'the bank no longer reports this payment, or cancelled it'],
    ['money in', fail(409, 'transaction_not_debit', 'x'), 'money that came in'],
    ['cancelled', fail(409, 'occurrence_cancelled', 'x'), 'this due date was cancelled'],
    ['another currency', fail(400, 'validation_failed', 'x', { field: 'amount.currency' }), 'another currency'],
    ['an open match', fail(409, 'duplicate_match', 'x'), 'an open match or suggestion for this pair'],
    ['no right', fail(403, 'forbidden', 'x'), 'may not change payment matches'],
    ['a payment that is gone', fail(400, 'validation_failed', 'x', { field: 'transaction_id' }), 'no longer in Ledger'],
  ])('%s', async (_, reply, words) => {
    extra[PATH] = reply
    start()
    const dialog = await open()
    await pick(dialog, /Cinelo/)
    await user.click(await saveButton(dialog))
    const alert = await within(dialog).findByRole('alert')
    expect(alert).toHaveTextContent(words)
    expect(alert).toHaveTextContent('Nothing was saved; what you chose is still here.')
    expect(dialog).toHaveTextContent('Cinelo')
    expect(await saveButton(dialog)).toBeEnabled()
  })

  it('overpaid meanwhile: it asks for the yes, and saves with it', async () => {
    extra[PATH] = (r) => ((r.body as { allow_overpayment?: boolean }).allow_overpayment ? keep(r) : fail(409, 'occurrence_overpaid', 'x'))
    start()
    const dialog = await open()
    await pick(dialog, /Cinelo/)
    await user.click(await saveButton(dialog))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('pays more than is still due')
    await user.click(await within(dialog).findByRole('checkbox'))
    await user.click(await saveButton(dialog))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(posts()).toHaveLength(2)
  })

  it('offline: nothing is sent, and it can be saved when the connection is back', async () => {
    start()
    const dialog = await open()
    await pick(dialog, /Cinelo/)
    await within(dialog).findByTestId('meaning')
    const online = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => void window.dispatchEvent(new Event('offline')))
    expect(await saveButton(dialog)).toBeDisabled()
    expect(dialog).toHaveTextContent('You are offline. What you chose stays here')
    online.mockReturnValue(true)
    act(() => void window.dispatchEvent(new Event('online')))
    await waitFor(async () => expect(await saveButton(dialog)).toBeEnabled())
    expect(posts()).toEqual([])
  })
})

describe('a lost answer never leads to a second match', () => {
  const lost = () => {
    throw new TypeError('Failed to fetch')
  }

  it('stored, and only the answer lost: it is looked up, and counts as saved', async () => {
    extra[PATH] = (r) => {
      keep(r)
      return lost()
    }
    start()
    const dialog = await open()
    await pick(dialog, /Cinelo/)
    await user.click(await saveButton(dialog))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(posts()).toHaveLength(1)
    expect(store.filter((m) => m.state === 'confirmed')).toHaveLength(1)
  })

  it('unknown: it says so, and the next press looks before it sends', async () => {
    let late: (() => void) | undefined
    extra[PATH] = (r) => {
      late = () => void keep(r)
      return lost()
    }
    start()
    const dialog = await open()
    await pick(dialog, /Cinelo/)
    await user.click(await saveButton(dialog))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/^Not confirmed.*It may be saved/)
    // It arrives after all. The next press finds it and sends nothing.
    late!()
    await user.click(await saveButton(dialog))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(posts()).toHaveLength(1)
  })

  it('another payment chosen after it: the stored one is named, and nothing more is sent', async () => {
    let late: (() => void) | undefined
    extra[PATH] = (r) => {
      late = () => void keep(r)
      return lost()
    }
    start()
    const dialog = await open()
    await pick(dialog, /Cinelo/)
    await user.click(await saveButton(dialog))
    await within(dialog).findByRole('alert')
    await user.click(within(dialog).getByRole('button', { name: 'Back' }))
    await pick(dialog, /Parkway/)
    await within(dialog).findByTestId('meaning')
    late!()
    await user.click(await saveButton(dialog))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('your earlier try was saved after all, so Cinelo of 2026-11-29 pays Video service now')
    expect(posts()).toHaveLength(1)
  })
})

describe('the Closed list', () => {
  const closed = () => screen.findByRole('table', { name: 'Closed matches' })

  it.each([
    ['rejected', {}, 'You rejected this on'],
    ['unmatched', { history: [{ action: 'unmatched', state: 'rejected' as const, amount: eur('10.00'), by: me, reason: null, at: '2026-11-27T10:00:00Z' }] }, 'You unmatched this on'],
  ])('%s: it is matched again from its row, and the focus goes back there', async (_, over, before) => {
    store = [match('a', { state: 'rejected', decided_by: me, decided_at: '2026-11-27T10:00:00Z', ...over })]
    start('/matches?view=closed')
    const button = await within(await closed()).findByRole('button', { name: 'Match it after all…' })
    await user.click(button)
    let dialog = await screen.findByRole('dialog', { name: 'Match it after all' })
    expect(await within(dialog).findByTestId('before')).toHaveTextContent(before)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(button).toHaveFocus())
    await user.click(button)
    dialog = await screen.findByRole('dialog')
    await user.click(await saveButton(dialog))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // The row stays, says what became of the pair, and offers nothing that would be refused.
    expect(await within(await closed()).findByText('Matched again')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Match it after all…' })).not.toBeInTheDocument()
  })

  it.each([
    ['paid by something else', { payment: { status: 'paid' } }, 'Already paid'],
    ['cancelled', { cancelled_at: '2026-11-28T00:00:00Z' }, 'Cancelled'],
  ])('%s: the row says so instead', async (_, over, words) => {
    occ = { ...occ, ...over }
    start('/matches?view=closed')
    expect(await within(await closed()).findByText(words)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Match it after all…' })).not.toBeInTheDocument()
  })

  it('a payment the bank no longer reports: the row says why and offers no new match', async () => {
    store = [match('a', { state: 'rejected', decided_by: me, decided_at: '2026-11-27T10:00:00Z', transaction: { ...match('a').transaction!, countable: false, no_longer_reported_at: '2026-11-28T00:00:00Z' } })]
    start('/matches?view=closed')
    expect(await within(await closed()).findByText('The bank no longer reports it.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Match it after all…' })).not.toBeInTheDocument()
  })

  it('offers only Undo while that is open', async () => {
    store = [match('a', { state: 'rejected', decided_by: me, decided_at: '2026-11-27T10:00:00Z', undo: 'unreject' })]
    start('/matches?view=closed')
    expect(await within(await closed()).findByRole('button', { name: 'Undo this rejection' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Match it after all…' })).not.toBeInTheDocument()
  })
})

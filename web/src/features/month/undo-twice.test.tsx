import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { clickWhenClickable } from '@/test/click-when-clickable'
import { fail, installApi, ok, renderApp, signedIn, admin, type Handler, type Reply, type Req } from '@/test/fake-api'
import { homeAttention, homeCashFlow, homeOutlook, homeSummary, electricity, TODAY } from '@/features/home/fixtures'
import { item, payment, summary } from './fixtures'

// Undo pressed twice, the first time without an answer that says what became of it: after it took effect and after it
// did not. The second press says nothing about how things stand that the server has not just answered.

beforeAll(() => {
  const p = Element.prototype as unknown as Record<string, unknown>
  p.hasPointerCapture ??= () => false
  p.setPointerCapture ??= () => {}
  p.releasePointerCapture ??= () => {}
  p.scrollIntoView ??= () => {}
})
afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

let calls: Req[]
const LOST: [string, () => Reply][] = [
  ['a lost connection', () => { throw new TypeError('Failed to fetch') }],
  ['a 502', () => ({ status: 502, json: {} })],
  ["a proxy's 404", () => ({ status: 404, json: {} })],
]
const CASES = LOST.flatMap(([how, reply]) => [true, false].map((took) => [how, took ? 'took effect' : 'did not take effect', reply, took] as const))

/** Nothing on the screen says that the change is still there, or that nothing changed. */
const noClaim = () => expect(document.body.textContent).not.toMatch(/still stands|Nothing (else )?changed|Nothing was (undone|changed)|as it was\./)
const readsAfter = (path: string) => {
  const first = calls.findIndex((c) => c.method === 'DELETE')
  return calls.slice(first + 1).filter((c) => c.method === 'GET' && c.path === path).length
}
const unconfirmed = () => screen.findByText('Undo not confirmed.')
const gone = () => waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument())

/** One payment record on the server, deleted by the first try or not; a try that finds none gets Ledger's "not found". */
function deleting(lost: () => Reply, took: boolean) {
  let there = true
  let n = 0
  return (): Reply => {
    if (++n === 1) {
      if (took) there = false
      return lost()
    }
    if (!there) return fail(404, 'not_found', 'no such record')
    there = false
    return { status: 204 }
  }
}

describe('Undo of a recorded payment, pressed twice', () => {
  it.each(CASES)('on Home, after %s when the first try %s', async (_, __, lost, took) => {
    calls = installApi({
      ...signedIn(),
      'GET /api/v1/me': ok({ ...admin(), reporting: { timezone: 'UTC', currency: 'EUR', today: TODAY } }),
      'GET /api/v1/attention': ok(homeAttention()),
      'GET /api/v1/outlook': ok(homeOutlook()),
      'GET /api/v1/occurrences/summary': ok(homeSummary()),
      'GET /api/v1/occurrences': ok({ items: [electricity], next_cursor: null }),
      'GET /api/v1/transactions': ok({ items: [], next_cursor: null }),
      'GET /api/v1/payment-matches': ok({ items: [], next_cursor: null }),
      'GET /api/v1/cash-flow': ok(homeCashFlow()),
      'GET /api/v1/bank-connections': ok({ items: [], next_cursor: null }),
      'GET /api/v1/occurrences/o-elec/manual-payments': ok({ items: [], next_cursor: null }),
      'POST /api/v1/occurrences/o-elec/manual-payments': ok({ id: 'mp1', occurrence_id: 'o-elec', amount: { amount: '64.30', currency: 'EUR' }, paid_on: TODAY, version: 1 }, 201),
      'DELETE /api/v1/occurrences/o-elec/manual-payments/mp1': deleting(lost, took),
    })
    renderApp('/')
    const card = await screen.findByRole('region', { name: 'November commitments' })
    await userEvent.click(await within(card).findByRole('button', { name: /Actions for Electricity/ }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Record payment' }))
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Record a payment' })).getByRole('button', { name: 'Save payment' }))
    await clickWhenClickable('Undo')
    expect(await unconfirmed()).toBeInTheDocument()
    await waitFor(() => expect(readsAfter('/api/v1/occurrences/summary')).toBeGreaterThan(0))
    await clickWhenClickable('Undo')
    await gone()
    if (took) expect((await screen.findAllByText(/perhaps by your earlier try/))[0]).toBeInTheDocument()
    noClaim()
  })

  it.each(CASES)('in the Monthly view, after %s when the first try %s', async (_, __, lost, took) => {
    calls = installApi({
      ...signedIn(),
      'GET /api/v1/bank-connections': ok({ items: [], next_cursor: null }),
      'GET /api/v1/occurrences/summary': ok(summary([item('a')])),
      'POST /api/v1/occurrences/a/manual-payments': ok({ id: 'p1', occurrence_id: 'a', amount: { amount: '10.00', currency: 'EUR' }, paid_on: '2026-11-21', version: 3 }, 201),
      'DELETE /api/v1/occurrences/a/manual-payments/p1': deleting(lost, took),
    })
    renderApp('/month?month=2026-11')
    await userEvent.click(await screen.findByRole('button', { name: 'Record a payment' }))
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Record a payment' })).getByRole('button', { name: 'Save payment' }))
    await clickWhenClickable('Undo')
    expect(await unconfirmed()).toBeInTheDocument()
    await waitFor(() => expect(readsAfter('/api/v1/occurrences/summary')).toBeGreaterThan(0))
    await clickWhenClickable('Undo')
    await gone()
    if (took) expect((await screen.findAllByText(/perhaps by your earlier try/))[0]).toBeInTheDocument()
    noClaim()
  })
})

const paid = { status: 'paid' as const, reason: 'cash', set_at: '2026-11-21T10:00:00Z', applied: true }
type Held = { version: number; override: typeof paid | null }
const evidence = { manual_evidence_count: 1, evidence_count: 1 }
const monthOfHeld = (h: Held) => () => ok(summary([item('a', { version: h.version, payment: payment(h.override ? { status: 'paid', ...evidence, override: h.override } : { status: 'partially_paid', ...evidence }) })]))

/** The server's status override: the version is checked first, and a change moves it on. */
function overrides(h: Held, lost: () => Reply, took: boolean, undoing: 'DELETE' | 'PUT') {
  let tries = 0
  const write = (r: Req, apply: () => void): Reply => {
    if (r.headers['If-Match'] !== `"${h.version}"`) return fail(409, 'version_conflict', 'the occurrence changed')
    const first = r.method === undoing && ++tries === 1
    if (!first || took) {
      apply()
      h.version++
    }
    return first ? lost() : ok({ id: 'a', version: h.version })
  }
  const routes: Record<string, Handler> = {
    ...signedIn(),
    'GET /api/v1/bank-connections': ok({ items: [], next_cursor: null }),
    'GET /api/v1/occurrences/summary': monthOfHeld(h),
    'GET /api/v1/occurrences/a': () => ok({ id: 'a', version: h.version, payment: { override: h.override } }),
    'PUT /api/v1/occurrences/a/status-override': (r) => write(r, () => (h.override = paid)),
    'DELETE /api/v1/occurrences/a/status-override': (r) => write(r, () => (h.override = null)),
  }
  return routes
}
const marked = () => document.querySelector('[data-provenance="override"]')

describe('Undo of a status set by hand, pressed twice', () => {
  it.each(CASES)('after "Mark paid", after %s when the first try %s', async (_, __, lost, took) => {
    const held: Held = { version: 4, override: null }
    calls = installApi(overrides(held, lost, took, 'DELETE'))
    renderApp('/month?month=2026-11')
    await userEvent.click(await screen.findByRole('button', { name: /^Actions for Rent a/ }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Mark paid…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Mark Rent a paid' })
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'cash')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark paid' }))
    await clickWhenClickable('Undo')
    expect(await unconfirmed()).toBeInTheDocument()
    await waitFor(() => expect(!!marked()).toBe(!took))
    await clickWhenClickable('Undo')
    await gone()
    await waitFor(() => expect(marked()).toBeNull())
    if (took) expect((await screen.findAllByText(/perhaps by an earlier try/))[0]).toBeInTheDocument()
    noClaim()
  })

  it.each(CASES)('after "Undo override", after %s when the first try %s', async (_, __, lost, took) => {
    const held: Held = { version: 4, override: paid }
    calls = installApi(overrides(held, lost, took, 'PUT'))
    renderApp('/month?month=2026-11')
    await userEvent.click(await screen.findByRole('button', { name: /^Actions for Rent a/ }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Undo override' }))
    await clickWhenClickable('Undo')
    expect(await unconfirmed()).toBeInTheDocument()
    await waitFor(() => expect(!!marked()).toBe(took))
    await clickWhenClickable('Undo')
    await gone()
    await waitFor(() => expect(marked()).not.toBeNull())
    noClaim()
  })

  it('leaves a "paid" status set again since alone, and says that one is there', async () => {
    const held: Held = { version: 4, override: null }
    calls = installApi(overrides(held, () => ({ status: 502, json: {} }), true, 'DELETE'))
    renderApp('/month?month=2026-11')
    await userEvent.click(await screen.findByRole('button', { name: /^Actions for Rent a/ }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Mark paid…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Mark Rent a paid' })
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'cash')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark paid' }))
    await clickWhenClickable('Undo')
    expect(await unconfirmed()).toBeInTheDocument()
    // Somebody marks it paid again.
    held.override = { ...paid, reason: 'again' }
    held.version++
    await clickWhenClickable('Undo')
    expect(await screen.findByText('Undo no longer offered.')).toBeInTheDocument()
    expect(held.override).not.toBeNull()
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.headers['If-Match'])).toEqual(['"5"', '"5"'])
  })
})

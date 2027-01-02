import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { fail, installApi, ok, renderApp, signedIn, type Handler } from '@/test/fake-api'
import { item, payment, summary } from '@/features/month/fixtures'
import { commitment } from './fixtures'

// "The price changed…" and the ticks of the edit preview (ADR-0129). Invented data: a commitment of 9.00 whose date
// still expects 10.00, paid with 9.00. The server decides what an amount does to a date; the page words it.

afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

const C = '/api/v1/commitments/c-rent'
const eur = (amount: string) => ({ amount, currency: 'EUR' })
const O = '/api/v1/occurrences/o1'
const part = (paid: string, left: string) => payment({ status: 'partially_paid', derived_status: 'partially_paid', timing: 'overdue', paid_amount: eur(paid), outstanding_amount: eur(left), evidence_count: 1, bank_evidence_count: 1 })
const paidWith = (paid: string) => payment({ status: 'paid', derived_status: 'paid', timing: null, paid_amount: eur(paid), outstanding_amount: eur('0.00'), evidence_count: 1, bank_evidence_count: 1 })
const row = (over = {}) => item('o1', { id: 'o1', commitment_id: 'c-rent', commitment_name: 'Gym', due_date: '2026-11-02', amount: eur('10.00'), payment: part('9.00', '1.00'), commitment_amount: eur('9.00'), ...over })
const date = (over = {}) => ({ ...row(), commitment_amount: undefined, ...over })
const gym = (over = {}) => commitment({ name: 'Gym', amount: eur('9.00'), ...over })
/** What an amount would do: paid when it is what was paid, or less. */
const after: Handler = (req) => {
  // The server refuses a preview that does not name the version it is about.
  if (!req.headers['If-Match']) return fail(428, 'precondition_required', 'send the version')
  const amount = (req.body as { amount: { amount: string } }).amount.amount
  return ok(date({ amount: eur(amount), payment: amount === '9.00' ? paidWith('9.00') : part('9.00', '3.00') }))
}
const page = (...items: unknown[]) => ok({ items, next_cursor: null, last_paid: null })

function month(more: Record<string, Handler> = {}, rows = [row()], who = signedIn()) {
  const calls = installApi({
    ...who,
    'GET /api/v1/occurrences/summary': ok(summary(rows)),
    ['GET ' + O]: ok(date()),
    ['GET ' + C]: ok(gym()),
    ['POST ' + O + '/expected-amount/preview']: after,
    ...more,
  })
  renderApp('/month?month=2026-11')
  return calls
}
const open = async () => {
  await userEvent.click(await screen.findByTestId('price-line'))
  const dialog = await screen.findByRole('dialog')
  await within(dialog).findByRole('form', { name: 'New expected amount' })
  return dialog
}
const sent = (calls: { method: string; path: string }[]) => calls.filter((c) => ['PUT', 'PATCH', 'DELETE'].includes(c.method))

describe('"The price changed…" in the monthly view', () => {
  it('the row says both amounts; the dialog opens with what was paid and says what saving does', async () => {
    const calls = month()
    expect(await screen.findByTestId('price-line')).toHaveTextContent(/Now 9\.00 EUR.*; this date still expects 10\.00 EUR/)
    const dialog = await open()
    expect(within(dialog).getByLabelText('New amount (EUR)')).toHaveValue('9.00')
    expect(within(dialog).getByRole('radio', { name: /^Only this date/ })).toBeChecked()
    await waitFor(() => expect(within(dialog).getByTestId('price-effect')).toHaveTextContent('After saving, this date is Paid.'))
    // Nothing is written by looking.
    expect(sent(calls)).toEqual([])
  })

  it('only this date: one PUT with the version, and Undo restores it', async () => {
    let now = date()
    const calls = month({
      ['GET ' + O]: () => ok(now),
      ['PUT ' + O + '/expected-amount']: () => ok((now = date({ amount: eur('9.00'), version: 2, payment: paidWith('9.00') }))),
      ['DELETE ' + O + '/expected-amount']: () => ok((now = date({ version: 3 }))),
    })
    const dialog = await open()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save amount' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const put = calls.find((c) => c.method === 'PUT')!
    expect(put.body).toEqual({ amount: eur('9.00') })
    expect(put.headers['If-Match']).toBe('"1"')
    // fireEvent: jsdom lacks the pointer capture a toast's swipe asks for.
    fireEvent.click(await screen.findByRole('button', { name: /^Undo/ }))
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true))
    expect(calls.find((c) => c.method === 'DELETE')!.headers['If-Match']).toBe('"2"')
    expect(sent(calls).map((c) => c.method)).toEqual(['PUT', 'DELETE'])
  })

  it('the menu offers it too, and not on a date paid with exactly what it expects', async () => {
    month({}, [row(), item('o2', { commitment_name: 'Water', payment: paidWith('10.00') })])
    await userEvent.click(await screen.findByRole('button', { name: /^Actions for Water/ }))
    expect(screen.queryByRole('menuitem', { name: 'The price changed…' })).not.toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: /^Actions for Gym/ }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'The price changed…' }))
    expect(await screen.findByRole('dialog')).toHaveTextContent('The price changed: Gym')
  })

  it('a session that may only read sees the words and no way to change', async () => {
    month({}, [row()], signedIn(undefined, ['commitments:read']))
    const line = await screen.findByTestId('price-line')
    expect(line.tagName).toBe('P')
    await userEvent.click(screen.getByRole('button', { name: /^Actions for Gym/ }))
    expect(screen.queryByRole('menuitem', { name: 'The price changed…' })).not.toBeInTheDocument()
  })

  it('this date and the following ones: the commitment is changed and every later stored date is named', async () => {
    const later = (day: string, over = {}) => ({ ...date({ id: 'o-' + day, due_date: day, month: day.slice(0, 7), payment: payment() }), left_over: false, left_over_from: null, ...over })
    const calls = month({
      ['GET ' + C + '/occurrences']: page(later('2027-01-02'), later('2026-12-02'), later('2026-11-29', { cancelled_at: '2026-11-01T00:00:00Z' }), later('2026-10-02')),
      ['PATCH ' + C]: ok(gym({ version: 4 })),
    })
    const dialog = await open()
    await userEvent.click(within(dialog).getByRole('radio', { name: /^This date and the following ones/ }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save amount' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ amount: eur('9.00'), apply_amount_to_occurrences: ['o1', 'o-2027-01-02', 'o-2026-12-02'], version: 3 })
  })

  it('a paid date is not made unpaid before the screen has said so', async () => {
    const calls = month({ ['GET ' + O]: ok(date({ amount: eur('9.00'), payment: paidWith('9.00') })) })
    const dialog = await open()
    const field = within(dialog).getByLabelText('New amount (EUR)')
    await userEvent.clear(field)
    await userEvent.type(field, '12.00{Enter}')
    await waitFor(() => expect(within(dialog).getByTestId('price-effect')).toHaveTextContent(/It is Paid now\. After saving, this date is partly paid: 3\.00 EUR.* is still to pay\./))
    expect(sent(calls)).toEqual([])
  })

  it('refuses what is not an amount, and an amount that changes nothing', async () => {
    const calls = month()
    const dialog = await open()
    const field = within(dialog).getByLabelText('New amount (EUR)')
    await userEvent.clear(field)
    await userEvent.type(field, '0{Enter}')
    expect(within(dialog).getByRole('alert')).toHaveTextContent('greater than zero')
    await userEvent.clear(field)
    await userEvent.type(field, '10.00{Enter}')
    expect(within(dialog).getByRole('alert')).toHaveTextContent('already expects that amount')
    expect(sent(calls)).toEqual([])
  })

  it('a date that changed meanwhile: nothing is saved, and it says to look again', async () => {
    month({ ['PUT ' + O + '/expected-amount']: fail(409, 'version_conflict', 'x') })
    const dialog = await open()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save amount' }))
    expect(await within(dialog).findByText(/This changed since you opened it/)).toBeInTheDocument()
    expect(dialog).toBeInTheDocument()
  })

  it('an amount the person set can be given back', async () => {
    const changed = date({ amount: eur('9.00'), version: 2, payment: paidWith('9.00'), amount_change: { previous_amount: eur('10.00'), this_date_only: true, set_at: '2026-11-03T00:00:00Z' } })
    const calls = month({ ['GET ' + O]: ok(changed), ['DELETE ' + O + '/expected-amount']: ok(date({ version: 3 })) }, [row({ ...changed, commitment_amount: undefined })])
    await userEvent.click(await screen.findByRole('button', { name: /^Actions for Gym/ }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'The price changed…' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Restore the earlier amount' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'DELETE')?.headers['If-Match']).toBe('"2"'))
  })
})

describe('the due dates card', () => {
  it('says both amounts on the date and opens the same dialog; typing in the form below turns the button off', async () => {
    installApi({
      ...signedIn(),
      ['GET ' + C]: ok(gym()),
      ['GET ' + C + '/occurrences']: page({ ...date({ commitment_amount: eur('9.00') }), left_over: false, left_over_from: null }),
      ['GET ' + O]: ok(date()),
      ['POST ' + O + '/expected-amount/preview']: after,
    })
    renderApp('/commitments/c-rent')
    const list = await screen.findByRole('list', { name: 'Due dates' })
    expect(within(list).getByTestId('price-line')).toHaveTextContent(/Now 9\.00 EUR.*; this date still expects 10\.00 EUR/)
    const button = within(list).getByRole('button', { name: 'The price changed, for the due date 2026-11-02' })
    await userEvent.click(button)
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByLabelText('New amount (EUR)')).toHaveValue('9.00')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await userEvent.type(screen.getByLabelText('Name'), ' club')
    await waitFor(() => expect(button).toBeDisabled())
  })
})

describe('the ticks of the edit preview', () => {
  const at = (amount: string) => ({ due_date: '2026-11-02', amount: eur(amount) })
  const kept = (day: string, paid: string, over = {}) => ({
    occurrence_id: 'o-' + day, month: day.slice(0, 7), outcome: 'kept_paid', before: { ...at('10.00'), due_date: day }, after: { ...at('10.00'), due_date: day }, left_over: false, left_over_from: null,
    kept_amount: { new_amount: eur('9.00'), paid_amount: eur(paid), status_before: paid === '10.00' ? 'paid' : 'partially_paid', status_after: 'paid', paid_matches_new_amount: paid === '9.00', this_date_only: false, ...over },
  })
  const answer = ok({
    commitment_id: 'c-rent', version: 3, effective_from: '2026-11-21', generated_through: '2026-11', next_after_generated: null,
    occurrences: [kept('2026-09-02', '10.00'), kept('2026-10-02', '9.00', { this_date_only: true }), kept('2026-11-02', '9.00')],
  })

  async function edit() {
    const calls = installApi({
      ...signedIn(),
      ['GET ' + C]: ok(gym({ amount: eur('10.00') })),
      ['GET ' + C + '/occurrences']: page(),
      ['POST ' + C + '/preview']: answer,
      ['PATCH ' + C]: ok(gym({ version: 4 })),
    })
    renderApp('/commitments/c-rent')
    const amount = await screen.findByLabelText('Amount per due date')
    await waitFor(() => expect(amount).toBeEnabled())
    await userEvent.clear(amount)
    await userEvent.type(amount, '9.00')
    await screen.findByTestId('edit-preview', {}, { timeout: 5000 })
    return calls
  }
  const box = (day: string) => screen.getByRole('checkbox', { name: 'Use 9.00 Euro here too, for the due date ' + day })

  it('ticks only the date paid with exactly the new amount, and the save names it', async () => {
    const calls = await edit()
    expect(box('2026-11-02')).toBeChecked()
    expect(box('2026-09-02')).not.toBeChecked()
    // Set by the person for that date alone: never taken over unasked.
    expect(box('2026-10-02')).not.toBeChecked()
    expect(screen.getByTestId('preview-counts')).toHaveTextContent('1 takes the new amount')
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')).toBeTruthy())
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ amount: eur('9.00'), apply_amount_to_occurrences: ['o-2026-11-02'], effective_from: '2026-11-21', version: 3 })
  })

  it('unticked, the save names none of them', async () => {
    const calls = await edit()
    await userEvent.click(box('2026-11-02'))
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')).toBeTruthy())
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ amount: eur('9.00'), effective_from: '2026-11-21', version: 3 })
  })
})

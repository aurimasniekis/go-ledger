import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { fail, installApi, ok, renderApp, signedIn, type Handler } from '@/test/fake-api'
import { commitment } from './fixtures'

// A commitment's due dates with what paid each, what a change of schedule leaves over, and the preview of that change
// (C-SCHED-2 to C-SCHED-4). The server decides all of it; the page words it and never computes a date.

afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

const C = '/api/v1/commitments/c-rent'
const eur = (amount: string) => ({ amount, currency: 'EUR' })
const payment = (status: string, over = {}) => ({ status, timing: null, paid_amount: eur(status === 'paid' ? '800.00' : '0.00'), outstanding_amount: eur('0.00'), manual_evidence_count: 0, bank_evidence_count: 0, ...over })
const byHand = (on: string) => ({ kind: 'manual_payment', id: 'p-' + on, amount: eur('800.00'), date: on, counted: true })
const byBank = (on: string, over = {}) => ({ kind: 'bank_transaction', id: 'm-' + on, amount: eur('800.00'), date: on, counted: true, bank: { transaction_id: 't-' + on, description: 'RENT' }, ...over })
const due = (day: string, over = {}) => ({ id: 'o-' + day, commitment_id: 'c-rent', name: 'Rent', kind: 'service', month: day.slice(0, 7), due_date: day, amount: eur('800.00'), version: 1, payment: payment('overdue', { timing: 'overdue' }), evidence: [], left_over: false, left_over_from: null, ...over })
const paid = (day: string, evidence: unknown) => due(day, { payment: payment('paid'), evidence: [evidence] })
const OCT = paid('2026-10-02', byBank('2026-10-02'))
const NOV = paid('2026-11-02', byHand('2026-11-03'))
const LEFT = due('2026-12-02', { left_over: true })
const list = (...items: { payment: { status: string } }[]) => ok({ items, next_cursor: null, last_paid: items.find((i) => i.payment.status === 'paid') ?? null })

function start(more: Record<string, Handler>, c = commitment()) {
  const calls = installApi({ ...signedIn(), ['GET ' + C]: ok(c), 'GET /api/v1/payment-matches': ok({ items: [], next_cursor: null }), ['GET ' + C + '/occurrences']: list(), ...more })
  renderApp('/commitments/c-rent')
  return calls
}
const row = async (day: string) => (await screen.findByRole('list', { name: 'Due dates' })).querySelector<HTMLElement>('[data-due="' + day + '"]')!

describe('the due dates of a commitment', () => {
  it('says what paid each, and the one paid last first', async () => {
    start({ ['GET ' + C + '/occurrences']: list(NOV, OCT) })
    expect(await screen.findByTestId('last-paid')).toHaveTextContent(/2026-11-02.*Recorded by hand, paid 2026-11-03/)
    expect(await row('2026-10-02')).toHaveTextContent(/Paid 2026-10-02 · RENT/)
    expect(screen.queryByTestId('left-over')).not.toBeInTheDocument()
  })

  it('says "pending at the bank" beside a payment the bank has not booked, and when one needs review', async () => {
    start({
      ['GET ' + C + '/occurrences']: list(paid('2026-11-02', byBank('2026-11-02', { pending: true })), OCT),
      'GET /api/v1/payment-matches': ok({ items: [{ id: 'm', occurrence_id: OCT.id, state: 'confirmed', needs_review: true }], next_cursor: null }),
    })
    expect(within(await row('2026-11-02')).getByTestId('pending-at-bank')).toBeInTheDocument()
    await waitFor(async () => expect(await row('2026-10-02')).toHaveTextContent('Its payment needs review'))
  })

  it('says so when there are none, and when they could not be loaded', async () => {
    start({})
    expect(await screen.findByTestId('no-due-dates')).toHaveTextContent('None yet.')
  })

  it('a failed load says so and can be tried again; the form stays', async () => {
    let broken = true
    start({ ['GET ' + C + '/occurrences']: () => (broken ? fail(400, 'bad_request', 'boom') : list(OCT)) })
    expect(await screen.findByText('Due dates not loaded')).toBeInTheDocument()
    expect(screen.getByLabelText('Name')).toBeInTheDocument()
    broken = false
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await row('2026-10-02')).toBeInTheDocument()
  })

  it('a left-over date is removed only after the question, by its id and version', async () => {
    let gone = false
    const calls = start({
      ['GET ' + C + '/occurrences']: () => (gone ? list(NOV, OCT) : list(LEFT, NOV, OCT)),
      ['PATCH ' + C]: () => {
        gone = true
        return ok(commitment({ version: 4 }))
      },
    })
    const box = await screen.findByTestId('left-over')
    expect(box).toHaveTextContent('2026-12-02 is not paid and no longer in the schedule.')
    await userEvent.click(within(box).getByRole('button', { name: /^Remove/ }))
    const ask = await screen.findByRole('alertdialog')
    expect(ask).toHaveTextContent('Paid due dates stay. There is no Undo.')
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false)
    await userEvent.click(within(ask).getByRole('button', { name: 'Remove it' }))
    await waitFor(() => expect(screen.queryByTestId('left-over')).not.toBeInTheDocument())
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ remove_occurrences: [LEFT.id], version: 3 })
    expect(await row('2026-10-02')).toHaveTextContent('Paid')
  })

  it('paid meanwhile: nothing is removed, and it says why', async () => {
    start({ ['GET ' + C + '/occurrences']: list(LEFT), ['PATCH ' + C]: fail(409, 'occurrence_not_left_over', 'x') })
    await userEvent.click(within(await screen.findByTestId('left-over')).getByRole('button', { name: /^Remove/ }))
    const ask = await screen.findByRole('alertdialog')
    await userEvent.click(within(ask).getByRole('button', { name: 'Remove it' }))
    expect(await within(ask).findByText(/this due date is not left over any more/)).toBeInTheDocument()
  })

  it('while the change is still ahead it says from when a date can be removed, and offers no button', async () => {
    start({ ['GET ' + C + '/occurrences']: list(due('2027-02-02', { left_over_from: '2027-02-01' })) })
    const box = await screen.findByTestId('left-over')
    expect(box).toHaveTextContent('2027-02-02 is not in the new schedule, which applies from 2027-02-01. Until then it is owed; from that day you can remove it here.')
    expect(within(box).queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('what a change does to the due dates, before it is saved', () => {
  const at = (day: string, amount = '800.00') => ({ due_date: day, amount: eur(amount) })
  const change = (day: string, outcome: string, over = {}) => ({ occurrence_id: 'o-' + day, month: day.slice(0, 7), outcome, before: at(day), after: outcome === 'removed' ? null : at(day), left_over: false, left_over_from: null, ...over })
  const answer = (over = {}) =>
    ok({
      commitment_id: 'c-rent', version: 3, effective_from: '2027-01-01', generated_through: '2027-01', next_after_generated: at('2027-10-02', '9000.00'),
      occurrences: [change('2026-10-02', 'kept_paid'), change('2026-11-02', 'kept_paid'), change('2026-12-02', 'kept_unpaid', { left_over: true }), change('2027-01-02', 'removed')], ...over,
    })
  const dates = { ['GET ' + C + '/occurrences']: list(due('2026-12-02'), NOV, OCT) }
  const yearly = async () => {
    const repeats = await screen.findByLabelText('Repeats')
    await waitFor(() => expect(repeats).toBeEnabled())
    await userEvent.selectOptions(repeats, 'annual')
    await userEvent.selectOptions(screen.getByLabelText('Month'), '10')
  }
  const line = (day: string) => document.querySelector<HTMLElement>('[data-testid="change"][data-due="' + day + '"]')!

  it('monthly to yearly: both payments stay, and the unpaid date goes only when it is ticked', async () => {
    const calls = start({ ...dates, ['POST ' + C + '/preview']: answer(), ['PATCH ' + C]: ok(commitment({ version: 4 })) })
    await yearly()
    await screen.findByTestId('edit-preview', {}, { timeout: 5000 })
    await waitFor(() => expect(line('2026-10-02')).toHaveTextContent('Stays paid'))
    expect(line('2026-11-02')).toHaveTextContent('Stays paid')
    expect(line('2026-12-02')).toHaveTextContent('Stays owed, but is not in the new schedule')
    expect(line('2027-01-02')).toHaveTextContent('Goes: not in the new schedule')
    expect(screen.getByTestId('next-after')).toHaveTextContent('2027-10-02')
    expect(screen.getByTestId('preview-counts')).toHaveTextContent('2 with a payment stay')
    const asked = calls.filter((c) => c.path === C + '/preview')
    expect(asked.at(-1)!.body).toMatchObject({ version: 3, schedule: { frequency: 'annual', month: 10, day: 2 } })
    expect(asked.at(-1)!.headers['Content-Type']).toBe('application/merge-patch+json')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Remove the due date 2026-12-02 when I save' }))
    expect(line('2026-12-02')).toHaveTextContent('Goes with this change')
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toMatchObject({ remove_occurrences: ['o-2026-12-02'], version: 3 }))
  })

  it('without the tick the save removes nothing by name', async () => {
    const calls = start({ ...dates, ['POST ' + C + '/preview']: answer(), ['PATCH ' + C]: ok(commitment({ version: 4 })) })
    await yearly()
    await screen.findByTestId('edit-preview', {}, { timeout: 5000 })
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')).toBeDefined())
    expect(calls.find((c) => c.method === 'PATCH')!.body).not.toHaveProperty('remove_occurrences')
  })

  it('asks once the person pauses, not on every key', async () => {
    const calls = start({ ...dates, ['POST ' + C + '/preview']: answer() })
    const amount = await screen.findByLabelText('Amount per due date')
    await waitFor(() => expect(amount).toBeEnabled())
    await userEvent.clear(amount)
    await userEvent.type(amount, '812.50')
    await screen.findByTestId('edit-preview', {}, { timeout: 5000 })
    expect(calls.filter((c) => c.path === C + '/preview').map((c) => (c.body as { amount: { amount: string } }).amount.amount)).toEqual(['812.50'])
  })

  it('never says "paid" of a date whose payment needs review', async () => {
    start({ ...dates, ['POST ' + C + '/preview']: answer(), 'GET /api/v1/payment-matches': ok({ items: [{ id: 'm', occurrence_id: 'o-2026-10-02', state: 'confirmed', needs_review: true }], next_cursor: null }) })
    await yearly()
    await screen.findByTestId('edit-preview', {}, { timeout: 5000 })
    await waitFor(() => expect(line('2026-10-02')).toHaveTextContent('Its payment needs review'))
    expect(line('2026-10-02')).toHaveTextContent('Stays as it is')
    expect(line('2026-10-02')).not.toHaveTextContent('Stays paid')
  })

  it('a change that is still ahead says from when the date can be removed', async () => {
    start({ ...dates, ['POST ' + C + '/preview']: answer({ occurrences: [change('2026-12-02', 'kept_unpaid', { left_over_from: '2027-02-01' })] }) })
    await yearly()
    await screen.findByTestId('edit-preview', {}, { timeout: 5000 })
    expect(line('2026-12-02')).toHaveTextContent('You can remove it from 2027-02-01, when the change takes effect.')
    expect(screen.queryByRole('checkbox', { name: /Remove the due date/ })).not.toBeInTheDocument()
  })

  it('when it is not known it says so, and the save still works', async () => {
    const calls = start({ ...dates, ['POST ' + C + '/preview']: fail(400, 'bad_request', 'boom'), ['PATCH ' + C]: ok(commitment({ version: 4 })) })
    await yearly()
    expect(await screen.findByText('What this does to the due dates is not known', {}, { timeout: 5000 })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true))
  })

  it('changed elsewhere: it offers the latest version and keeps what was typed', async () => {
    start({ ...dates, ['POST ' + C + '/preview']: fail(409, 'version_conflict', 'moved on') })
    await yearly()
    expect(await screen.findByText(/This commitment changed elsewhere, so what your change does cannot be shown yet/, {}, { timeout: 5000 })).toBeInTheDocument()
    expect(screen.getByLabelText('Repeats')).toHaveValue('annual')
  })

  it('a ticked date that was paid meanwhile: nothing is saved, and it says so', async () => {
    start({ ...dates, ['POST ' + C + '/preview']: answer(), ['PATCH ' + C]: fail(409, 'occurrence_not_left_over', 'x') })
    await yearly()
    await screen.findByTestId('edit-preview', {}, { timeout: 5000 })
    await userEvent.click(screen.getByRole('checkbox', { name: 'Remove the due date 2026-12-02 when I save' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText(/a due date you chose to remove is not left over any more, so nothing of this change was saved/)).toBeInTheDocument()
  })

  const patches = (calls: ReturnType<typeof start>) => calls.filter((c) => c.method === 'PATCH')
  const save = () => userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

  it('a press before the list is there saves nothing: it shows the list and asks again', async () => {
    const calls = start({ ...dates, ['POST ' + C + '/preview']: answer(), ['PATCH ' + C]: ok(commitment({ version: 4 })) })
    await yearly()
    await save()
    expect(await screen.findByTestId('save-held')).toHaveTextContent('Look at what happens to each due date')
    await screen.findByTestId('edit-preview')
    expect(patches(calls)).toHaveLength(0)
    await save()
    // The day the shown list counted from goes with the save, so that it does what was shown also after midnight.
    await waitFor(() => expect(patches(calls)[0]?.body).toMatchObject({ effective_from: '2027-01-01', version: 3 }))
  })

  it('a press while the list is for older input waits, and saves nothing that was not shown', async () => {
    const calls = start({
      ...dates,
      // From October the unpaid date is not left over but goes.
      ['POST ' + C + '/preview']: (r) => ((r.body as { effective_from?: string }).effective_from ? answer({ effective_from: '2026-10-01', occurrences: [change('2026-12-02', 'removed')] }) : answer()),
      ['PATCH ' + C]: ok(commitment({ version: 4 })),
    })
    await yearly()
    await screen.findByTestId('edit-preview', {}, { timeout: 5000 })
    await userEvent.type(screen.getByLabelText(/Apply changed terms from/), '2026-10-01')
    await save()
    expect(await screen.findByTestId('save-held')).toBeInTheDocument()
    expect(patches(calls)).toHaveLength(0)
    await waitFor(() => expect(line('2026-12-02')).toHaveTextContent('Goes: not in the new schedule'))
    await save()
    await waitFor(() => expect(patches(calls)[0]?.body).toMatchObject({ effective_from: '2026-10-01' }))
  })

  it('with a date ticked, a failed preview saves nothing and offers to try again', async () => {
    let down = false
    const calls = start({ ...dates, ['POST ' + C + '/preview']: () => (down ? fail(503, 'unavailable', 'Try later.') : answer()), ['PATCH ' + C]: ok(commitment({ version: 4 })) })
    await yearly()
    await screen.findByTestId('edit-preview', {}, { timeout: 5000 })
    await userEvent.click(screen.getByRole('checkbox', { name: 'Remove the due date 2026-12-02 when I save' }))
    down = true
    const amount = screen.getByLabelText('Amount per due date')
    await userEvent.clear(amount)
    await userEvent.type(amount, '900.00')
    await screen.findByText('What this does to the due dates is not known', {}, { timeout: 5000 })
    await save()
    const held = await screen.findByTestId('save-held')
    expect(held).toHaveTextContent('the due dates you ticked cannot be checked')
    expect(patches(calls)).toHaveLength(0)
    down = false
    await userEvent.click(within(held).getByRole('button', { name: 'Try again' }))
    await screen.findByTestId('edit-preview', {}, { timeout: 5000 })
    await save()
    await waitFor(() => expect(patches(calls)[0]?.body).toMatchObject({ remove_occurrences: ['o-2026-12-02'] }))
  })

  it.each([
    ['unpaid', 'kept_paid'],
    ['paid', 'kept_paid'],
    ['paid', 'kept_override'],
  ])('a date set %s by hand is named so (%s), and the bank is not blamed', async (status, outcome) => {
    const item = due('2026-10-02', { payment: payment(status === 'paid' ? 'paid' : 'overdue', { override: { status, applied: true, reason: 'cash' } }), evidence: [byHand('2026-10-03')] })
    start({ ['GET ' + C + '/occurrences']: list(item), ['POST ' + C + '/preview']: answer({ occurrences: [change('2026-10-02', outcome)] }) })
    await yearly()
    await screen.findByTestId('edit-preview', {}, { timeout: 5000 })
    await waitFor(() => expect(line('2026-10-02')).toHaveTextContent('You set it to ' + status + ' by hand'))
    expect(line('2026-10-02')).not.toHaveTextContent(/bank|review|Stays paid/)
  })
})

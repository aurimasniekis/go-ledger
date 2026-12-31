import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installApi, ok, renderApp, signedIn, type Handler } from '@/test/fake-api'

const ID = '01JD3Y4C8V9M2Q7W5R6T0XZA01'
const COMMITMENT = '/api/v1/commitments/' + ID
const CONTRACT = COMMITMENT + '/contract'
const eur = (amount: string) => ({ amount, currency: 'EUR' })
const commitment = (over = {}) => ({
  id: ID, name: 'Home internet', kind: 'service', priority: 'essential', amount: eur('34.60'), match_tolerance: null, notes: null, schedule: { version: 1, frequency: 'monthly', interval: 1, day: 10 },
  start_date: '2025-06-10', end_date: null as string | null, leeway: null, origin: 'user', version: 3, created_at: '2025-06-01T00:00:00Z', updated_at: '2025-06-01T00:00:00Z', archived_at: null, ...over,
})
const contract = (over = {}) => ({ commitment_id: ID, kind: 'loan', signed_on: null, paid_before_count: null, total: null, deposit: null, final: null, paid_before: null, version: 1, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', figures: null, ...over })
const refused = (status: number, code: string, message: string) => ({ status, json: { code, message, request_id: 'r' } })

afterEach(() => vi.unstubAllGlobals())

/** The server's two records, which the saves change. */
function setup(over: Record<string, Handler> = {}, start: { end?: string | null; contract?: object } = {}) {
  let c = commitment({ end_date: start.end ?? null })
  let k: object | null = start.contract ?? null
  const calls = installApi({
    ...signedIn(),
    ['GET ' + COMMITMENT]: () => ok(c),
    ['GET ' + CONTRACT]: () => (k ? ok(k) : refused(404, 'not_found', 'No contract.')),
    ['PATCH ' + COMMITMENT]: (r) => ok((c = { ...c, ...(r.body as object), version: c.version + 1 })),
    ['PUT ' + CONTRACT]: (r) => ok((k = contract(r.body as object))),
    ...over,
  })
  return { calls, user: userEvent.setup(), saved: () => calls.filter((x) => x.method !== 'GET').map((x) => [x.method, x.path.endsWith('/contract') ? 'contract' : 'commitment', x.body]) }
}

describe('the contract of a commitment without an end date', () => {
  it('is offered on the commitment', async () => {
    setup()
    renderApp('/commitments/' + ID)
    const card = within(await screen.findByTestId('commitment-contract'))
    expect(card.getByRole('link', { name: /Add a contract/ })).toHaveAttribute('href', '/commitments/' + ID + '/contract')
  })

  it('takes a date: the end is saved on the commitment first, then the contract', async () => {
    const { user, saved } = setup()
    renderApp('/commitments/' + ID + '/contract')
    await user.click(await screen.findByRole('button', { name: 'On a date' }))
    await user.type(screen.getByLabelText('Last day'), '2027-06-10')
    await user.click(screen.getByRole('button', { name: 'Save contract' }))
    await waitFor(() => expect(saved()).toEqual([['PATCH', 'commitment', { version: 3, end_date: '2027-06-10' }], ['PUT', 'contract', { kind: 'fixed_term' }]]))
  })

  it('takes "No end yet", offers no fixed term with it and says what is not shown', async () => {
    const { user, saved } = setup()
    renderApp('/commitments/' + ID + '/contract')
    expect(await screen.findByRole('button', { name: 'No end yet' })).toHaveAttribute('aria-pressed', 'true')
    const kind = screen.getByRole('combobox', { name: 'Kind' })
    expect(within(kind).queryByRole('option', { name: 'Fixed term' })).toBeNull()
    expect(screen.getByText('What is still to pay is not shown, because the contract has no end.')).toBeInTheDocument()
    // A kind is a choice of the person's own: nothing is assumed.
    await user.click(screen.getByRole('button', { name: 'Save contract' }))
    expect(await screen.findByText('Choose what kind of contract it is.')).toBeInTheDocument()
    expect(saved()).toEqual([])
    await user.selectOptions(kind, 'loan')
    await user.click(screen.getByRole('button', { name: 'Save contract' }))
    await waitFor(() => expect(saved()).toEqual([['PUT', 'contract', { kind: 'loan' }]]))
    expect(await screen.findByTestId('contract-no-end')).toBeInTheDocument()
    expect(screen.queryByText('Fixed term')).toBeNull()
    expect(screen.queryByText('Still to pay')).toBeNull()
  })

  it('says that only the end date is saved when the contract fails, and tries again with the contract alone', async () => {
    let broken = true
    const { user, saved } = setup({ ['PUT ' + CONTRACT]: (r) => (broken ? refused(422, 'validation_failed', 'The deposit is too high.') : ok(contract(r.body as object))) })
    renderApp('/commitments/' + ID + '/contract')
    await user.click(await screen.findByRole('button', { name: 'On a date' }))
    await user.type(screen.getByLabelText('Last day'), '2027-06-10')
    await user.type(screen.getByLabelText('Paid at the start (optional)'), '25.00')
    await user.click(screen.getByRole('button', { name: 'Save contract' }))
    const notice = await screen.findByTestId('contract-half-saved')
    expect(notice).toHaveTextContent(/end date/i)
    expect(notice).toHaveTextContent('The deposit is too high.')
    expect(screen.getByLabelText('Paid at the start (optional)')).toHaveValue('25.00')
    broken = false
    await user.click(screen.getByRole('button', { name: 'Try the contract again' }))
    await waitFor(() => expect(saved().map(([m, what]) => m + ' ' + what)).toEqual(['PATCH commitment', 'PUT contract', 'PUT contract']))
  })

  it('stops at a refused end date: the contract is not sent', async () => {
    const { user, saved } = setup({ ['PATCH ' + COMMITMENT]: refused(422, 'validation_failed', 'That end date is not possible.') })
    renderApp('/commitments/' + ID + '/contract')
    await user.click(await screen.findByRole('button', { name: 'On a date' }))
    await user.type(screen.getByLabelText('Last day'), '2027-06-10')
    await user.click(screen.getByRole('button', { name: 'Save contract' }))
    expect(await screen.findByText(/That end date is not possible/)).toBeInTheDocument()
    expect(screen.queryByTestId('contract-half-saved')).toBeNull()
    expect(saved().map(([, what]) => what)).toEqual(['commitment'])
  })

  it('takes the end from a fixed term only after the contract is another kind, and says when just that is saved', async () => {
    let broken = true
    const { user, saved } = setup(
      { ['PATCH ' + COMMITMENT]: (r) => (broken ? refused(400, 'validation_failed', 'Not possible now.') : ok({ ...commitment({ id: ID }), ...(r.body as object), version: 4 })) },
      { end: '2027-06-10', contract: contract({ kind: 'fixed_term' }) },
    )
    renderApp('/commitments/' + ID + '/contract')
    await user.click(await screen.findByRole('button', { name: /^(Change|Edit)/ }))
    await user.click(screen.getByRole('button', { name: 'No end yet' }))
    await user.selectOptions(screen.getByLabelText('Kind'), 'loan')
    await user.click(screen.getByRole('button', { name: 'Save contract' }))
    const notice = await screen.findByTestId('contract-half-saved')
    expect(notice).toHaveTextContent('The contract is saved, the end date is still there')
    expect(notice).toHaveTextContent('Not possible now.')
    expect(saved().map(([m, what]) => m + ' ' + what)).toEqual(['PUT contract', 'PATCH commitment'])
    broken = false
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(saved()[3]?.[1]).toBe('contract'))
    expect(saved()[2]).toEqual(['PATCH', 'commitment', { version: 3, end_date: null }])
  })

  it('asks before an end date in the past removes unpaid due dates', async () => {
    const { user, saved } = setup()
    renderApp('/commitments/' + ID + '/contract')
    await user.click(await screen.findByRole('button', { name: 'On a date' }))
    await user.type(screen.getByLabelText('Last day'), '2026-06-10')
    await user.click(screen.getByRole('button', { name: 'Save contract' }))
    const asked = within(screen.getByTestId('removal-warning'))
    expect(asked.getByText('Confirm this before saving.')).toBeInTheDocument()
    expect(saved()).toEqual([])
    await user.click(asked.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: 'Save contract' }))
    await waitFor(() => expect(saved().map(([, what]) => what)).toEqual(['commitment', 'contract']))
  })

  it('does not take half a date for none', async () => {
    const { user, saved } = setup()
    renderApp('/commitments/' + ID + '/contract')
    await user.click(await screen.findByRole('button', { name: 'On a date' }))
    await user.type(screen.getByLabelText('Last day'), '2027-06')
    await user.click(screen.getByRole('button', { name: 'Save contract' }))
    expect(await screen.findByText('Enter the last day as YYYY-MM-DD, or choose “No end yet”.')).toBeInTheDocument()
    expect(saved()).toEqual([])
  })
})

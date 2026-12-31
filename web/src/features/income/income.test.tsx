import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { admin, installApi, none, ok, renderApp, signedIn, type Handler } from '@/test/fake-api'
import { afterB, estimate, eur, income, INCOME_GRANTS, incomeDay, payment, TODAY } from '@/features/estimate/fixtures'
import type { PaidFrom } from '@/features/estimate/types'
import type { IncomeArrival, IncomeDay, IncomeOffer, IncomeQuestion } from './types'

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false
})
afterEach(() => vi.unstubAllGlobals())

const DAY = '/api/v1/expected-incomes/inc-a/days/2027-01-15'
const page = (items: unknown[]) => ok({ items, next_cursor: null })
const days = (...items: IncomeDay[]) => ok({ as_of: TODAY, from: '2027-01-01', to: '2027-01-31', items })
const offer: IncomeOffer = {
  key: 'k1', payer_name: 'Juniper Labs', account: null, next_date: '2027-01-29',
  payments: ['2026-10-30', '2026-11-30', '2026-12-31'].map((date, n) => ({ transaction_id: 't' + n, date, amount: eur(n === 2 ? '1380.00' : '1400.00') })),
  draft: { name: 'Juniper Labs', amount: eur('1400.00'), amount_kind: 'about', account_id: 'acc-1', schedule: { kind: 'last_working_day', every: 1, day: null, weekend: 'same' }, start_date: '2027-01-29', end_date: null, payer_key: 'juniperlabs', starts_stretch: true, notes: null },
}
const arrival = (over: Partial<IncomeArrival> = {}): IncomeArrival => ({ transaction_id: 't9', state: 'confirmed', origin: 'auto', amount: eur('1100.00'), date: '2027-01-15', text: 'HARBOUR COLLEGE', counts: true, ...over })
const question = (id: string, amount: string): IncomeQuestion => ({ transaction_id: id, amount: eur(amount), date: '2027-01-15', text: 'HARBOUR COLLEGE', pending: false, known_payer: true })

function setup(path: string, over: Record<string, Handler> = {}, grants = INCOME_GRANTS) {
  const calls = installApi({
    ...signedIn(),
    'GET /api/v1/me': ok({ ...admin(grants), reporting: { timezone: 'UTC', currency: 'EUR', today: TODAY } }),
    'GET /api/v1/expected-incomes': page([income()]),
    'GET /api/v1/expected-incomes/inc-a': ok(income()),
    'GET /api/v1/expected-income-splits': page([]),
    'GET /api/v1/expected-income-days': days(incomeDay()),
    'GET /api/v1/expected-income-offers': ok({ items: [] }),
    'GET /api/v1/estimate': ok(estimate()),
    'GET /api/v1/transactions': page([]),
    'GET /api/v1/bank-accounts': page([]),
    'GET /api/v1/alert-kinds': ok({ items: [] }),
    ...over,
  })
  renderApp(path)
  return { calls, user: userEvent.setup(), sent: () => calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.path.replace('/api/v1/', ''), c.body, c.headers['If-Match']]) }
}

describe('expected income', () => {
  it('says how to start when there is none', async () => {
    setup('/commitments/income', { 'GET /api/v1/expected-incomes': page([]) })
    expect(await screen.findByText('No expected income yet')).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: 'Add expected income' })[0]).toHaveAttribute('href', '/commitments/income/new')
  })

  it('offers no change without income:write, and nothing without income:read', async () => {
    setup('/commitments/income', { 'GET /api/v1/expected-income-offers': ok({ items: [offer] }) }, INCOME_GRANTS.filter((g) => g !== 'income:write'))
    expect(await screen.findByRole('link', { name: 'Salary A' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Add expected income' })).toBeNull()
    expect(screen.queryByRole('button', { name: /don’t expect it/ })).toBeNull()
  })

  it('takes an offer away and gives it back with Undo', async () => {
    let gone = false
    const { user, sent } = setup('/commitments/income', {
      'GET /api/v1/expected-income-offers': () => ok({ items: gone ? [] : [offer] }),
      'PUT /api/v1/expected-income-offers/k1/dismissal': () => ((gone = true), none()),
      'DELETE /api/v1/expected-income-offers/k1/dismissal': () => ((gone = false), none()),
    })
    expect(await screen.findByRole('heading', { name: /^Juniper Labs pays you about/ })).toBeInTheDocument()
    expect(screen.getByText(/Three payments fit\. The newest was lower\. .*Nothing is added until you say so\./)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'No, don’t expect it: Juniper Labs' }))
    await waitFor(() => expect(screen.queryByRole('heading', { name: /^Juniper Labs pays you/ })).toBeNull())
    await user.click(await screen.findByRole('button', { name: /^Undo/ }))
    expect(await screen.findByRole('heading', { name: /^Juniper Labs pays you/ })).toBeInTheDocument()
    expect(sent().map(([m]) => m)).toEqual(['PUT', 'DELETE'])
  })

  it('adds an income from an offer the person has checked', async () => {
    const { user, sent } = setup('/commitments/income/new?offer=k1', {
      'GET /api/v1/expected-income-offers': ok({ items: [offer] }),
      'POST /api/v1/expected-incomes': ok(income({ name: 'Salary B' }), 201),
    })
    const name = await screen.findByLabelText('Name')
    expect(name).toHaveValue('Juniper Labs')
    await user.clear(name)
    await user.type(name, 'Salary B')
    await user.click(screen.getByRole('button', { name: /^(Add|Save)/ }))
    await waitFor(() => expect(sent()).toHaveLength(1))
    expect(sent()[0]![2]).toMatchObject({ name: 'Salary B', amount: eur('1400.00'), amount_kind: 'about', payer_key: 'juniperlabs', schedule: { kind: 'last_working_day' } })
  })

  it('keeps the entries of a refused save', async () => {
    const { user } = setup('/commitments/income/new?offer=k1', {
      'GET /api/v1/expected-income-offers': ok({ items: [offer] }),
      'POST /api/v1/expected-incomes': { status: 422, json: { code: 'validation_failed', message: 'Not valid.', request_id: 'r', fields: [{ field: 'name', message: 'This name is taken.' }] } },
    })
    await screen.findByLabelText('Name')
    await user.click(screen.getByRole('button', { name: /^(Add|Save)/ }))
    expect(await screen.findByText(/This name is taken\.|Not saved/)).toBeInTheDocument()
    expect(screen.getByLabelText('Name')).toHaveValue('Juniper Labs')
  })
})

describe('a day that is not a working day', () => {
  const box = () => screen.findByRole('checkbox', { name: 'If that is not a working day, the last working day before' })
  const edit = (weekend: 'same' | 'before' | 'after') => {
    const i = income({ schedule: { kind: 'day_of_month', every: 1, day: 15, weekend } })
    return setup('/commitments/income/inc-a', { 'GET /api/v1/expected-incomes/inc-a': ok(i), 'PATCH /api/v1/expected-incomes/inc-a': ok({ ...i, version: i.version + 1 }) })
  }

  it('is moved to the working day before unless the box is unticked', async () => {
    const { user } = setup('/commitments/income/new')
    expect(await box()).toBeChecked()
    expect(screen.getByText(/Working days are Monday to Friday\. Public holidays are not known to Ledger\./)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'The last working day' }))
    expect(screen.queryByRole('checkbox', { name: /working day/ })).toBeNull()
  })

  it('stays the day itself when the box is unticked', async () => {
    const { user, sent } = edit('before')
    await user.click(await screen.findByRole('button', { name: 'Change' }))
    await user.click(await box())
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(sent()).toHaveLength(1))
    expect(sent()[0]![2]).toMatchObject({ schedule: { kind: 'day_of_month', day: 15, weekend: 'same' } })
  })

  it('keeps "the Monday after" of an income that has it, until somebody chooses otherwise', async () => {
    const { user, sent } = edit('after')
    await user.click(await screen.findByRole('button', { name: 'Change' }))
    expect(await box()).not.toBeChecked()
    await user.click(await box())
    await user.click(await box())
    expect(screen.getByText(/Now it moves to the Monday after\./)).toBeInTheDocument()
    await user.clear(screen.getByLabelText('Name'))
    await user.type(screen.getByLabelText('Name'), 'Salary C')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(sent()).toHaveLength(1))
    expect(sent()[0]![2]).not.toHaveProperty('schedule')
    expect(sent()[0]![2]).toMatchObject({ name: 'Salary C' })
  })
})

describe('one income', () => {
  it('lists what goes out under the name of its group, also what is due later and paid from the salary that came', async () => {
    const e = estimate()
    const every: PaidFrom = { scope: 'every_time', income_id: 'inc-b', income_name: 'Salary B', pick: 'on_or_before', scheduled_date: null }
    e.currencies[0]!.stretches[0]!.items.push(payment('rent', { paid_from: every, placed_by: 'commitment', salary_date: '2026-12-29' }))
    setup('/commitments/income/inc-a', { ...afterB(), 'GET /api/v1/estimate': ok(e) })
    const card = (await screen.findByRole('heading', { name: 'From Salary B, 29 Dec' })).closest('section')!
    expect(card).toHaveTextContent('What goes out until Salary A, 15 Jan')
    expect(card).toHaveTextContent('Rent due 18 Jan, paid from Salary B, 29 Dec')
    expect(document.body.textContent).not.toMatch(/Goes out before/)
  })

  it('undoes a link Ledger made by itself: the payment is refused, with the version of the day', async () => {
    const linked = incomeDay({ state: 'arrived', arrived: eur('1100.00'), remaining: eur('0.00'), difference: eur('0.00'), arrivals: [arrival()], version: 7 })
    let day = linked
    const { user, sent } = setup('/commitments/income/inc-a', {
      'GET /api/v1/expected-income-days': () => days(day),
      ['PUT ' + DAY + '/arrivals/t9']: () => ok((day = incomeDay({ arrivals: [arrival({ state: 'rejected', origin: 'user', counts: false })], version: 8 }))),
    })
    expect((await screen.findAllByText(/Linked by Ledger|linked it/i)).length).toBeGreaterThan(0)
    await user.click(screen.getByRole('button', { name: 'Undo the link: HARBOUR COLLEGE, 2027-01-15' }))
    await waitFor(() => expect(sent()).toEqual([['PUT', 'expected-incomes/inc-a/days/2027-01-15/arrivals/t9', { state: 'rejected' }, '"7"']]))
  })

  it('takes a salary in two parts: each answer names the version the one before it left', async () => {
    const asked = incomeDay({ questions: [question('t1', '500.00'), question('t2', '600.00')] })
    const { user, sent } = setup('/commitments/income/inc-a', {
      'GET /api/v1/expected-income-days': days(asked),
      ['PUT ' + DAY + '/arrivals/t1']: ok(incomeDay({ version: 1 })),
      ['PUT ' + DAY + '/arrivals/t2']: ok(incomeDay({ version: 2 })),
    })
    expect(await screen.findByText('2 payments may be Salary A')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Choose the payment' }))
    const sheet = within(await screen.findByRole('dialog'))
    for (const box of sheet.getAllByRole('checkbox').slice(0, 2)) await user.click(box)
    await user.click(sheet.getByRole('button', { name: 'Link these payments' }))
    // Nothing was stored about the day yet, so the first answer has no version to match.
    await waitFor(() => expect(sent().map(([, path, body, match]) => [(path as string).slice(-2), body, match])).toEqual([['t1', { state: 'confirmed' }, undefined], ['t2', { state: 'confirmed' }, '"1"']]))
  })

  it('says what is still to come of an income in parts, and closes the day when that was all', async () => {
    const part = incomeDay({ arrived: eur('900.00'), remaining: eur('200.00'), difference: eur('-200.00'), arrivals: [arrival({ amount: eur('900.00') })], version: 3 })
    const { user, sent } = setup('/commitments/income/inc-a', { 'GET /api/v1/expected-income-days': days(part), ['PUT ' + DAY + '/decision']: ok(incomeDay({ version: 4 })) })
    const card = within(await screen.findByTestId('income-pressing'))
    expect(card.getByRole('heading')).toHaveTextContent(/January came in part, 200\.00.* is still to come/)
    await user.click(card.getByRole('button', { name: /That is all|was all/ }))
    await waitFor(() => expect(sent()[0]).toEqual(['PUT', 'expected-incomes/inc-a/days/2027-01-15/decision', { decision: 'complete' }, '"3"']))
  })

  it('says how a complete day differs from the usual amount', async () => {
    setup('/commitments/income/inc-a', { 'GET /api/v1/expected-income-days': days(incomeDay({ state: 'arrived', arrived: eur('1150.00'), remaining: eur('0.00'), difference: eur('50.00'), arrivals: [arrival({ amount: eur('1150.00') })], version: 3 })) })
    expect(within(await screen.findByTestId('income-pressing')).getByRole('heading')).toHaveTextContent(/January came with 50\.00.* more than usual/)
  })

  it('does not call an income late that the bank was not read for', async () => {
    setup('/commitments/income/inc-a', { 'GET /api/v1/expected-income-days': days(incomeDay({ scheduled_date: '2027-01-04', expected_date: '2027-01-04', state: 'not_checked' })) })
    expect(within(await screen.findByTestId('income-pressing')).getByRole('heading')).toHaveTextContent('Not checked since it was due')
    expect(document.body.textContent).not.toMatch(/days? late/)
  })
})

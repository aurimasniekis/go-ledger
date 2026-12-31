import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { admin, fail, installApi, none, ok, renderApp, signedIn, type Handler } from '@/test/fake-api'
import { estimate, eur, income, INCOME_GRANTS, incomeDay, TODAY } from '@/features/estimate/fixtures'
import type { IncomeOffer, IncomeSplit } from './types'

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false
})
afterEach(() => vi.unstubAllGlobals())

const page = (items: unknown[]) => ok({ items, next_cursor: null })
const the15th = { kind: 'day_of_month', every: 1, day: 15, weekend: 'before' } as const
const lastDay = { kind: 'last_working_day', every: 1, day: null, weekend: 'same' } as const
const { schedule: _, ...terms } = income({ id: 'split-1', name: 'Salary C', amount: eur('2500.00') })
void _
const split = (over: Partial<IncomeSplit> = {}): IncomeSplit => ({
  ...terms,
  parts: [
    { income_id: 'part-1', share: 'percent', amount: eur('1000.00'), percent: '40', schedule: the15th, next: { income_id: 'part-1', scheduled_date: '2027-01-15', expected_date: '2027-01-15' } },
    { income_id: 'part-2', share: 'rest', amount: eur('1500.00'), percent: null, schedule: lastDay, next: { income_id: 'part-2', scheduled_date: '2027-01-29', expected_date: '2027-01-29' } },
  ],
  former_income_ids: [],
  ...over,
})
const part = (n: 1 | 2) => income({ id: 'part-' + n, name: 'Salary C', amount: split().parts[n - 1]!.amount, schedule: split().parts[n - 1]!.schedule, split: { id: 'split-1', part: n, parts: 2 } })
const day = (n: 1 | 2, over = {}) => incomeDay({ income_id: 'part-' + n, name: 'Salary C', amount: split().parts[n - 1]!.amount, split: { id: 'split-1', part: n, parts: 2 }, ...over })

function setup(path: string, over: Record<string, Handler> = {}) {
  const calls = installApi({
    ...signedIn(),
    'GET /api/v1/me': ok({ ...admin(INCOME_GRANTS), reporting: { timezone: 'UTC', currency: 'EUR', today: TODAY } }),
    'GET /api/v1/expected-incomes': page([income(), part(1), part(2)]),
    'GET /api/v1/expected-incomes/part-1': ok(part(1)),
    'GET /api/v1/expected-income-splits': page([split()]),
    'GET /api/v1/expected-income-splits/split-1': ok(split()),
    'POST /api/v1/expected-income-splits/amounts': ok({ amounts: [eur('1000.00'), eur('1500.00')] }),
    'GET /api/v1/expected-income-days': ok({ as_of: TODAY, from: '2027-01-01', to: '2027-01-31', items: [incomeDay(), day(1), day(2, { scheduled_date: '2027-01-29', expected_date: '2027-01-29' })] }),
    'GET /api/v1/expected-income-offers': ok({ items: [] }),
    'GET /api/v1/estimate': ok(estimate()),
    'GET /api/v1/transactions': page([]),
    'GET /api/v1/bank-accounts': page([]),
    'GET /api/v1/alert-kinds': ok({ items: [] }),
    ...over,
  })
  renderApp(path)
  const sent = () => calls.filter((c) => c.method !== 'GET' && !c.path.endsWith('/amounts')).map((c) => [c.method, c.path.replace('/api/v1/', ''), c.body, c.headers['If-Match']])
  return { calls, user: userEvent.setup(), sent }
}
const inPart = async (name: string) => within(await screen.findByRole('group', { name }))

describe('a salary paid in parts', () => {
  it('is one line of the list, and its parts are not lines of their own', async () => {
    setup('/commitments/income')
    const list = within(await screen.findByTestId('income-list'))
    expect(list.getAllByRole('listitem')).toHaveLength(2)
    expect(list.getByRole('link', { name: 'Salary C' })).toHaveAttribute('href', '/commitments/income/part-1')
    expect(list.getAllByText('Monthly, in 2 parts: the 15th and the last working day').length).toBeGreaterThan(0)
  })

  it('is added with the whole, a percentage and the rest, whose amounts the server works out', async () => {
    const { user, calls, sent } = setup('/commitments/income/new', { 'POST /api/v1/expected-income-splits': ok(split(), 201) })
    await user.type(await screen.findByLabelText('Name'), 'Salary C')
    await user.click(screen.getByRole('button', { name: 'In parts' }))
    await user.type(screen.getByLabelText('Whole salary of a month'), '2500.00')
    await user.type(screen.getByLabelText('First time'), '2027-01-11')
    const one = await inPart('Part 1')
    expect(one.getByRole('checkbox', { name: 'If that is not a working day, the last working day before' })).toBeChecked()
    await user.type(one.getByLabelText('Day'), '15')
    await user.type(one.getByLabelText('Percent'), '40')
    const rest = await inPart('The rest')
    expect(rest.queryByLabelText('Percent')).toBeNull()
    expect(await rest.findByText('1500.00 Euro', { normalizer: (s) => s.replace(/(\d)\s(?=\d)/g, '$1') })).toBeInTheDocument()
    // The form asks; it never works an amount out, and it sends none for a percentage or the rest.
    expect(calls.filter((c) => c.path.endsWith('/amounts')).at(-1)!.body).toEqual({ amount: eur('2500.00'), parts: [{ share: 'percent', percent: '40' }, { share: 'rest' }] })
    expect(within(await screen.findByTestId('next-times')).getAllByRole('listitem')).toHaveLength(4)
    await user.click(screen.getByRole('button', { name: 'Save expected income' }))
    await waitFor(() => expect(sent()).toHaveLength(1))
    expect(sent()[0]!.slice(0, 2)).toEqual(['POST', 'expected-income-splits'])
    expect(sent()[0]![2]).toMatchObject({ name: 'Salary C', amount: eur('2500.00'), parts: [{ share: 'percent', percent: '40', schedule: the15th }, { share: 'rest', schedule: lastDay }] })
    expect(sent()[0]![2]).not.toHaveProperty('schedule')
  })

  it('takes two to four parts, the last always the rest', async () => {
    const { user } = setup('/commitments/income/new')
    await user.click(await screen.findByRole('button', { name: 'In parts' }))
    expect(screen.queryByRole('button', { name: /^Remove part/ })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Add a part' }))
    await user.click(screen.getByRole('button', { name: 'Add a part' }))
    expect(within(screen.getByTestId('split-parts')).getAllByRole('group', { name: /^(Part \d|The rest)$/ }).map((g) => g.textContent!.slice(0, 6))).toEqual(['Part 1', 'Part 2', 'Part 3', 'The re'])
    expect(screen.getByRole('button', { name: 'Add a part' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Remove part 2' }))
    expect(screen.queryByRole('group', { name: 'Part 3' })).toBeNull()
  })

  it('says why parts are refused, and at which part, and keeps the entries', async () => {
    const { user } = setup('/commitments/income/new', {
      'POST /api/v1/expected-income-splits/amounts': fail(422, 'validation_failed', 'Nothing is left for the rest.'),
      'POST /api/v1/expected-income-splits': fail(422, 'validation_failed', 'Not accepted.', { errors: [{ field: 'parts[0].percent', message: 'Too much.' }] }),
    })
    await user.type(await screen.findByLabelText('Name'), 'Salary C')
    await user.click(screen.getByRole('button', { name: 'In parts' }))
    await user.click(screen.getByRole('button', { name: 'Save expected income' }))
    const one = await inPart('Part 1')
    expect(one.getByText('Enter a day from 1 to 31.')).toBeInTheDocument()
    expect(one.getByText(/^Enter a percentage above 0/)).toBeInTheDocument()
    await user.type(screen.getByLabelText('Whole salary of a month'), '2500.00')
    await user.type(screen.getByLabelText('First time'), '2027-01-11')
    await user.type(one.getByLabelText('Day'), '31')
    await user.type(one.getByLabelText('Percent'), '99')
    expect(await screen.findByText('Nothing is left for the rest.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save expected income' }))
    expect(await screen.findByText('Two parts cannot come on the same day.')).toBeInTheDocument()
    await user.clear(one.getByLabelText('Day'))
    await user.type(one.getByLabelText('Day'), '15')
    await user.click(screen.getByRole('button', { name: 'Save expected income' }))
    expect(await one.findByText('Too much.')).toBeInTheDocument()
    expect(one.getByLabelText('Percent')).toHaveValue('99')
  })

  it('opens under any part: the whole, its parts and every time of each', async () => {
    setup('/commitments/income/part-1')
    expect(await screen.findByRole('heading', { level: 1, name: 'Salary C' })).toBeInTheDocument()
    expect(within(await screen.findByTestId('income-parts')).getAllByRole('listitem')).toHaveLength(2)
    expect(screen.getByText(/40 % of the whole/)).toBeInTheDocument()
    expect(await screen.findByText(/part 1 of 2/)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Alerts' })).toBeNull()
  })

  it('shows the two alerts of income once the server has them, and no card before that', async () => {
    const kind = (k: string, title: string, unit: string, value: number, enabled: boolean) => ({ kind: k, group: 'commitments', title, raised: title, template: title, cleared: '', unit, value, amount: null, currency: null, enabled, pulse: false, available: true, last_checked_at: null, next_check_at: null, open: 0 })
    setup('/commitments/income/part-1', { 'GET /api/v1/alert-kinds': ok({ items: [kind('income_late', 'Salary is late', 'days', 3, true), kind('income_different', 'Income differs', 'percent', 10, false)] }) })
    expect(await screen.findByText('Salary is late')).toBeInTheDocument()
    expect(screen.getByText('more than 3 days')).toBeInTheDocument()
    expect(screen.getByText('more than 10 %')).toBeInTheDocument()
  })

  it('is changed as one: the whole list of parts goes with their ids, and nothing else', async () => {
    const { user, sent } = setup('/commitments/income/part-1', { 'PATCH /api/v1/expected-income-splits/split-1': ok(split({ version: 2 })) })
    await user.click(await screen.findByRole('button', { name: 'Change' }))
    const one = await inPart('Part 1')
    await user.clear(one.getByLabelText('Percent'))
    await user.type(one.getByLabelText('Percent'), '45')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(sent()).toHaveLength(1))
    expect(sent()[0]).toEqual(['PATCH', 'expected-income-splits/split-1', { parts: [{ income_id: 'part-1', share: 'percent', percent: '45', schedule: the15th }, { income_id: 'part-2', share: 'rest', schedule: lastDay }] }, '"' + split().version + '"'])
  })

  it('is deleted as one', async () => {
    const { user, sent } = setup('/commitments/income/part-1', { 'DELETE /api/v1/expected-income-splits/split-1': none() })
    await screen.findByRole('heading', { level: 1, name: 'Salary C' })
    await user.click(document.getElementById('income-more')!)
    await user.click(await screen.findByRole('menuitem', { name: 'Delete…' }))
    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(sent().map((s) => s.slice(0, 2))).toEqual([['DELETE', 'expected-income-splits/split-1']]))
  })

  it('is offered as one, with the parts found', async () => {
    const offer: IncomeOffer = {
      key: 'k2', payer_name: 'Harbour College', account: null, next_date: '2027-01-15', draft: null,
      payments: [['2026-10-15', '1000.00'], ['2026-10-30', '1500.00'], ['2026-11-13', '1000.00'], ['2026-11-30', '1500.00']].map(([date, amount], n) => ({ transaction_id: 't' + n, date: date!, amount: eur(amount!) })),
      split_draft: { name: 'Harbour College', amount: eur('2500.00'), amount_kind: 'exact', account_id: 'acc-1', start_date: '2027-01-15', end_date: null, payer_key: 'harbour college', starts_stretch: true, notes: null, parts: [{ income_id: null, share: 'amount', amount: eur('1000.00'), percent: null, schedule: the15th }, { income_id: null, share: 'rest', amount: null, percent: null, schedule: lastDay }] },
    }
    const { user } = setup('/commitments/income', { 'GET /api/v1/expected-income-offers': ok({ items: [offer] }) })
    expect(await screen.findByRole('heading', { name: /^Harbour College pays you .* each month, in 2 parts$/ })).toBeInTheDocument()
    expect(screen.getByTestId('offer-parts')).toHaveTextContent(/on the 15th and the rest on the last working day\./)
    await user.click(screen.getByRole('link', { name: 'Check and add Harbour College' }))
    expect((await inPart('Part 1')).getByLabelText('Amount in EUR')).toHaveValue('1000.00')
  })

  it('is added beside a single income, which the person ends: both actions are offered where that is changed', async () => {
    const { user } = setup('/commitments/income/inc-a', { 'GET /api/v1/expected-incomes/inc-a': ok(income()) })
    await user.click(await screen.findByRole('button', { name: 'Change' }))
    expect(screen.queryByRole('button', { name: 'In parts' })).toBeNull()
    expect(screen.getByRole('button', { name: 'End this one…' })).toBeInTheDocument()
    await user.click(screen.getByRole('link', { name: 'Add it in parts' }))
    expect(await screen.findByLabelText('Whole salary of a month')).toHaveValue('1100.00')
    expect(screen.getByRole('note')).toHaveTextContent('otherwise both count')
  })
})

import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { admin, installApi, ok, renderApp, signedIn, type Handler } from '@/test/fake-api'
import { homeAttention } from '@/features/home/fixtures'
import { afterB, estimate, estimateIncome, estimateMonth, estimateOutlook, eur, INCOME_GRANTS, incomeDay, incomeRoutes, lowestToday, NOTICE, outlookItems, salaryB, TODAY } from './fixtures'

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

const none = ok({ items: [], next_cursor: null })
const open = (path: string, over: Record<string, Handler> = {}) => {
  installApi({
    ...signedIn(),
    'GET /api/v1/me': ok({ ...admin(INCOME_GRANTS), reporting: { timezone: 'UTC', currency: 'EUR', today: TODAY } }),
    'GET /api/v1/outlook': ok(estimateOutlook()),
    'GET /api/v1/outlook/items': ok(outlookItems()),
    'GET /api/v1/estimate': ok(estimate()),
    'GET /api/v1/occurrences/summary': ok(estimateMonth()),
    'GET /api/v1/occurrences': none,
    'GET /api/v1/attention': ok({ ...homeAttention(), income_questions: 2 }),
    'GET /api/v1/bank-connections': none,
    'GET /api/v1/bank-accounts': none,
    'GET /api/v1/transactions': none,
    'GET /api/v1/payment-matches': none,
    ...incomeRoutes(),
    ...over,
  })
  renderApp(path)
}
/** The figures after the payments of each stretch, as the page shows them. */
const AFTER = [/520\.00/, /735\.00/, /1.970\.00/]

describe('one estimate, three pages', () => {
  it('Outlook', async () => {
    open('/outlook')
    const page = await screen.findByTestId('sum-afterwards')
    expect(page).toHaveTextContent(/1.970\.00/)
    const cards = screen.getAllByTestId('stretch')
    expect(cards.map((x) => within(x).getByRole('heading').textContent)).toEqual(['Until Salary A', 'From Salary A', 'From Salary B'])
    for (const [n, card] of cards.entries()) expect(card).toHaveTextContent(AFTER[n]!)
  })

  it('Monthly view', async () => {
    open('/month?month=2027-01')
    const groups = await screen.findByTestId('month-salaries')
    const text = groups.textContent!
    for (const [n, name] of ['Until Salary A', 'From Salary A', 'From Salary B'].entries()) {
      expect(text).toContain(name)
      expect(text).toMatch(AFTER[n]!)
    }
    // A stretch that is over says nothing about where the bank stood.
    expect(within(groups).queryByText(/In the bank on 10 Jan/)).toBeNull()
  })

  it('Home', async () => {
    open('/')
    const rows = within(await screen.findByTestId('home-stretches')).getAllByRole('listitem')
    expect(rows).toHaveLength(3)
    for (const [n, row] of rows.entries()) expect(row).toHaveTextContent(AFTER[n]!)
    expect(screen.getByTestId('home-estimate-end')).toHaveTextContent(/1.970\.00/)
    expect(screen.getByTestId('home-estimate-lowest')).toHaveTextContent(/520\.00/)
    expect(within(screen.getByTestId('home-next-income')).getAllByRole('listitem').map((x) => within(x).getByRole('link').textContent)).toEqual(['Salary A', 'Salary B'])
    expect(screen.getAllByText(NOTICE)).toHaveLength(1)
  })
})

describe('once a salary has come, its days carry its name on every page', () => {
  const NAME = 'From Salary B, 29 Dec'
  const UNTIL = 'until Salary A, 15 Jan'
  it('Outlook', async () => {
    open('/outlook', afterB())
    const card = (await screen.findByRole('heading', { name: NAME })).closest('[data-testid="stretch"]')!
    expect(card).toHaveTextContent(UNTIL)
    expect(card).toHaveTextContent(/520\.00/)
    expect(screen.getAllByTestId('stretch').map((x) => within(x).getByRole('heading').textContent)).toEqual([NAME, 'From Salary A', 'From Salary B'])
  })
  it('Monthly view', async () => {
    open('/month?month=2027-01', afterB())
    const group = (await screen.findByRole('heading', { name: NAME })).closest('[data-testid="salary-group"]')!
    expect(group).toHaveTextContent(UNTIL)
    expect(group).toHaveTextContent(/520\.00/)
  })
  it('Home', async () => {
    open('/', afterB())
    await waitFor(() => expect(within(screen.getByTestId('home-stretches')).getAllByRole('listitem')[0]).toHaveTextContent(NAME + ' ' + UNTIL))
  })
})

describe('the month’s income', () => {
  it('names the payments of another month that a stretch counts', async () => {
    const m = estimateMonth()
    open('/month?month=2027-01', { 'GET /api/v1/occurrences/summary': ok({ ...m, items: m.items.filter((i) => i.id !== 'o-phone') }) })
    const line = await screen.findByTestId('other-months')
    await waitFor(() => expect(line).toHaveTextContent(/^Also counted here, from another month: Phone, due 8 Jan, overdue, 30\.00 EUR.*\. See the Outlook$/))
    expect(line.closest('[data-testid="salary-group"]')).toHaveTextContent('Until Salary A')
    expect(screen.getAllByTestId('other-months')).toHaveLength(1)
  })

  it('stands apart from the commitment totals, with what is late or not checked only when there is any', async () => {
    open('/month?month=2027-01')
    expect(await screen.findByTestId('income-expected')).toHaveTextContent(/2.500\.00/)
    expect(screen.getByTestId('income-to-come')).toHaveTextContent(/2.500\.00/)
    expect(screen.queryByTestId('income-late')).toBeNull()
    expect(screen.queryByTestId('income-not-checked')).toBeNull()
    expect(screen.getByText('Kept apart from the commitment totals.')).toBeInTheDocument()
  })

  it('shows late income and says whether the estimate still counts it', async () => {
    const m = estimateMonth()
    const c = m.income!.currencies[0]!
    open('/month?month=2027-01', {
      'GET /api/v1/occurrences/summary': ok(estimateMonth({ days: [incomeDay({ scheduled_date: '2027-01-05', expected_date: '2027-01-05', state: 'late', days_late: 6 }), m.income!.days[1]!], currencies: [{ ...c, to_come: eur('1400.00'), late: eur('1100.00') }] })),
      'GET /api/v1/estimate': ok(estimate({ incomes: [estimateIncome({ scheduled_date: '2027-01-05', expected_date: '2027-01-05', not_counted: 'late', counts_on: null, counted: eur('0.00') }), salaryB] })),
    })
    expect(await screen.findByTestId('income-late')).toHaveTextContent(/1.100\.00/)
    expect(await screen.findByText('Late, not counted in the estimate.')).toBeInTheDocument()
    expect(screen.getByText('6 days late')).toBeInTheDocument()
  })

  it('groups by salary first and by status on request', async () => {
    open('/month?month=2027-01')
    await screen.findByTestId('month-salaries')
    await userEvent.click(screen.getByRole('button', { name: 'By status' }))
    await waitFor(() => expect(screen.queryByTestId('month-salaries')).toBeNull())
    expect(screen.getByRole('link', { name: 'Rent' })).toBeInTheDocument()
  })

  it('is not there without a recorded income: the month reads as before', async () => {
    open('/month?month=2027-01', { 'GET /api/v1/occurrences/summary': ok({ ...estimateMonth(), income: undefined }) })
    expect(await screen.findByRole('link', { name: 'Rent' })).toBeInTheDocument()
    expect(screen.queryByTestId('income-expected')).toBeNull()
    expect(screen.queryByRole('button', { name: 'By salary' })).toBeNull()
  })
})

describe('Home without an estimate', () => {
  it('is what it was when no income is recorded', async () => {
    open('/', { 'GET /api/v1/estimate': ok(estimate({}, { currencies: [] })) })
    expect(await screen.findByText(/Outlook/, { selector: 'h2' })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('How it goes on')).toBeNull())
    expect(screen.queryByTestId('home-stretches')).toBeNull()
  })
  it('says that today is lowest before the income of today comes', async () => {
    open('/', { 'GET /api/v1/estimate': ok(lowestToday(['Workshops'])) })
    const card = await screen.findByTestId('home-estimate')
    expect(card).toHaveTextContent('Lowest, today')
    expect(card).toHaveTextContent('before Workshops comes')
    expect(screen.getByTestId('home-estimate-lowest')).toHaveTextContent('640.00 EUR')
  })
  it('says so when it does not load', async () => {
    open('/', { 'GET /api/v1/estimate': { status: 400, json: { code: 'invalid', message: 'boom', request_id: 'r' } } })
    expect((await screen.findAllByText('Estimate not loaded')).length).toBeGreaterThan(0)
  })
})

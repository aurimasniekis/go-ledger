import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { ALL_GRANTS, installApi, ok, renderApp, signedIn, type Handler, type Req } from '@/test/fake-api'
import { def } from '@/features/organisation/fixtures'
import { commitment } from '@/features/commitments/fixtures'

afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

const id = (end: string) => '01JD3Y4C8V9M2Q7W5R6T0XZ' + end
const CAT = id('C01')
const SHOP = id('M01')
const TAG = id('A01')
const money = (amount: string, currency = 'EUR') => ({ amount, currency })
const look = (i: string, name: string) => ({ id: i, name, color: 'green', icon: null })

function line(of: Record<string, unknown>, out: string, count: number, currency: string, back = '0') {
  const amounts = { money_out: money(out, currency), money_back: money(back, currency), count, payments: count, average: money(out, currency) }
  return { ...of, ...amounts, parent_id: null, months: [], usual: null, change: null }
}

/** Food: EUR with a merchant and a label, USD with its own merchant and no label. */
function spending(req: Req) {
  const by = req.query.get('group_by')
  const month = req.query.get('to')!
  const cur = (currency: string, lines: unknown[], out: string, back: string) => ({
    ...line({}, out, 3, currency, back),
    currency,
    lines,
    months: [{ ...line({}, out, 3, currency), month }],
    uncategorised: line({}, '0', 0, currency),
    set_apart: [],
    possible_own_transfers: 0,
  })
  const eur = by === 'merchant' ? [line({ merchant: look(SHOP, 'Greenbasket') }, '41.21', 3, 'EUR')] : by === 'label' ? [line({ label: look(TAG, 'weekly shop') }, '41.21', 3, 'EUR')] : [line({ category: look(CAT, 'Food') }, '66.26', 3, 'EUR', '10.00')]
  const usd = by === 'merchant' ? [line({ merchant: look(id('M02'), 'Dollar Store') }, '20.00', 1, 'USD')] : by === 'label' ? [] : [line({ category: look(CAT, 'Food') }, '20.00', 1, 'USD')]
  return ok({
    from: req.query.get('from'),
    to: month,
    through: month + '-28',
    group_by: by,
    overlapping: by === 'label',
    currencies: [cur('EUR', eur, '66.26', '10.00'), cur('USD', usd, '20.00', '0')],
    coverage: { history_from: '2020-01-01', accounts: 1, stale_accounts: 0, accounts_with_short_history: 0 },
    notice: '',
  })
}

const budget = {
  id: id('B01'),
  category: look(CAT, 'Food'),
  label: null,
  currency: 'EUR',
  amounts: [],
  month: '2026-11',
  amount: money('90.00'),
  standing: { used: money('56.26'), left: money('33.74'), state: 'ok', days_passed: 30, days: 30 },
  average_used: null,
  version: 1,
}

function routes(over: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    ...signedIn(undefined, ALL_GRANTS),
    'GET /api/v1/spending': spending,
    'GET /api/v1/budgets': ok({ month: '2026-11', items: [budget], next_cursor: null, totals: [], notice: '' }),
    'GET /api/v1/categories': ok({ items: [{ ...def('category', 'C01', 'Food'), id: CAT }], next_cursor: null }),
    'GET /api/v1/labels': ok({ items: [], next_cursor: null }),
    'GET /api/v1/buckets': ok({ items: [], next_cursor: null }),
    'GET /api/v1/transactions': ok({ items: [], next_cursor: null }),
    ...over,
  }
}

const section = async (name: string) => (await screen.findByRole('heading', { name })).closest('section') as HTMLElement

describe('the side lists of a group page', () => {
  it('show the currency of the page, and say so when it has none', async () => {
    installApi(routes())
    renderApp(`/spending/category/${CAT}?month=2026-11&currency=USD`)
    const where = await section('Where')
    await waitFor(() => expect(where).toHaveTextContent('Dollar Store'))
    expect(where).not.toHaveTextContent('Greenbasket')
    expect(await section('With which labels')).toHaveTextContent('None of these payments carries a label.')
  })

  // The month ends of 28, 29, 30 and 31 days, in both currencies.
  it.each([
    ['2026-02', '28', 'EUR', 'Greenbasket'],
    ['2024-02', '29', 'USD', 'Dollar Store'],
    ['2026-09', '30', 'EUR', 'Greenbasket'],
    ['2026-10', '31', 'USD', 'Dollar Store'],
  ])('open a line within the group (%s, to the %s, %s)', async (month, last, currency, shop) => {
    const user = userEvent.setup()
    const calls = installApi(routes())
    renderApp(`/spending/category/${CAT}?month=${month}&currency=${currency}`)
    await user.click(await within(await section('Where')).findByRole('link', { name: shop }))
    const shopId = shop === 'Greenbasket' ? SHOP : id('M02')
    await waitFor(() => expect(screen.getByTestId('narrowed')).toHaveTextContent('Only the payments in Food.'))
    await waitFor(() => {
      const list = calls.filter((c) => c.path === '/api/v1/transactions' && c.query.get('merchant_id') === shopId).at(-1)
      expect(Object.fromEntries(list?.query ?? [])).toMatchObject({ merchant_id: shopId, category_id: CAT, currency, set_apart: 'false', counted: 'true', 'date[lte]': `${month}-${last}` })
    })
    // The figures of the opened page are asked for with the same narrowing.
    expect(calls.some((c) => c.path === '/api/v1/spending' && c.query.get('merchant_id') === shopId && c.query.get('category_id') === CAT)).toBe(true)
    // A budget is for the whole group, and this page shows a part.
    expect(screen.queryByRole('heading', { name: 'Budget' })).toBeNull()
  })
})

describe('what a page says about its figures', () => {
  it('names money back beside the total', async () => {
    installApi(routes())
    renderApp(`/spending/category/${CAT}?month=2026-11`)
    expect((await screen.findAllByTestId('came-back'))[0]).toHaveTextContent('10.00 EUR came back')
  })

  it("says a budget's used amount on the organisation page, with what came back", async () => {
    installApi(routes())
    renderApp('/organisation')
    const note = await screen.findByTestId('spending-note')
    await waitFor(() => expect(note).toHaveTextContent('56.26 EUR of 90.00 this month'))
    expect(note).not.toHaveTextContent('66.26')
    expect(note).toHaveTextContent('10.00 EUR came back')
  })

  it('says how much was left out as own transfers, by whom, and links to those payments', async () => {
    const left = (out: string, ai: string) => ({ money_out: money(out), money_back: money('0'), count: 1, by_assistant: { money_out: money(ai), money_back: money('0'), count: 1 } })
    installApi(
      routes({
        'GET /api/v1/spending': (req) => {
          const res = spending(req)
          const body = res.json as { currencies: Record<string, unknown>[] }
          body.currencies = body.currencies.map((c) => ({ ...c, own_transfers_left_out: left('500.00', '500.00') }))
          return res
        },
      }),
    )
    renderApp('/spending?month=2026-11')
    const note = await screen.findByTestId('left-out')
    expect(note).toHaveTextContent('500.00 EUR moved between your own accounts is left out, by the assistant.')
    expect(within(note).getByRole('link', { name: 'See them' })).toHaveAttribute('href', '/transactions?transfer=left_out&from=2026-11-01&to=2026-11-28')
  })

  it('says that moves between own accounts are left out', async () => {
    installApi(routes())
    renderApp('/spending/by?month=2026-11')
    expect(await screen.findByText(/Money moved between your own accounts is left out/)).toBeInTheDocument()
  })
})

describe('a contract', () => {
  const payment = (number: number, month: string, status: string, outstanding = '312.00') => ({
    occurrence_id: null,
    month,
    date: month + '-05',
    amount: money('312.00'),
    number,
    status,
    outstanding: money(outstanding),
  })
  const payments = [
    payment(1, '2026-08', 'paid', '0.00'),
    payment(2, '2026-09', 'paid_before', '0.00'),
    payment(3, '2026-10', 'open'),
    payment(4, '2026-11', 'open', '12.00'),
    payment(5, '2026-12', 'to_come'),
    payment(6, '2027-12', 'to_come'),
  ]
  const figures = {
    paid: money('924.00'),
    left: money('948.00'),
    calculated_total: null,
    difference: null,
    progress_permille: 490,
    paid_count: 2,
    count: 6,
    months_left: 13,
    days_left: 0,
    unrecorded: 1,
    marked_without_amount: 0,
    other_currency: 0,
    payments,
    next: payments[4],
  }
  const car = commitment({ id: 'c-car', name: 'Car', start_date: '2026-08-05', end_date: '2027-12-31' })

  it('shows each of the four statuses, the last payment and a closing payment on top', async () => {
    installApi(
      routes({
        'GET /api/v1/commitments/c-car': ok(car),
        'GET /api/v1/commitments/c-car/contract': ok({ commitment_id: 'c-car', kind: 'lease', signed_on: null, paid_before_count: null, total: null, deposit: null, final: money('1000.00'), paid_before: null, version: 1, figures }),
      }),
    )
    renderApp('/commitments/c-car/contract')
    const calendar = await section('Every payment')
    const cell = (n: number) => calendar.querySelector(`[title^="Payment ${n},"]`) as HTMLElement
    for (const [n, word, mark] of [
      [1, 'Paid', ''],
      [2, 'Paid before Ledger', ''],
      [3, 'No record', '3 !'],
      [4, 'Partly paid', '4 !'],
      [5, 'Next', '5'],
      [6, 'To come', '6'],
    ] as const) {
      expect(cell(n).title).toMatch(new RegExp(`: ${word}$`))
      expect(cell(n).querySelector('[aria-hidden]')!.textContent).toBe(mark)
      expect(cell(n)).toHaveTextContent(`Payment ${n}: ${word}`)
    }
    for (const n of [1, 2]) expect(cell(n).querySelector('svg')).not.toBeNull()
    expect((await section('When it ends')).textContent).toContain('The last payment is on 2027-12-05.')
    expect(await section('When it ends')).toHaveTextContent('comes on top of what is still to pay')
    expect(screen.getByText(/^last payment/)).toHaveTextContent('last payment 2027-12-05')
  })
})

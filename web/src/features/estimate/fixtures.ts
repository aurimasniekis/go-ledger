// Invented example of the estimate (as of 2027-01-11, two salaries), shaped like GET /estimate and GET /outlook/items.
import type { IncomeDay, ExpectedIncome } from '@/features/income/types'
import { homeOutlook } from '@/features/home/fixtures'
import { item, payment as payState, summary } from '@/features/month/fixtures'
import type { MonthSummary } from '@/features/month/types'
import type { Outlook, OutlookCurrency } from '@/features/outlook/types'
import type { Estimate, EstimateCurrency, EstimateIncome, EstimatePayment, Money, MonthIncome, OutlookItem, OutlookItems, Stretch } from './types'

export const TODAY = '2027-01-11'
export const NOTICE = 'An estimate from recorded income and commitments. Everyday spending is not in it, and it is not money that is safe to spend.'
export const INCOME_GRANTS = ['commitments:read', 'commitments:write', 'connections:read', 'banking:read', 'income:read', 'income:write', 'settings:read', 'rates:read']
export const eur = (amount: string): Money => ({ amount, currency: 'EUR' })
const everyday = { id: 'acc-1', name: 'Everyday', institution: 'Example Bank' }

/** [id, name, due date, amount, state] */
const DUE = [
  ['phone', 'Phone', '2027-01-08', '30.00', 'overdue'],
  ['power', 'Electricity', '2027-01-13', '90.00', 'upcoming'],
  ['rent', 'Rent', '2027-01-18', '850.00', 'upcoming'],
  ['net', 'Broadband', '2027-01-25', '35.00', 'upcoming'],
  ['gym', 'Gym', '2027-01-30', '45.00', 'upcoming'],
  ['cover', 'Insurance', '2027-01-31', '120.00', 'upcoming'],
] as const
export const payment = (id: string, over: Partial<EstimatePayment> = {}): EstimatePayment => {
  const [, name, due, amount, state] = DUE.find(([k]) => k === id)!
  return {
    occurrence_id: 'o-' + id, commitment_id: 'c-' + id, name, state, due_date: due, planned_date: null, date: state === 'overdue' ? TODAY : due, amount: eur(amount), planned_fees: eur('0.00'),
    placed_by: state === 'overdue' ? 'overdue' : 'due_date', paid_from: null, salary_date: null, payment_waits: false, ...over,
  }
}
const starts = (id: string, name: string, date: string) => ({ income_id: id, name, scheduled_date: date, date, name_with_date: false })
const stretch = (from: string, to: string, income: string, payments: string, after: string, low: string, items: string[], over: Partial<Stretch> = {}): Stretch => ({
  from, to, starts_with: [], income: eur(income), payments: eur(payments), booked_ahead_in: eur('0.00'), booked_ahead_out: eur('0.00'), after_payments: eur(after), in_bank: null, lowest: { date: low, amount: eur(after), about: false }, about: false, items: items.map((i) => payment(i)), ...over,
})
export const estimateIncome = (over: Partial<EstimateIncome> = {}): EstimateIncome => ({
  income_id: 'inc-a', name: 'Salary A', scheduled_date: '2027-01-15', expected_date: '2027-01-15', amount: eur('1100.00'), amount_kind: 'exact', arrived: eur('0.00'), in_question: eur('0.00'),
  counted: eur('1100.00'), counts_on: '2027-01-15', not_counted: null, checked_at: '2027-01-11T06:30:00Z', account_id: everyday.id, account: everyday, ...over,
})
export const salaryB = estimateIncome({ income_id: 'inc-b', name: 'Salary B', scheduled_date: '2027-01-29', expected_date: '2027-01-29', amount: eur('1400.00'), amount_kind: 'about', counted: eur('1400.00'), counts_on: '2027-01-29' })
const day = (date: string, income: string, payments: string, end: string, about = false) => ({ date, income: eur(income), payments: eur(payments), booked_ahead_in: eur('0.00'), booked_ahead_out: eur('0.00'), end: eur(end), about })

export function estimateCurrency(over: Partial<EstimateCurrency> = {}): EstimateCurrency {
  return {
    currency: 'EUR',
    standing: {
      balance: eur('640.00'), balance_from: TODAY, balance_to: TODAY, booked_in: eur('0.00'), booked_out: eur('0.00'), recorded_payments: eur('0.00'), start: eur('640.00'),
      end: { date: '2027-01-31', amount: eur('1970.00'), about: true }, lowest: { date: '2027-01-13', amount: eur('520.00'), about: false }, payments_first: null, stale: false,
    },
    income: eur('2500.00'), payments: eur('1170.00'), booked_ahead_in: eur('0.00'), booked_ahead_out: eur('0.00'), about: true,
    days: [
      day(TODAY, '0.00', '30.00', '610.00'), day('2027-01-13', '0.00', '90.00', '520.00'), day('2027-01-15', '1100.00', '0.00', '1620.00'), day('2027-01-18', '0.00', '850.00', '770.00'),
      day('2027-01-25', '0.00', '35.00', '735.00'), day('2027-01-29', '1400.00', '0.00', '2135.00', true), day('2027-01-30', '0.00', '45.00', '2090.00', true), day('2027-01-31', '0.00', '120.00', '1970.00', true),
    ],
    stretches: [
      stretch(TODAY, '2027-01-14', '0.00', '120.00', '520.00', '2027-01-13', ['phone', 'power']),
      stretch('2027-01-15', '2027-01-28', '1100.00', '885.00', '735.00', '2027-01-25', ['rent', 'net'], { starts_with: [starts('inc-a', 'Salary A', '2027-01-15')] }),
      stretch('2027-01-29', '2027-01-31', '1400.00', '165.00', '1970.00', '2027-01-31', ['gym', 'cover'], { starts_with: [starts('inc-b', 'Salary B', '2027-01-29')], about: true }),
    ],
    incomes: [estimateIncome(), salaryB],
    planned_later: { total: eur('0.00'), items: [] },
    accounts: [{ ...everyday, purpose: 'day_to_day', balance: eur('640.00'), balance_date: TODAY, counted: true, not_counted_reason: null, state: 'fresh', checked_at: '2027-01-11T06:30:00Z' }],
    ...over,
  }
}
export const estimate = (over: Partial<EstimateCurrency> = {}, top: Partial<Estimate> = {}): Estimate => ({ as_of: TODAY, until: '2027-01-31', notice: NOTICE, balances_shown: true, currencies: [estimateCurrency(over)], converted: null, ...top })

/** Income counts today, and nothing later is lower than how today starts. */
export function lowestToday(names: string[]): Estimate {
  const c = estimateCurrency()
  c.standing!.lowest = { date: TODAY, amount: c.standing!.start, about: false }
  c.incomes = [...names.map((name, i) => estimateIncome({ income_id: 'inc-t' + i, name, scheduled_date: TODAY, expected_date: TODAY, counts_on: TODAY })), salaryB]
  return { ...estimate(), currencies: [c] }
}

const outlookItem = ([id, name, due, amount, state]: (typeof DUE)[number]): OutlookItem => ({
  occurrence_id: 'o-' + id, commitment_id: 'c-' + id, name, kind: 'service', due_date: due, state, planned_date: null, plan_missed: false, planned_fees: eur('0.00'), amount: eur(amount), paid: eur('0.00'), outstanding: eur(amount),
  payments: [], last_payments: [], last_account: null,
})
export const outlookItems = (): OutlookItems => ({
  as_of: TODAY, through: '2027-01', items: DUE.map(outlookItem),
  totals: [{ currency: 'EUR', state: 'overdue', count: 1, amount: eur('30.00') }, { currency: 'EUR', state: 'upcoming', count: 5, amount: eur('1140.00') }],
})
/** The outlook the example estimate goes with. */
export function estimateOutlook(over: Partial<OutlookCurrency> = {}): Outlook {
  const base = homeOutlook()
  return {
    ...base, as_of: TODAY, window: { from: null, through: '2027-01', truncated: false, not_recorded_count: 0 }, accounts: base.accounts.slice(0, 1),
    currencies: [{ ...base.currencies[0]!, still_due: eur('1170.00'), overdue: eur('30.00'), upcoming: eur('1140.00'), overdue_count: 1, balance: eur('640.00'), balance_less_still_due: eur('-530.00'), account_count: 1, balance_as_of: TODAY, overdue_months: [], ...over }],
  }
}

export const income = (over: Partial<ExpectedIncome> = {}): ExpectedIncome => ({
  id: 'inc-a', name: 'Salary A', amount: eur('1100.00'), amount_kind: 'exact', account_id: everyday.id, schedule: { kind: 'day_of_month', every: 1, day: 15, weekend: 'before' }, start_date: '2026-12-15', end_date: null,
  payer_key: 'harbourcollege', starts_stretch: true, notes: null, account: everyday, payer_name: 'Harbour College', next: { income_id: 'inc-a', scheduled_date: '2027-01-15', expected_date: '2027-01-15' },
  version: 4, created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z', ...over,
})
export const incomeDay = (over: Partial<IncomeDay> = {}): IncomeDay => ({
  income_id: 'inc-a', name: 'Salary A', scheduled_date: '2027-01-15', expected_date: '2027-01-15', amount: eur('1100.00'), amount_kind: 'exact', account_id: everyday.id, account: everyday, state: 'expected', days_late: 0,
  decision: null, arrived: eur('0.00'), remaining: eur('1100.00'), difference: null, arrivals: [], questions: [], version: 0, ...over,
})

/** The days and the incomes the example goes with: none has come yet. */
export const incomeRoutes = (days: IncomeDay[] = [incomeDay(), incomeDay({ income_id: 'inc-b', name: 'Salary B', scheduled_date: '2027-01-29', expected_date: '2027-01-29', amount: eur('1400.00'), amount_kind: 'about' })]) => ({
  'GET /api/v1/expected-income-days': { status: 200, json: { as_of: TODAY, from: '2026-02-25', to: '2027-02-25', items: days } },
  'GET /api/v1/expected-incomes': { status: 200, json: { items: [income(), income({ id: 'inc-b', name: 'Salary B', amount: eur('1400.00'), amount_kind: 'about' })], next_cursor: null } },
})
/** The same, after a Salary B that was expected on 29 Dec and came a day later. */
export const cameB = (): IncomeDay =>
  incomeDay({
    income_id: 'inc-b', name: 'Salary B', scheduled_date: '2026-12-29', expected_date: '2026-12-29', amount: eur('1400.00'), amount_kind: 'about', state: 'arrived', arrived: eur('1390.00'), remaining: eur('0.00'), difference: eur('-10.00'), version: 1,
    arrivals: [{ transaction_id: 't-b', state: 'confirmed', origin: 'auto', amount: eur('1390.00'), date: '2026-12-30', text: 'SALARY', counts: true }],
  })
export const afterB = () => incomeRoutes([cameB(), ...incomeRoutes()['GET /api/v1/expected-income-days'].json.items])

/** The same example as the month's summary holds it. */
export function estimateMonth(over: Partial<MonthIncome> = {}): MonthSummary {
  const c = estimateCurrency()
  return summary(
    DUE.map(([id, name, due, amount, state]) =>
      item('o-' + id, { commitment_id: 'c-' + id, commitment_name: name, month: '2027-01', due_date: due, amount: eur(amount), payment: payState({ status: state, derived_status: state, timing: state, outstanding_amount: eur(amount) }) }),
    ),
    {
      month: '2027-01', as_of: TODAY,
      income: {
        notice: NOTICE,
        days: [incomeDay(), incomeDay({ income_id: 'inc-b', name: 'Salary B', scheduled_date: '2027-01-29', expected_date: '2027-01-29', amount: eur('1400.00'), amount_kind: 'about', remaining: eur('1400.00') })],
        currencies: [
          {
            currency: 'EUR', expected: eur('2500.00'), arrived: eur('0.00'), to_come: eur('2500.00'), late: eur('0.00'), not_checked: eur('0.00'),
            stretches: [
              { past: true, from: '2027-01-01', to: '2027-01-10', starts_with: [], income: eur('0.00'), payments: eur('0.00'), booked_ahead_in: null, booked_ahead_out: null, after_payments: null, in_bank: null, lowest: null, about: false, occurrence_ids: [] },
              ...c.stretches.map(({ items, ...s }) => ({ ...s, past: false, occurrence_ids: items.map((i) => i.occurrence_id) })),
            ],
          },
        ],
        ...over,
      },
    },
  )
}

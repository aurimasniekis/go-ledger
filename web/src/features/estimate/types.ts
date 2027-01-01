// Shapes of GET /estimate, GET /outlook/items and the salary chosen for a payment (ADR-0127). Every figure is worked out
// by the server; the UI shows it and turns it into a number for drawing only.
import type { AmountKind, IncomeAccount, IncomeDay } from '@/features/income/types'
import type { Money } from '@/features/month/types'
import type { ExchangeRate } from '@/features/outlook/types'

export type { Money }

/** An amount standing on a day. `about`: it rests on an income whose amount is not exact. */
export interface Point {
  date: string
  amount: Money
  about: boolean
}

export type Pick = 'on_or_before' | 'after'
export interface PaidFrom {
  scope: 'every_time' | 'once'
  /** Null: by its date, although the commitment has a salary for every time. */
  income_id: string | null
  income_name: string | null
  pick: Pick | null
  scheduled_date: string | null
}

export interface EstimatePayment {
  occurrence_id: string
  commitment_id: string
  name: string
  state: 'overdue' | 'upcoming'
  due_date: string
  planned_date: string | null
  /** The day it is counted on. */
  date: string
  amount: Money
  planned_fees: Money
  placed_by: 'due_date' | 'overdue' | 'deferral' | 'commitment' | 'occurrence'
  paid_from: PaidFrom | null
  salary_date: string | null
  /** The chosen salary comes after the due date, so the payment waits for it. */
  payment_waits: boolean
}

export interface StretchIncome {
  income_id: string
  name: string
  scheduled_date: string
  date: string
  name_with_date: boolean
}

export interface Stretch {
  from: string
  to: string
  starts_with: StretchIncome[]
  income: Money
  payments: Money
  booked_ahead_in: Money | null
  booked_ahead_out: Money | null
  after_payments: Money | null
  in_bank: Point | null
  lowest: Point | null
  about: boolean
  items: EstimatePayment[]
}

export type NotCounted = 'late' | 'not_checked' | 'in_question' | 'no_account' | 'account_not_counted' | 'disconnected' | 'no_balance'
export interface EstimateIncome {
  income_id: string
  name: string
  scheduled_date: string
  expected_date: string
  amount: Money
  amount_kind: AmountKind
  arrived: Money
  in_question: Money
  counted: Money
  counts_on: string | null
  not_counted: NotCounted | null
  checked_at: string | null
  account_id: string | null
  account: IncomeAccount | null
}

export interface EstimateAccount {
  id: string
  name: string
  institution: string
  purpose: string | null
  balance: Money | null
  balance_date: string | null
  counted: boolean
  not_counted_reason: string | null
  state: string
  checked_at: string | null
}

export interface Standing {
  balance: Money
  balance_from: string
  balance_to: string
  booked_in: Money
  booked_out: Money
  recorded_payments: Money
  /** Confirmed while pending, and not in the balance yet: part of start. Absent from older servers. */
  pending_payments?: Money
  start: Money
  end: Point
  lowest: Point
  /** The lower figure when payments leave before the income of the same day arrives; null when it makes no difference. */
  payments_first: Point | null
  stale: boolean
}

export interface EstimateDay {
  date: string
  income: Money
  payments: Money
  booked_ahead_in: Money | null
  booked_ahead_out: Money | null
  /** The day before + income - payments + booked ahead in - booked ahead out. */
  end: Money | null
  about: boolean
}

export interface EstimateCurrency {
  currency: string
  /** Null without connections:read, or when no balance in this currency is counted. */
  standing: Standing | null
  income: Money
  payments: Money
  /** What the bank already booked with a date after today: neither expected income nor a payment still due. Null without a standing. */
  booked_ahead_in: Money | null
  booked_ahead_out: Money | null
  about: boolean
  days: EstimateDay[]
  stretches: Stretch[]
  incomes: EstimateIncome[]
  planned_later: { total: Money; items: EstimatePayment[] }
  accounts: EstimateAccount[]
}

export interface EstimateConverted {
  currency: string
  complete: boolean
  end: Point
  days: Point[]
  included: { currency: string; rate: ExchangeRate | null; starts_at_zero: boolean }[]
  excluded: { currency: string; reason: string }[]
}

export interface Estimate {
  as_of: string
  until: string
  notice: string
  balances_shown: boolean
  currencies: EstimateCurrency[]
  converted: EstimateConverted | null
}

export interface OutlookItem {
  occurrence_id: string
  commitment_id: string
  name: string
  kind: string
  due_date: string
  state: 'overdue' | 'upcoming'
  planned_date: string | null
  plan_missed: boolean
  planned_fees: Money
  amount: Money
  paid: Money
  outstanding: Money
  payments: { state: 'linked' | 'suggested'; kind: 'manual_payment' | 'bank_transaction'; id: string; date: string; amount: Money; account: IncomeAccount | null; text: string | null }[]
  last_payments: { date: string; amount: Money; account: IncomeAccount | null }[]
  last_account: IncomeAccount | null
}

export interface OutlookItems {
  as_of: string
  through: string
  totals: { currency: string; state: 'overdue' | 'upcoming'; count: number; amount: Money }[]
  items: OutlookItem[]
}

/** One stretch inside the shown month. A past one says what came and went, never where the bank stood. */
export interface MonthStretch {
  past: boolean
  from: string
  to: string
  starts_with: StretchIncome[]
  income: Money
  payments: Money
  booked_ahead_in: Money | null
  booked_ahead_out: Money | null
  after_payments: Money | null
  in_bank: Point | null
  lowest: Point | null
  about: boolean
  occurrence_ids: string[]
}

export interface MonthIncome {
  notice: string
  days: IncomeDay[]
  currencies: {
    currency: string
    expected: Money
    arrived: Money
    /** What is still open: of the days to come, of the late ones, and of those the bank was not read for since. */
    to_come?: Money
    late?: Money
    not_checked?: Money
    stretches: MonthStretch[]
  }[]
}

// Shapes of the expected income routes (ADR-0126). Amounts are the server's decimal strings with their currency: the UI
// shows them and never calculates with them. What a day is (arrived, late, not checked) is worked out by the server.
import type { Money } from '@/features/month/types'

export type { Money }

export type AmountKind = 'exact' | 'about'
export type Weekend = 'same' | 'before' | 'after'

export interface IncomeSchedule {
  kind: 'day_of_month' | 'last_working_day' | 'every_weeks'
  /** Months (1 to 12), or weeks (1 to 52) with every_weeks. */
  every: number
  day: number | null
  weekend: Weekend
}

export interface IncomeAccount {
  id: string
  name: string
  institution: string
}

export interface ExpectedIncome {
  id: string
  name: string
  amount: Money
  amount_kind: AmountKind
  account_id: string | null
  schedule: IncomeSchedule
  start_date: string
  end_date: string | null
  payer_key: string | null
  starts_stretch: boolean
  notes: string | null
  account: IncomeAccount | null
  payer_name: string | null
  next: DayRef | null
  version: number
  created_at: string
  updated_at: string
  /** Only on a part of a salary paid in parts. */
  split?: SplitRef
}

/** The place of an income in a salary paid in parts; `part` is null for one the salary no longer has. */
export interface SplitRef {
  id: string
  part: number | null
  parts: number
}

export interface DayRef {
  income_id: string
  scheduled_date: string
  expected_date: string
}

/** The last part, and only it, is the rest. */
export type Share = 'amount' | 'percent' | 'rest'

export interface SplitPart {
  /** The expected income the part is. */
  income_id: string
  share: Share
  /** What it comes to, worked out by the server. */
  amount: Money
  percent: string | null
  schedule: IncomeSchedule
  next: DayRef | null
}

/** A salary paid in 2 to 4 parts of a month. `amount` is the whole. */
export interface IncomeSplit extends Omit<ExpectedIncome, 'schedule' | 'split'> {
  parts: SplitPart[]
  former_income_ids: string[]
}

/** A line of the list: one income, or a salary with all its parts. */
export type IncomeEntry = ExpectedIncome | IncomeSplit

export interface ShareInput {
  share: Share
  amount?: Money | null
  percent?: string | null
}
export interface SplitPartInput extends ShareInput {
  income_id?: string | null
  schedule: IncomeSchedule
}
export interface SplitDraft extends Omit<IncomeDraft, 'schedule'> {
  parts: SplitPartInput[]
}

export type IncomeDayState = 'expected' | 'late' | 'not_checked' | 'arrived' | 'skipped'

export interface IncomeArrival {
  /** Null once the bank data behind it was deleted. */
  transaction_id: string | null
  state: 'confirmed' | 'rejected'
  /** 'auto': Ledger linked it by itself; 'user': the person did. */
  origin: 'auto' | 'user'
  amount: Money
  date: string
  text: string | null
  counts: boolean
}

export interface IncomeQuestion {
  transaction_id: string
  amount: Money
  date: string
  text: string | null
  pending: boolean
  known_payer: boolean
}

export interface IncomeDay {
  income_id: string
  name: string
  scheduled_date: string
  expected_date: string
  amount: Money
  amount_kind: AmountKind
  account_id: string | null
  account: IncomeAccount | null
  state: IncomeDayState
  days_late: number
  /** The person's own word on the day, kept apart from what the bank reported. */
  decision: 'complete' | 'skipped' | null
  arrived: Money
  remaining: Money
  /** What arrived less what was expected, signed; null while nothing arrived. */
  difference?: Money | null
  arrivals: IncomeArrival[]
  questions: IncomeQuestion[]
  /** 0 while nothing about the day is stored: then no If-Match is sent. */
  version: number
  split?: SplitRef
}

export interface IncomeDays {
  as_of: string
  from: string
  to: string
  items: IncomeDay[]
}

/** What POST and PATCH take; an offer's draft has the same shape. */
export interface IncomeDraft {
  name: string
  amount: Money
  amount_kind: AmountKind
  account_id?: string | null
  schedule: IncomeSchedule
  start_date: string
  end_date?: string | null
  payer_key?: string | null
  starts_stretch?: boolean
  notes?: string | null
}

export interface IncomeOffer {
  key: string
  payer_name: string
  account: IncomeAccount | null
  payments: { transaction_id: string; date: string; amount: Money }[]
  next_date: string
  /** Null on an offer of a salary paid in parts, which has `split_draft`. */
  draft: IncomeDraft | null
  split_draft?: SplitDraft
}

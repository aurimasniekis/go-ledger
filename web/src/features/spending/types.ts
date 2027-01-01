// Shapes of the spending routes (OpenAPI Spending, BudgetPage, RecurringCosts, CommitmentContract, CommitmentProposal;
// ADR-0124). Amounts are the server's decimal strings with their currency: the UI never adds or converts them. Numbers
// made from them are for drawing only.
import type { Money } from '@/features/month/types'
import type { Schedule } from '@/features/commitments/types'

export type { Money }

export interface Look {
  id: string
  name: string
  color?: string | null
  icon?: string | null
  /** A merchant's stored logo, served by Ledger. */
  logo_url?: string | null
}

export interface Amounts {
  money_out: Money
  money_back: Money
  count: number
  /** The transactions of money_out, and money_out divided by them. */
  payments: number
  average: Money | null
}

export interface Change {
  direction: 'more' | 'less' | 'same'
  amount: Money
}

export interface SpendingMonth extends Amounts {
  month: string
}

export interface SpendingLine extends Amounts {
  category?: Look
  label?: Look
  merchant?: Look
  /** A line set apart: cash. */
  kind?: string
  parent_id: string | null
  months: SpendingMonth[]
  usual: Money | null
  change: Change | null
}

export interface LeftOut {
  money_out: Money
  money_back: Money
  count: number
}

export interface SpendingDay {
  date: string
  money_out: Money
  total: Money
}

export interface SpendingCurrency extends Amounts {
  currency: string
  months: SpendingMonth[]
  lines: SpendingLine[]
  uncategorised: SpendingLine
  set_apart: SpendingLine[]
  possible_own_transfers: number
  /** Moves between own accounts, in no line and not in the total; by_assistant is the assistant's part. */
  own_transfers_left_out?: LeftOut & { by_assistant: LeftOut }
  days?: SpendingDay[]
  previous?: { month: string; money_out: Money; to_same_day: Money; change: Change; days: SpendingDay[] }
}

export interface Spending {
  from: string
  to: string
  through: string
  group_by: GroupBy
  overlapping: boolean
  currencies: SpendingCurrency[]
  coverage: { history_from: string | null; accounts: number; stale_accounts: number; accounts_with_short_history: number }
  notice: string
}

export type GroupBy = 'category' | 'label' | 'merchant'

export interface Standing {
  used: Money
  left: Money
  state: 'ok' | 'near' | 'over'
  days_passed: number
  days: number
}

export interface Budget {
  id: string
  category: Look | null
  label: Look | null
  currency: string
  amounts: { from_month: string; amount: Money | null }[]
  /** Whether the budget alerts speak of this budget. */
  notify: boolean
  month: string
  amount: Money | null
  standing: Standing | null
  average_used: Money | null
  version: number
}

export interface BudgetPage {
  month: string
  items: Budget[]
  next_cursor: string | null
  totals: { currency: string; amount: Money; used: Money; left: Money }[]
  notice: string
}

export interface RecurringCost {
  commitment_id: string
  name: string
  kind: string
  amount: Money
  schedule: Schedule
  end_date: string | null
  year: Money
  next_date: string | null
}

export type RecurringGroupBy = 'kind' | 'category' | 'label' | 'bucket'

export interface RecurringCosts {
  from: string
  to: string
  group_by: RecurringGroupBy
  overlapping: boolean
  currencies: {
    currency: string
    year: Money
    average_month: Money
    months: { month: string; monthly: Money; less_often: Money; less_often_commitments: string[] }[]
    groups: { key: string | null; group: Look | null; year: Money; average_month: Money; share_permille: number | null; costs: RecurringCost[] }[]
    upcoming: { total: Money; items: { commitment_id: string; name: string; date: string; amount: Money }[] } | null
  }[]
  notice: string
}

export type ContractKind = 'lease' | 'loan' | 'installments' | 'fixed_term'

export type ContractPaymentStatus = 'paid' | 'paid_before' | 'open' | 'to_come'

export interface ContractPayment {
  occurrence_id: string | null
  month: string
  date: string
  amount: Money
  number: number
  status: ContractPaymentStatus
  outstanding: Money
}

export interface ContractFigures {
  paid: Money
  /** The part of paid the bank has not booked yet (ADR-0128). Absent from older servers. */
  paid_pending?: Money | null
  left: Money
  calculated_total: Money | null
  difference: Money | null
  progress_permille: number
  paid_count: number
  count: number
  months_left: number
  days_left: number
  unrecorded: number
  marked_without_amount: number
  other_currency: number
  payments: ContractPayment[]
  next: ContractPayment | null
}

export interface Contract {
  commitment_id: string
  kind: ContractKind
  signed_on: string | null
  paid_before_count: number | null
  total: Money | null
  deposit: Money | null
  final: Money | null
  paid_before: Money | null
  version: number
  figures: ContractFigures | null
}

export interface ProposalPayment {
  transaction_id: string
  account_id: string
  date: string
  amount: Money
  description: string
}

export interface Proposal {
  id: string
  name: string
  merchant: Look | null
  amount: Money
  every_months: number
  looks_like: 'subscription' | 'service' | 'contract'
  origin: string
  state: 'open' | 'accepted' | 'dismissed'
  commitment_id: string | null
  payments: ProposalPayment[]
  draft: { name: string; kind: string; amount: Money; schedule: Schedule; start_date: string | null }
  version: number
}

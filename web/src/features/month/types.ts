// Shapes of GET /api/v1/occurrences/summary (OpenAPI MonthSummary). Amounts are
// decimal strings with their currency: the UI displays them and never does
// arithmetic on them (ADR-0005).

import type { DeferralPlan } from '@/features/deferrals/types'
import type { MonthIncome } from '@/features/estimate/types'

export interface Money {
  amount: string
  currency: string
}

export type PaymentStatus = 'paid' | 'partially_paid' | 'upcoming' | 'due' | 'overdue' | 'not_recorded' | 'cancelled'

export interface PaymentState {
  status: PaymentStatus
  derived_status: PaymentStatus
  timing: PaymentStatus | null
  paid_amount: Money
  outstanding_amount: Money
  overpaid_amount: Money
  /** How far a bank payment confirmed within the commitment's match tolerance fell short (D39 5a); zero otherwise. */
  shortfall_amount: Money
  unconverted_currencies: string[]
  evidence_count: number
  /** Manual payment records and confirmed bank matches; they add up to evidence_count. */
  manual_evidence_count: number
  bank_evidence_count: number
  /** Bank evidence whose bank transaction was purged (ADR-0082): it still counts, kept as a snapshot. */
  purged_evidence_count?: number
  /** When the bank evidence was last purged (UTC); null when none. */
  evidence_purged_at?: string | null
  /** The part of paid_amount the bank has not booked yet (ADR-0128): it counts, and the bank can still change or drop it. */
  pending_amount?: Money
  pending_evidence_count?: number
  /** Purged evidence whose payment was pending when it was purged: whether the bank booked it is not known. */
  purged_while_pending_count?: number
  grace_until: string | null
  within_grace: boolean
  /** What the user recorded about grace for an overdue occurrence; null when not overdue. */
  leeway: 'not_recorded' | 'unknown' | 'none' | 'period' | 'deadline' | null
  override: {
    status: 'paid' | 'unpaid'
    reason: string
    set_at: string
    applied: boolean
  } | null
}

export interface MonthItem {
  id: string
  commitment_id: string
  commitment_name: string
  month: string
  due_date: string
  amount: Money
  version: number
  payment: PaymentState
  /** The commitment's amount now, when this date still expects another one and that is worth saying (ADR-0129). */
  commitment_amount?: Money | null
  /** The person's change of this date's expected amount, while it can be taken back. */
  amount_change?: { previous_amount: Money; this_date_only: boolean; set_at: string } | null
  /** The occurrence's active deferral plan (ADR-0050); null when it has none. It never changes the payment state beside it. */
  deferral?: DeferralPlan | null
  /** The commitment's kind (ADR-0096): service, server, domain, subscription, debt_repayment. Absent from older servers. */
  commitment_kind?: string | null
  /** Every piece of payment evidence, oldest first (ADR-0096); bank facts stay in `bank`, apart from your records. */
  evidence?: PaymentEvidence[]
  /** Set only when the status is paid: the date and the evidence it is dated by (ADR-0096). */
  paid?: MonthPaid | null
}

/** One piece of payment evidence of a month item (ADR-0096). */
export interface PaymentEvidence {
  kind: 'manual_payment' | 'bank_transaction'
  id: string
  amount: Money
  date: string
  /** False for evidence in another currency: it is never converted or counted. */
  counted: boolean
  /** The bank has not booked this payment yet. */
  pending?: boolean
  /** It was purged before the bank booked it. */
  purged_while_pending?: boolean
  /** The bank's own facts behind a bank match; null for a manual payment. */
  bank: {
    source: 'bank'
    transaction_id: string | null
    booking_date: string | null
    /** Null without banking:read (bank_text_redacted) and after a purge. */
    description: string | null
    bank_text_redacted: boolean
    purged_at: string | null
  } | null
}

/** When a paid item was paid, by which evidence; by_override when your "paid" override, not the evidence, makes it paid. */
export interface MonthPaid {
  date: string
  kind: 'manual_payment' | 'bank_transaction'
  evidence_id: string
  by_override: boolean
}

export interface MonthTotals {
  currency: string
  due: Money
  paid: Money
  /** The part of paid the bank has not booked yet. Absent from older servers. */
  paid_pending?: Money
  outstanding: Money
  overdue: Money
  overpaid: Money
  occurrence_count: number
  overdue_count: number
  unconverted_evidence_count: number
  /** Outstanding of occurrences not paid and not overdue (due today or later, ADR-0096): upcoming + overdue = outstanding. Absent from older servers. */
  upcoming?: Money
  upcoming_count?: number
  /** What is planned to be paid this month: outstanding − deferred_out + carried_in + adjustments (ADR-0050). Absent from older servers. */
  planned?: Money
  /** The part of outstanding whose plan falls in a later month. */
  deferred_out?: Money
  /** Outstanding of earlier months' occurrences planned into this month. */
  carried_in?: Money
  /** Fees and charges still planned this month (not removed, not marked paid). */
  adjustments?: Money
}

export interface MonthSummary {
  month: string
  as_of: string
  items: MonthItem[]
  /** Occurrences of earlier months whose active plan falls in this month; they keep their own month and due date. */
  carried_in?: MonthItem[]
  totals: MonthTotals[]
  /** Set when a category or label filter restricted the month: the items and totals cover only the matching commitments. */
  filter?: { category_ids: string[]; label_ids: string[]; note: string } | null
  /** The month's income and its stretches (ADR-0127), beside the totals and never in them; null without income:read. */
  income?: MonthIncome | null
  freshness: {
    computed_at: string
    occurrences_changed_at: string | null
    bank: MonthBankFreshness
  }
}

/** What the month view knows about bank data; `available` is true whenever a connection exists, whatever its state. */
export interface MonthBankFreshness {
  available: boolean
  connections: number
  /** The same reading as `reading` in the smaller set of values API clients had first. */
  state: 'none' | 'unknown' | 'fresh' | 'stale' | 'never_refreshed' | 'failed' | 'disconnected' | 'reconnect_required'
  last_success_at: string | null
  note: string
  /** What the screens say about the banks as a whole (the server's copy of the rule in diagnosis.ts and pillReading). */
  reading: MonthBankFreshness['state'] | 'application_off' | 'old_bank_date' | 'bank_date_unknown' | 'no_accounts'
  /** The banks counted, and how many of them the reading is about. */
  banks: number
  banks_affected: number
  accounts: number
  bank_date: string | null
  oldest_success_at: string | null
}

export interface ManualPayment {
  id: string
  occurrence_id: string
  amount: Money
  paid_on: string
  note?: string | null
  version: number
  /** The confirmed bank match that replaced this record (D45, ADR-0049): kept and listed, but it no longer counts. Null when none. */
  replaced_by_match_id?: string | null
}

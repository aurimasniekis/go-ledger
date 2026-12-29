// Shapes of GET /api/v1/cash-flow (OpenAPI CashFlow, ADR-0088). Amounts are decimal strings with their currency: the UI
// shows them as the server sent them and never adds, subtracts or compares them (ADR-0005). Nothing here combines currencies.

import type { Money } from '@/features/month/types'

/** Inclusive calendar dates (YYYY-MM-DD). */
export interface DateSpan {
  from: string
  to: string
}

export interface CashFlowFlow {
  count: number
  money_in: Money
  money_out: Money
}

export interface CashFlowPairSide {
  transaction_id: string
  account_id: string
  date: string
}

/**
 * One Monday-start week of a span, cut at the span's first and last day (ADR-0094), so the first and last week may be
 * short. Counted exactly as the totals: per currency the weeks add up to them on the server, never in the UI.
 */
export interface CashFlowWeek {
  /** Inclusive calendar dates (YYYY-MM-DD). */
  from: string
  to: string
  count: number
  money_in: Money
  money_out: Money
}

export interface CashFlowCurrency {
  currency: string
  /** The positive booked amounts of the period, own transfers left out. */
  money_in: Money
  /** The negative booked amounts of the period as a positive amount, own transfers left out. */
  money_out: Money
  transaction_count: number
  /** money_in and money_out of compare_to. */
  previous_money_in: Money
  previous_money_out: Money
  previous_transaction_count: number
  /** The period's weeks in date order (ADR-0094); every week is listed, weeks with nothing included. */
  weekly: CashFlowWeek[]
  /** compare_to's weeks, the same way. */
  previous_weekly: CashFlowWeek[]
  /** Own transfers left out of money_in and money_out; by_assistant is the part the assistant's kind left out. */
  own_transfers_excluded: CashFlowFlow & { by_assistant?: CashFlowFlow }
  /** Transactions that may be own transfers: a suggestion only, so they still count. */
  possible_own_transfers: CashFlowFlow & { pairs: { amount: Money; out: CashFlowPairSide; in: CashFlowPairSide }[] }
  /** Transactions of the period that do not count, by reason (pending is never counted). */
  excluded: { pending: number; cancelled: number; other: number; superseded: number; no_longer_reported: number }
  coverage: {
    accounts: number
    stale_accounts: number
    accounts_without_counterparty_ids: number
    history_starts_after_month_start: number
    history_starts_after_compare_start: number
  }
}

export interface CashFlow {
  month: string
  as_of: string
  /** The current month, counted only through as_of. */
  partial_month: boolean
  period: DateSpan
  /** The days of the previous month the previous_* figures count. */
  compare_to: DateSpan
  transfer_detection: { automatic: boolean; note: string }
  currencies: CashFlowCurrency[]
  notice: string
}

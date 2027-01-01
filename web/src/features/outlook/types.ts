// Shapes of GET /api/v1/outlook (OpenAPI Outlook, ADR-0044). Amounts are decimal strings with their currency: the UI
// displays them and never does arithmetic on them (ADR-0005). Nothing here adds currencies together.

import type { Money } from '@/features/month/types'

export interface ExchangeRate {
  provider: string
  source: string
  base: string
  quote: string
  value: string
  date: string
  retrieved_at: string
  confirmed_through: string
}

export interface OutlookCurrency {
  currency: string
  still_due: Money
  overdue: Money
  upcoming: Money
  overdue_count: number
  unconverted_evidence_count: number
  balance: Money | null
  /** balance − still_due − pending_payments (ADR-0128). */
  balance_less_still_due: Money | null
  /** Payments confirmed while the bank had not booked them, that the balance does not have yet: not in still_due any more. Null without a balance; absent from older servers. */
  pending_payments?: { count: number; amount: Money } | null
  account_count: number
  stale_account_count: number
  oldest_balance_obtained_at: string | null
  /** The months the overdue part comes from, oldest first. */
  overdue_months: { month: string; count: number; amount: Money }[]
  /** The date of the oldest counted balance; null without a balance. */
  balance_as_of: string | null
  /** Payments dated strictly after balance_as_of: a caveat, never netted into the balance. Null without a balance. */
  payments_after_balance: { count: number; amount: Money } | null
  /**
   * Usable balances grouped by account purpose (ADR-0093). The groups with counts_toward_balance add up to balance; the
   * others are shown beside it, never in it. Owed groups (credit_card, loan) keep the bank's sign. Absent from older servers.
   */
  by_purpose?: OutlookPurposeGroup[]
  /**
   * The window with each outstanding amount placed in the month it is planned to be paid (deferral plans): total =
   * still_due − deferred_beyond + adjustments. A plan never changes still_due, overdue or upcoming. Absent from older servers.
   */
  planned_outflows?: {
    total: Money
    /** Part of still_due planned into a later month of the window than its own. */
    deferred_in: Money
    /** Part of still_due planned after the window. */
    deferred_beyond: Money
    /** Fees and charges still planned (not removed, not marked paid); not part of still_due. */
    adjustments: Money
    /** Active plans of the window whose date passed while something planned is unpaid. Absent from older servers. */
    missed_count?: number
    /** Outstanding principal of the occurrences behind missed_count. */
    missed_outstanding?: Money
  }
}

export type AccountPurpose = 'day_to_day' | 'savings' | 'emergency_fund' | 'credit_card' | 'loan' | 'investment' | 'other'

export interface OutlookPurposeGroup {
  purpose: AccountPurpose
  counts_toward_balance: boolean
  owed: boolean
  total: Money
  account_count: number
  stale_account_count: number
  /** The oldest bank date among the group's balances. */
  balance_as_of: string
  oldest_balance_obtained_at: string
}

export type FreshnessState = 'fresh' | 'stale' | 'failed' | 'reconnect_required' | 'disconnected' | 'never_refreshed'

export interface OutlookAccount {
  id: string
  connection_id: string
  name: string
  institution: string
  currency: string
  /** The effective purpose and whose word it is. Absent from older servers. */
  purpose?: AccountPurpose
  purpose_source?: 'provider' | 'user' | 'not_read'
  /** The bank's account-type code; null when the bank gave none (default purpose day_to_day). Absent from older servers. */
  provider_account_type?: string | null
  balances: { type: 'booked' | 'available' | 'expected' | 'other'; provider_type: string; amount: Money; reference_date: string | null; obtained_at: string }[]
  counted: boolean
  /** purpose_not_counted and owed still put the balance in its by_purpose group. */
  not_counted_reason: 'no_balance' | 'no_longer_reported' | 'unsupported_balance_type' | 'disconnected' | 'purpose_not_counted' | 'owed' | null
  freshness: {
    state: FreshnessState
    stale: boolean
    last_success_at: string | null
    last_attempt_at: string | null
    last_error_kind: string | null
    last_error_code: string | null
    notice_code: string | null
  }
}

export interface OutlookConverted {
  currency: string
  complete: boolean
  still_due: Money
  overdue: Money
  /** The per-currency planned total converted with the same rate as still_due; other planned figures are per currency only. */
  planned_total?: Money
  balance: Money | null
  balance_less_still_due: Money | null
  pending_payments?: Money | null
  balance_account_count: number
  stale_balance_account_count: number
  included: { currency: string; rate: ExchangeRate | null; age_seconds: number | null; from_cache: boolean; refresh_failed: boolean }[]
  excluded: { currency: string; status: 'stale' | 'missing'; reason: string; rate: ExchangeRate | null }[]
}

/** Present when the outlook was restricted to one bucket (D12): a view, never an allocation of money. */
export interface OutlookSlice {
  bucket: { id: string; name: string; archived: boolean }
  commitment_count: number
  account_count: number
  note: string
}

export interface Outlook {
  as_of: string
  notice: string
  /** Null for the whole outlook. */
  slice?: OutlookSlice | null
  window: { from: string | null; through: string; truncated: boolean; not_recorded_count: number }
  currencies: OutlookCurrency[]
  /** counted_purposes: the purposes in each balance (ADR-0093); absent from older servers. */
  balances: { shown: boolean; note: string; stale_after_seconds: number | null; counted_purposes?: AccountPurpose[] }
  accounts: OutlookAccount[]
  converted: OutlookConverted | null
  planned_outflows: { included: boolean; note: string }
  freshness: { computed_at: string; occurrences_changed_at: string | null }
}

// Invented demo data for the Home tests (today 2026-11-18, two banks, EUR and GBP), shaped like the v2 renders.
import type { Outlook, OutlookAccount } from '@/features/outlook/types'
import type { MonthItem, MonthSummary } from '@/features/month/types'
import { item, payment, summary } from '@/features/month/fixtures'
import type { Attention } from '@/lib/attention'

export const TODAY = '2026-11-18'
const eur = (amount: string) => ({ amount, currency: 'EUR' })
const gbp = (amount: string) => ({ amount, currency: 'GBP' })
const FETCHED = '2026-11-17T15:00:00Z'

export function acct(id: string, over: Partial<OutlookAccount> = {}): OutlookAccount {
  return {
    id, connection_id: 'conn-1', name: 'Everyday account', institution: 'Example Bank', currency: 'EUR', counted: true, not_counted_reason: null,
    balances: [{ type: 'booked', provider_type: 'CLBD', amount: eur('3295.38'), reference_date: '2026-11-17', obtained_at: FETCHED }],
    freshness: { state: 'fresh', stale: false, last_success_at: FETCHED, last_attempt_at: FETCHED, last_error_kind: null, last_error_code: null, notice_code: null },
    ...over,
  }
}

export function homeOutlook(over: Partial<Outlook> = {}): Outlook {
  return {
    as_of: TODAY,
    notice: 'Outlook against recorded commitments.',
    slice: null,
    window: { from: '2026-10', through: '2026-11', truncated: false, not_recorded_count: 0 },
    currencies: [
      { currency: 'EUR', still_due: eur('157.29'), overdue: eur('65.00'), upcoming: eur('92.29'), overdue_count: 2, unconverted_evidence_count: 0,
        balance: eur('3295.38'), balance_less_still_due: eur('3138.09'), account_count: 2, stale_account_count: 0, oldest_balance_obtained_at: FETCHED,
        overdue_months: [{ month: '2026-10', count: 1, amount: eur('45.00') }, { month: '2026-11', count: 1, amount: eur('20.00') }],
        balance_as_of: '2026-11-16', payments_after_balance: { count: 0, amount: eur('0.00') } },
      { currency: 'GBP', still_due: gbp('34.00'), overdue: gbp('0.00'), upcoming: gbp('34.00'), overdue_count: 0, unconverted_evidence_count: 0,
        balance: gbp('1284.90'), balance_less_still_due: gbp('1250.90'), account_count: 1, stale_account_count: 1, oldest_balance_obtained_at: '2026-11-15T09:00:00Z',
        overdue_months: [], balance_as_of: '2026-11-14', payments_after_balance: { count: 1, amount: gbp('12.00') } },
    ],
    balances: { shown: true, note: '', stale_after_seconds: 86400, counted_purposes: ['day_to_day'] },
    accounts: [
      acct('a1'),
      acct('a2', { name: 'Bills account', balances: [{ type: 'booked', provider_type: 'CLBD', amount: eur('0.00'), reference_date: '2026-11-16', obtained_at: FETCHED }] }),
      acct('a3', {
        connection_id: 'conn-2', institution: 'North Bank', name: 'Pounds', currency: 'GBP',
        balances: [{ type: 'booked', provider_type: 'CLBD', amount: gbp('1284.90'), reference_date: '2026-11-14', obtained_at: '2026-11-15T09:00:00Z' }],
        freshness: { state: 'stale', stale: true, last_success_at: '2026-11-15T09:00:00Z', last_attempt_at: '2026-11-15T09:00:00Z', last_error_kind: null, last_error_code: null, notice_code: null },
      }),
    ],
    converted: null,
    planned_outflows: { included: false, note: '' },
    freshness: { computed_at: '2026-11-18T09:00:00Z', occurrences_changed_at: null },
    ...over,
  }
}

export const hosting = item('o-host', { commitment_name: 'Server hosting', due_date: '2026-11-12', amount: eur('20.00'),
  payment: payment({ status: 'overdue', derived_status: 'overdue', timing: 'overdue', outstanding_amount: eur('20.00') }) })
export const electricity = item('o-elec', { commitment_name: 'Electricity', due_date: '2026-11-22', amount: eur('64.30'), payment: payment({ outstanding_amount: eur('64.30') }) })
export const streaming = item('o-stream', { commitment_name: 'Streaming service', due_date: '2026-11-27', amount: eur('12.99'), payment: payment({ outstanding_amount: eur('12.99') }) })
export const rent = item('o-rent', { commitment_name: 'Rent', due_date: '2026-11-02', amount: eur('950.00'),
  payment: payment({ status: 'paid', derived_status: 'paid', timing: null, paid_amount: eur('950.00'), outstanding_amount: eur('0.00') }) })
export const gym = item('o-gym', { commitment_name: 'Gym membership', month: '2026-12', due_date: '2026-12-02', amount: gbp('34.00'), payment: payment({ outstanding_amount: gbp('34.00') }) })

export function homeSummary(items: MonthItem[] = [hosting, electricity, streaming, rent], over: Partial<MonthSummary> = {}): MonthSummary {
  return summary(items, {
    month: '2026-11', as_of: TODAY,
    totals: [{ currency: 'EUR', due: eur('1047.29'), paid: eur('969.99'), outstanding: eur('97.29'), overdue: eur('20.00'), overpaid: eur('0.00'),
      occurrence_count: items.length, overdue_count: 1, unconverted_evidence_count: 0 }],
    ...over,
  })
}

export function homeAttention(over: Partial<Attention> = {}): Attention {
  return {
    as_of: TODAY,
    matches: { suggested: 2, needs_review: 1 },
    suggestions_pending: 1,
    alerts_open: [],
    connections: { needs_action: 0, consent_expiring: 1 },
    unmatched_outgoing: { count: 6, since: '2026-10-19' },
    overdue: [{ currency: 'EUR', count: 2, amount: eur('65.00') }],
    ...over,
  }
}

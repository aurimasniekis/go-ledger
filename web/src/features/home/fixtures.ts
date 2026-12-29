// Invented demo data for the Home tests (today 2026-11-18, two banks, EUR and GBP), shaped like the v2 renders.
import type { AccountPurpose, Outlook, OutlookAccount, OutlookPurposeGroup } from '@/features/outlook/types'
import type { MonthItem, MonthSummary } from '@/features/month/types'
import { item, payment, summary } from '@/features/month/fixtures'
import type { Attention } from '@/lib/attention'
import type { CashFlow, CashFlowCurrency } from '@/features/cash-flow/types'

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

function group(purpose: AccountPurpose, counts: boolean, total: { amount: string; currency: string }, n: number, date: string, owed = false, at = FETCHED): OutlookPurposeGroup {
  return { purpose, counts_toward_balance: counts, owed, total, account_count: n, stale_account_count: 0, balance_as_of: date, oldest_balance_obtained_at: at }
}

function saving(id: string, name: string, purpose: AccountPurpose, amount: string, source: 'provider' | 'user' = 'provider', reason: 'purpose_not_counted' | 'owed' = 'purpose_not_counted'): OutlookAccount {
  return acct(id, {
    name, purpose, purpose_source: source, provider_account_type: purpose === 'credit_card' ? 'CARD' : 'SVGS', counted: false, not_counted_reason: reason,
    balances: [{ type: 'booked', provider_type: 'CLBD', amount: eur(amount), reference_date: '2026-11-17', obtained_at: FETCHED }],
  })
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
        balance_as_of: '2026-11-16', payments_after_balance: { count: 0, amount: eur('0.00') },
        by_purpose: [
          group('day_to_day', true, eur('3295.38'), 2, '2026-11-16'),
          group('savings', false, eur('14590.55'), 2, '2026-11-17'),
          group('emergency_fund', false, eur('5000.00'), 1, '2026-11-17'),
          group('credit_card', false, eur('-412.37'), 1, '2026-11-17', true),
        ] },
      { currency: 'GBP', still_due: gbp('34.00'), overdue: gbp('0.00'), upcoming: gbp('34.00'), overdue_count: 0, unconverted_evidence_count: 0,
        balance: gbp('1284.90'), balance_less_still_due: gbp('1250.90'), account_count: 1, stale_account_count: 1, oldest_balance_obtained_at: '2026-11-15T09:00:00Z',
        overdue_months: [], balance_as_of: '2026-11-14', payments_after_balance: { count: 1, amount: gbp('12.00') },
        by_purpose: [group('day_to_day', true, gbp('1284.90'), 1, '2026-11-14', false, '2026-11-15T09:00:00Z')] },
    ],
    balances: { shown: true, note: '', stale_after_seconds: 86400, counted_purposes: ['day_to_day'] },
    accounts: [
      acct('a1', { purpose: 'day_to_day', purpose_source: 'provider', provider_account_type: 'CACC' }),
      acct('a2', { purpose: 'day_to_day', purpose_source: 'provider', provider_account_type: null, name: 'Bills account', balances: [{ type: 'booked', provider_type: 'CLBD', amount: eur('0.00'), reference_date: '2026-11-16', obtained_at: FETCHED }] }),
      saving('a4', 'Rainy-day savings', 'savings', '9590.55'),
      saving('a5', 'Holiday savings', 'savings', '5000.00'),
      saving('a6', 'Emergency fund', 'emergency_fund', '5000.00', 'user'),
      saving('a7', 'Example card', 'credit_card', '-412.37', 'provider', 'owed'),
      acct('a3', {
        connection_id: 'conn-2', institution: 'North Bank', name: 'Pounds', currency: 'GBP', purpose: 'day_to_day', purpose_source: 'provider', provider_account_type: 'CACC',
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
    matches: { suggested: 2, needs_review: 1, to_review: 3 },
    suggestions_pending: 1,
    alerts_open: [],
    connections: { needs_action: 0, consent_expiring: 1 },
    unmatched_outgoing: { count: 6, since: '2026-10-19' },
    overdue: [{ currency: 'EUR', count: 2, amount: eur('65.00') }],
    ...over,
  }
}

const flow = (count: number, cur: string, i = '0.00', o = '0.00') => ({ count, money_in: { amount: i, currency: cur }, money_out: { amount: o, currency: cur } })

export function flowCurrency(currency: string, over: Partial<CashFlowCurrency> = {}): CashFlowCurrency {
  const m = (amount: string) => ({ amount, currency })
  return {
    currency, money_in: m('0.00'), money_out: m('0.00'), transaction_count: 0, previous_money_in: m('0.00'), previous_money_out: m('0.00'), previous_transaction_count: 0,
    weekly: [], previous_weekly: [],
    own_transfers_excluded: flow(0, currency), possible_own_transfers: { ...flow(0, currency), pairs: [] },
    excluded: { pending: 0, cancelled: 0, other: 0, superseded: 0, no_longer_reported: 0 },
    coverage: { accounts: 1, stale_accounts: 0, accounts_without_counterparty_ids: 1, history_starts_after_month_start: 0, history_starts_after_compare_start: 0 },
    ...over,
  }
}

/** A server week (ADR-0094): its dates, count and both directions' amounts in one currency. */
export function flowWeek(from: string, to: string, currency: string, moneyIn: string, moneyOut: string, count = 1) {
  return { from, to, count, money_in: { amount: moneyIn, currency }, money_out: { amount: moneyOut, currency } }
}

// Monday-start weeks cut at the spans' ends, as the server cuts them: 1 Nov is a Sunday, 1 Oct a Thursday. The amounts
// add up to the fixture's totals (the server guarantees it; the UI never checks or relies on it).
const NOV = [['2026-11-01', '2026-11-01'], ['2026-11-02', '2026-11-08'], ['2026-11-09', '2026-11-15'], ['2026-11-16', '2026-11-18']] as const
const OCT = [['2026-10-01', '2026-10-04'], ['2026-10-05', '2026-10-11'], ['2026-10-12', '2026-10-18']] as const
const weeksOf = (spans: typeof NOV | typeof OCT, currency: string, ins: string[], outs: string[]) => spans.map(([f, t], i) => flowWeek(f, t, currency, ins[i]!, outs[i]!))

/** November so far (1-18) against 1-18 October: EUR with a marked transfer, a possible pair and a pending card payment, and GBP. */
export function homeCashFlow(over: Partial<CashFlow> = {}): CashFlow {
  return {
    month: '2026-11', as_of: TODAY, partial_month: true, period: { from: '2026-11-01', to: TODAY }, compare_to: { from: '2026-10-01', to: '2026-10-18' },
    transfer_detection: { automatic: true, note: 'A payment you marked as an own transfer is left out.' },
    currencies: [
      flowCurrency('EUR', {
        money_in: eur('3412.00'), money_out: eur('2186.45'), transaction_count: 14, previous_money_in: eur('3342.00'), previous_money_out: eur('2386.10'), previous_transaction_count: 12,
        weekly: weeksOf(NOV, 'EUR', ['0.00', '1200.00', '2012.00', '200.00'], ['12.45', '900.00', '1000.00', '274.00']),
        previous_weekly: weeksOf(OCT, 'EUR', ['1500.00', '1842.00', '0.00'], ['400.10', '986.00', '1000.00']),
        own_transfers_excluded: flow(2, 'EUR', '250.00', '250.00'),
        possible_own_transfers: { ...flow(2, 'EUR', '100.00', '100.00'), pairs: [{ amount: eur('100.00'), out: { transaction_id: 't-out', account_id: 'a1', date: '2026-11-16' }, in: { transaction_id: 't-in', account_id: 'a6', date: '2026-11-16' } }] },
        excluded: { pending: 1, cancelled: 0, other: 0, superseded: 0, no_longer_reported: 0 },
        coverage: { accounts: 6, stale_accounts: 0, accounts_without_counterparty_ids: 6, history_starts_after_month_start: 0, history_starts_after_compare_start: 0 },
      }),
      flowCurrency('GBP', {
        money_out: gbp('118.40'), transaction_count: 2, previous_money_out: gbp('96.20'), previous_transaction_count: 1,
        weekly: weeksOf(NOV, 'GBP', ['0.00', '0.00', '0.00', '0.00'], ['0.00', '0.00', '118.40', '0.00']),
        previous_weekly: weeksOf(OCT, 'GBP', ['0.00', '0.00', '0.00'], ['96.20', '0.00', '0.00']),
      }),
    ],
    notice: 'Booked transactions per currency; never money that is safe to spend.',
    ...over,
  }
}

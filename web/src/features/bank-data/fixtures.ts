import type { BalanceSnapshot, BankAccountEntry, BankTransaction, Presentation } from './types'
import type { PurposeSetting } from './purposes'

export const ACC1 = '01JD3Y4C8V9M2Q7W5R6T0XZA01'
export const ACC2 = '01JD3Y4C8V9M2Q7W5R6T0XZA02'
const eur = (amount: string) => ({ amount, currency: 'EUR' })
const at = '2026-11-21T10:00:00Z'

export function account(id: string, over: Partial<BankAccountEntry> = {}): BankAccountEntry {
  return {
    id, name: 'Main account', product: 'Current account', currency: 'EUR', identifier_hint: '4321', no_longer_reported: false, transactions_through: '2026-11-20',
    provider_account_type: 'CACC', purpose: 'day_to_day', purpose_source: 'provider', default_purpose: 'day_to_day', purpose_version: null,
    freshness: { state: 'fresh', stale: false, last_success_at: at, last_attempt_at: at, last_error: null, notice_code: null },
    balances: [{ type: 'booked', amount: eur('1124.19'), reference_date: '2026-11-20', obtained_at: at }],
    connection_id: 'conn-1', provider: 'enable_banking', connection_status: 'active', institution: { id: 'i1', name: 'Example Bank', country: 'FI' },
    first_seen_at: at, last_seen_at: at, as_of: at,
    ...over,
  }
}

/** How a transaction is shown: a title made from the bank's text and nothing else, unless over says so. */
export function shown(over: Partial<Presentation> = {}): Presentation {
  return { redacted: false, title: null, branch: null, kind: null, merchant: null, category: null, labels: [], fee_of: null, fees: [], reading: 'off', question: null, ...over }
}
/** A value a person set. */
export const mine = { origin: 'user' as const, source: '', inherited: false }

export function tx(id: string, over: Partial<BankTransaction> = {}): BankTransaction {
  return {
    source: 'bank', id, account_id: ACC1, connection_id: 'conn-1', booking_status: 'booked', provider_status: 'BOOK', amount: eur('-1250.50'), instructed_amount: null,
    date: '2026-11-18', booking_date: '2026-11-18', value_date: null, transaction_date: null, description: 'RENT NOVEMBER', counterparty: 'Landlord Ltd', bank_text_redacted: false,
    countable: true, superseded_by: null,
    provenance: { provider: 'enable_banking', connection_id: 'conn-1', account_id: ACC1, key_kind: 'entry_reference', entry_reference: 'ref-' + id, provider_transaction_id: null, imported_at: at },
    freshness: { state: 'fresh', stale: false, account_last_success_at: at, last_seen_at: at, reported: true, no_longer_reported_at: null },
    match_state: 'unmatched', matches: [], matches_redacted: false, presentation: shown(),
    links: { self: '/api/v1/transactions/' + id, payment_matches: '/api/v1/payment-matches?transaction_id=' + id, merchant: '/api/v1/transactions/' + id + '/merchant' },
    ...over,
  }
}

export const snapshot = (id: string, over: Partial<BalanceSnapshot> = {}): BalanceSnapshot => ({
  id, account_id: ACC1, type: 'booked', provider_type: 'CLBD', amount: eur('1124.19'), reference_date: '2026-11-20', obtained_at: at, ...over,
})

/** The seven counting settings as the server lists them by default (ADR-0093): only day-to-day counts. */
export function purposeSettings(over: Partial<Record<PurposeSetting['purpose'], Partial<PurposeSetting>>> = {}): PurposeSetting[] {
  const all: PurposeSetting['purpose'][] = ['day_to_day', 'savings', 'emergency_fund', 'credit_card', 'loan', 'investment', 'other']
  return all.map((p) => ({
    purpose: p, counts_toward_balance: p === 'day_to_day', owed: p === 'credit_card' || p === 'loan', default: true, set_at: null, version: null, ...over[p],
  }))
}

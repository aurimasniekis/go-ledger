// Shapes of the bank data read API (ADR-0081): /bank-accounts, /bank-accounts/{id}/balances and /transactions.
// Amounts are exact decimal strings with their currency: the UI displays them and never does arithmetic on them (ADR-0005).
import type { BankAccount, FreshnessState } from '@/features/banking/types'
import type { Money } from '@/features/month/types'

export type { Money }

/** An imported account on its own: the account card of a connection plus where it comes from. */
export interface BankAccountEntry extends BankAccount {
  connection_id: string
  provider: string
  connection_status: 'pending' | 'active' | 'reconnect_required' | 'failed' | 'disconnected'
  institution: { id: string; name: string; country: string }
  first_seen_at: string
  last_seen_at: string
  /** When the freshness was judged. */
  as_of: string
}

export interface BalanceSnapshot {
  id: string
  account_id: string
  type: 'booked' | 'available' | 'expected' | 'other'
  provider_type: string
  amount: Money
  reference_date: string | null
  /** When Ledger fetched the figure: its freshness. */
  obtained_at: string
}

export type BookingStatus = 'booked' | 'pending' | 'cancelled' | 'other'
export type TxMatchState = 'confirmed' | 'suggested' | 'unmatched'

export interface TransactionMatchLink {
  id: string
  occurrence_id: string
  state: string
  amount: Money
  /** S5-API (C-UI-S5-API-1): the commitment the match pays and its due date. Absent from servers before it. */
  commitment_id?: string
  commitment_name?: string
  due_date?: string
}

/** The person's own-transfer decision on a transaction (ADR-0088), kept apart from the bank fact. */
export type TransferMarkValue = 'own_transfer' | 'not_own_transfer'
export interface TransferMark {
  transaction_id: string
  mark: TransferMarkValue
  by: { kind: string; user_id: string | null; via?: string | null }
  decided_at: string
  version: number
}

/** The effective category of a transaction, as the list carries it (S5-API); who set it is read from the organisation API. */
export interface TransactionCategory {
  id: string
  name: string
}

/** Who set a shown value: a person's outranks a rule's, which outranks the assistant's. */
export type ShownOrigin = 'user' | 'rule' | 'model'
interface Shown<O extends string = ShownOrigin> {
  origin: O
  /** The rule or run of an automatic origin, else "". */
  source: string
  /** Set on the pending transaction this one replaced: it is reset there. */
  inherited: boolean
}
/** "fallback": the server made the title from the bank's text; nothing is stored. */
export type ShownText = Shown<ShownOrigin | 'fallback'> & { value: string }
export interface ShownCategory extends Shown {
  id: string
  name: string
  parent_name: string | null
  color: string
  icon: string | null
}
export interface ShownLabel extends Shown {
  id: string
  name: string
  color: string
  icon: string | null
}
export interface ShownMerchant {
  /** Null for a name no merchant record has. */
  id: string | null
  name: string
  logo_url: string | null
  /** lookup: a merchant source. */
  origin: 'user' | 'model' | 'lookup'
  source: string
}
export type TxKind = 'purchase' | 'refund' | 'fee' | 'cash' | 'own_transfer' | 'transfer' | 'income' | 'interest'
export type TxReading = 'waiting' | 'read' | 'asked' | 'unsure' | 'failed' | 'off'

/** How a transaction is shown (ADR-0121), apart from the bank's own members, each value with where it came from. */
export interface Presentation {
  /** Title, branch, merchant and question come from bank text: null without banking:read and merchants:read. */
  redacted: boolean
  title: ShownText | null
  branch: ShownText | null
  kind: ShownText | null
  merchant: ShownMerchant | null
  category: ShownCategory | null
  labels: ShownLabel[]
  /** The payment this is a fee of; id null when a person said that there is none. */
  fee_of: (Shown & { id: string | null }) | null
  /** The transactions that are fees of this one. */
  fees: string[]
  reading: TxReading
  question: { text: string; options: { category_id?: string; label_id?: string; name?: string; kind?: string; text?: string }[] } | null
}

/** GET /transactions/counts (S5-API): how many transactions each filter pill holds, with the other filters applied. */
export interface TransactionCounts {
  total: number
  pending: number
  /** Null without commitments:read (matches_redacted). */
  suggested: number | null
  unmatched: number | null
  matches_redacted: boolean
  own_transfer: number
  possible_own_transfer: number
  /** Left out of the money figures as moves between own accounts, by a mark or by the two proofs. */
  own_transfer_left_out: number
}

/** A bank transaction exactly as the provider reported it. User decisions are not merged in: match_state and matches only point at the payment-match resource. */
export interface BankTransaction {
  source: 'bank'
  id: string
  account_id: string
  connection_id: string
  booking_status: BookingStatus
  provider_status: string
  /** Signed source amount in the bank's currency: negative is money out. Never converted. */
  amount: Money
  instructed_amount: Money | null
  date: string
  booking_date: string | null
  value_date: string | null
  transaction_date: string | null
  /** Null with bank_text_redacted: the session lacks banking:read. */
  description: string | null
  counterparty: string | null
  bank_text_redacted: boolean
  countable: boolean
  superseded_by: string | null
  provenance: {
    provider: string
    connection_id: string
    account_id: string
    key_kind: string
    entry_reference: string | null
    provider_transaction_id: string | null
    imported_at: string
  }
  freshness: {
    state: FreshnessState
    stale: boolean
    account_last_success_at: string | null
    last_seen_at: string
    reported: boolean
    no_longer_reported_at: string | null
  }
  /** Null with matches_redacted: the session lacks commitments:read. */
  match_state: TxMatchState | null
  matches: TransactionMatchLink[] | null
  matches_redacted: boolean
  /** S5-API: the transfer mark (null: none), whether it is in a possible own-transfer pair, and its category. Absent from servers before it. */
  transfer_mark?: Omit<TransferMark, 'transaction_id'> | null
  possible_own_transfer?: boolean
  /** Who left it out of the money figures as a move between own accounts; null when it counts. */
  own_transfer_left_out?: 'mark' | 'person' | 'assistant' | null
  /** Null with category_redacted (no organisation:read). */
  category?: TransactionCategory | null
  category_redacted?: boolean
  presentation: Presentation
  links: { self: string; payment_matches: string; merchant: string }
}

export type TxOrder = 'oldest' | 'amount_asc' | 'amount_desc'
export type TxTransferFilter = 'own_transfer' | 'not_own_transfer' | 'possible' | 'left_out'

/** The filters and sort of the transaction list: the address carries them (/transactions?account=...). */
export interface TxSearch {
  account?: string
  from?: string
  to?: string
  status?: 'booked' | 'pending'
  reported?: 'yes' | 'no'
  match?: TxMatchState
  direction?: 'in' | 'out'
  /** S5-API filters: the transfer pills, the category and the text search (titles, merchants, branches and bank text). */
  transfer?: TxTransferFilter
  /** An id, or "none": without a category. */
  category?: string
  label?: string
  /** What sort of payment it is. */
  type?: TxKind
  /** Title, branch, category, a label or the kind came from here. */
  origin?: ShownOrigin
  /** The merchant record's transactions (merchant_id in the address; needs merchants:read to be sent). */
  merchant_id?: string
  q?: string
  /** Newest first when absent; amount orders need S5-API. */
  order?: TxOrder
}

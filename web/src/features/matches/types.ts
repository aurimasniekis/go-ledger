// Shapes of /api/v1/payment-matches (OpenAPI PaymentMatch, ADR-0035). Amounts are decimal strings with
// their currency: the UI displays them and never does arithmetic on them (ADR-0005).
import type { Money } from '@/features/month/types'

export type MatchState = 'suggested' | 'confirmed' | 'rejected' | 'reversed'
export type MatchOrigin = 'auto_rule' | 'model_suggestion' | 'user'
export type MatchAction = 'confirm' | 'reject' | 'unmatch' | 'correct' | 'reverse' | 'unconfirm' | 'unreject'
/** How a change came (ADR-0045): a signed-in browser, an API token, an API token through MCP, or the server itself. Null before provenance was recorded. */
export type Via = 'session' | 'token' | 'mcp' | 'system'

/** The undo the server would accept from this person now. 'unreject_group' goes with undo_matches. */
export type MatchUndo = 'none' | 'unconfirm' | 'unreject' | 'unreject_group'

/** A match and the version a group request is based on. */
export interface MatchRef {
  id: string
  version: number
}

export interface Decider {
  kind: string
  user_id: string | null
  via?: Via | null
}

/** The bank fact a match refers to, as the provider reported it. description and counterparty are null without banking:read. */
export interface MatchTransaction {
  source: 'bank'
  id: string
  account_id: string
  provider: string
  booking_status: 'booked' | 'pending'
  amount: Money
  date: string
  booking_date: string | null
  value_date: string | null
  description: string | null
  counterparty: string | null
  no_longer_reported_at: string | null
  superseded_by: string | null
  countable: boolean
}

/** The minimal snapshot a match keeps when its bank transaction was purged (ADR-0082): no bank text. */
export interface PurgedEvidence {
  /** The transaction's signed source amount (a payment is negative). */
  amount: Money
  booking_date: string
  provider: string
  /** True when the transaction counted as money moved when it was purged. */
  counted: boolean
  /** True when the bank had not booked it yet when it was purged (ADR-0128): whether it did is not known. */
  purged_while_pending?: boolean
  purged_at: string
}

export interface MatchEvent {
  action: string
  state: MatchState
  amount: Money
  by: Decider
  reason: string | null
  at: string
  /** On a confirmation made with "This is the payment I recorded" (ADR-0049): the manual records it replaced. */
  replaced_manual_payment_ids?: string[]
  /** On an unconfirm or unmatch: the records that count again. */
  restored_manual_payment_ids?: string[]
}

/** Why a confirmed match needs a person (ADR-0128); null or absent when it does not, or from a server before it. */
export type ReviewReason = 'pending_dropped' | 'amount_changed' | 'already_paid' | 'transaction_not_usable'

export interface PaymentMatch {
  id: string
  occurrence_id: string
  /** Null when the bank transaction was purged; purged_evidence holds the snapshot then. */
  transaction_id: string | null
  amount: Money
  origin: MatchOrigin
  state: MatchState
  counts_as_evidence: boolean
  needs_review: boolean
  /** Confirmed while the bank has not booked the payment: it counts, and the bank can still change or drop it. */
  pending?: boolean
  review_reason?: ReviewReason | null
  /** For a dropped pending payment: the open suggestions for the same due date, one of which may be it. */
  suggested_instead?: string[]
  bank_text_redacted: boolean
  created_by: Decider
  decided_by: Decider | null
  decided_at: string | null
  reason: string | null
  transaction: MatchTransaction | null
  /** Set when the bank transaction was purged (ADR-0082): the match is history and never changes. */
  purged_evidence?: PurgedEvidence | null
  history: MatchEvent[]
  /** Can change while the version does not (a later decision ends it), so it is read again after every decision. */
  undo: MatchUndo
  /** For 'unreject_group', every match rejected together: the body of the unreject-group request. */
  undo_matches: MatchRef[] | null
  version: number
  occurrence_version?: number
  created_at: string
  updated_at: string
}

/** The occurrence a match pays (GET /occurrences/{id}); only what the review shows. */
export interface OccurrenceLite {
  id: string
  commitment_id: string
  month: string
  due_date: string
  amount: Money
  version: number
  cancelled_at: string | null
  /** The occurrence's derived payment state (only what this screen reads). */
  payment?: {
    status: string
    timing?: string | null
    paid_amount?: Money
    /** What is still due, as the server works it out. */
    outstanding_amount?: Money
    shortfall_amount?: Money
    /** Where the payment comes from: confirmed bank matches, manual records, and a status set by hand. */
    bank_evidence_count?: number
    manual_evidence_count?: number
    override?: { status: 'paid' | 'unpaid'; applied: boolean } | null
  }
}

export interface MatchingRunResult {
  candidates: number
  confirmed: number
  suggested: number
  dropped: number
  skipped: number
  /** True when the matching rules were not all evaluated in this run (ADR-0072, X2d). */
  rules_incomplete: boolean
  rules_incomplete_reasons: RulesIncompleteReason[]
}

export type RulesIncompleteReason = 'evaluation_budget' | 'time_limit' | 'cancelled' | 'evaluation_errors' | 'rules_skipped'

/** GET /payment-matching/runs/latest: ran is false before the first run since the server started (unknown, not complete). */
export interface LatestMatchingRun {
  ran: boolean
  /** True when the latest run ended with an error: `at` is when it failed and `run` is null (its rule state is not known). */
  failed: boolean
  at: string | null
  run: MatchingRunResult | null
}

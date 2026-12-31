// The decision tasks API (ADR-0067): model suggestions to review and in-app alerts. internal/httpapi/openapi.yaml is the contract.

import type { MatchTransaction } from '@/features/matches/types'

export type SuggestionTask = 'categorisation' | 'label_suggestion'
/** The API state: reverted is an accepted auto-applied suggestion whose effect was taken back. */
export type SuggestionState = 'pending' | 'accepted' | 'rejected' | 'superseded' | 'reverted'
export type SuggestionObjectType = 'transaction' | 'commitment' | 'account' | 'merchant'

export interface ModelRef {
  provider: string
  model: string
  label: string
}
export interface Suggestion {
  id: string
  task: SuggestionTask
  object_type: SuggestionObjectType
  object_id: string
  /** The bank fact of a suggestion about a transaction, for a caller that may read transactions; else null. Absent from an older server. */
  transaction?: MatchTransaction | null
  state: SuggestionState
  suggested_by: ModelRef
  /** "suggested by provider/model": shown as the server words it. */
  provenance: string
  response_id: string | null
  decision: { choice: string | null; choices: string[]; confidence: string | null }
  auto_apply: boolean
  /** The task's auto-apply minimum confidence when this was made (exact decimal text); null when auto-apply was off. Absent from an older server. */
  auto_apply_floor?: string | null
  /** Auto-apply was on and the model's choice was below the floor: an ordinary pending suggestion. Absent from an older server. */
  auto_apply_blocked?: boolean
  reversal: { by: { kind: 'user' | 'token' | 'system'; user_id: string | null }; at: string } | null
  created_at: string
  decided_at: string | null
  version: number
}

/** Why a task can or cannot be run now (ADR-0120). A run uses the same words, and more, for why it ended. */
export type RunTaskState = 'ready' | 'task_off' | 'paused' | 'unavailable' | 'no_consent' | 'no_candidates' | 'too_many_candidates' | 'monthly_limit'
export type RunStopReason = Exclude<RunTaskState, 'ready'> | 'completed' | 'stopped' | 'settings_changed' | 'provider_failing' | 'interrupted' | 'error'
/** Transactions nothing is sent for, counted by reason. */
export type RunSkipped = Partial<Record<string, number>>

export interface RunTaskPreview {
  task: SuggestionTask
  state: RunTaskState
  eligible: number
  will_ask: number
  skipped: RunSkipped
  requests_used: number
  requests_limit: number
  requests_left: number
  auto_apply: boolean
  routes: (ModelRef & { fields: string[] })[]
}
export interface RunPreview {
  from: string | null
  transactions: number
  tasks: RunTaskPreview[]
}
export interface RunTask {
  task: SuggestionTask
  planned: number
  /** The number the start was given for this task; planned is lower when fewer were left. */
  confirmed: number | null
  total: number
  done: number
  asked: number
  suggested: number
  applied: number
  failed: number
  skipped: RunSkipped
  stopped: RunStopReason | null
  /** The latest refused question, or null. */
  refusal: RunRefusal | null
}
export interface RunRefusal {
  reason: 'model_not_found' | 'key_refused' | 'spend_limit' | 'request_refused' | 'refused'
  http_status: number | null
  provider: string
  model: string
  /** The server's plain words: what was refused and what to do. */
  message: string
}
export interface SuggestionRun {
  id: string
  state: 'running' | 'stopping' | 'finished'
  from: string | null
  started_at: string
  finished_at: string | null
  tasks: RunTask[]
}
export interface LatestRun {
  ran: boolean
  run: SuggestionRun | null
}

/** One of the kinds GET /alert-kinds lists. */
export type AlertKind = string
export type AlertState = 'open' | 'dismissed' | 'resolved'
export interface Alert {
  id: string
  kind: AlertKind
  object_type: 'bank_connection' | 'bank_account' | 'commitment' | 'occurrence' | 'commitment_proposal' | 'budget' | 'merchant' | 'transaction' | 'job' | 'expected_income'
  object_id: string
  /** Exact values with their currencies, as text. */
  facts: Record<string, string>
  /** Ledger's own wording of the facts. */
  message: string
  /** What it is about, named; null when there is nothing to name or it may not be told. */
  subject?: { name: string; commitment_id?: string; every_months?: number; logo_url?: string; icon?: string; color?: string } | null
  /** Optional extra wording from a model, never a replacement for message. */
  model_text: (ModelRef & { text: string; provenance: string }) | null
  state: AlertState
  created_at: string
  closed_at: string | null
  version: number
}

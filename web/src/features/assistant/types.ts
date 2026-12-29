// Shapes of the assistant's API (ADR-0122; internal/httpapi/openapi.yaml, tag "assistant").
import type { Remembered, SortedTransaction, SortingRun } from '@/features/sorting/types'

export interface Assistant {
  enabled: boolean
  /** "ready", or why it does not read. */
  reason: string
  until: string | null
  model: string
  credential: 'api_key' | 'oauth_token' | ''
  key_set: boolean
  token_set: boolean
  after_refresh: boolean
  program: { version: string | null; state: string }
  /** Transactions nobody read: new ones came since the consent, old ones wait for a run. */
  waiting: { new: number; old: number; tried?: number }
  /** Transactions sent, repeats counted. Costs are US dollars, as Claude Code reports them; a session without a report counts as its maximum. */
  usage: { today: number; daily_limit: number; month: number; monthly_cost: string; monthly_cost_limit: string }
  run: SortingRun | null
}

export interface AssistantTerms {
  sends: { id: string; by_program: boolean }[]
  text_version: number
  consent: { fields: string[]; text_version: number; granted_at: string } | null
  /** The consent covers what is sent now. */
  covers: boolean
}

export interface QuestionOption {
  type: 'category' | 'label' | 'kind' | 'text'
  id: string | null
  name: string
}
export interface Question {
  transaction: SortedTransaction
  question: string
  options: QuestionOption[]
  asked_at: string
}
export interface Answered {
  option: QuestionOption
  remembered: Remembered | null
}

export type SortedBy = 'rule' | 'assistant' | 'person'
export interface SortingResult extends SortedTransaction {
  by: SortedBy
  rule_id: string | null
  run_id: string | null
  /** What a rule or the assistant had said before the person chose, and which of the two; null for a payment's commitment. */
  said_category_id: string | null
  said_by: 'rule' | 'assistant' | null
  new_merchant: boolean
  new_label_ids: string[]
}
export interface SortingResults {
  month: string
  counts: { transactions: number; rules: number; assistant: number; person: number; asked: number }
  items: SortingResult[]
  next_cursor: string | null
}

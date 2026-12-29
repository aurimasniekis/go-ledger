// Shapes of the sorting API (ADR-0122, ADR-0123; internal/httpapi/openapi.yaml, tag "sorting"). Amounts are decimal
// strings with their currency.
import type { Money } from '@/features/month/types'

export interface SortingMatch {
  merchant_id?: string | null
  words?: string | null
  direction?: 'in' | 'out' | null
  amount_from?: Money | null
  amount_below?: Money | null
}
export interface SortingSet {
  category_id?: string | null
  label_ids?: string[]
  title?: string | null
  merchant_id?: string | null
}
export interface RuleFields {
  match: SortingMatch
  set: SortingSet
}
export interface SortingRule extends RuleFields {
  id: string
  enabled: boolean
  merchant_name: string | null
  set_merchant_name: string | null
  made_by: 'person' | 'learned'
  /** Transactions that hold a value of this rule now. */
  used: number
  version: number
}
export interface RuleProposal extends RuleFields {
  merchant_name: string
  choices: number
}

/** An amount that tells two of the person's categories apart at one merchant. */
export interface SortingLimit {
  at: Money
  below_category_id: string
  from_category_id: string
  rounder: { at: Money; wrong: number; example_amount: Money } | null
}

export interface SortedTransaction {
  id: string
  date: string
  /** The bank's own text. */
  text: string
  amount: Money
  title: string | null
  branch: string | null
  kind: string | null
  merchant_id: string | null
  merchant_name: string | null
  category_id: string | null
  category_origin: string | null
  label_ids: string[]
}

export interface TriedTransaction {
  transaction: SortedTransaction
  /** changes, fits, kept (a person set it) or other_rule. */
  verdict: 'changes' | 'fits' | 'kept' | 'other_rule'
  /** Which of the tried rules matches, counted from 0. */
  rule: number
  category_id: string | null
  /** A person chose another category than the rule would give. */
  differs: boolean
}
export interface RulePreview {
  changes: number
  fits: number
  kept: number
  other_rule: number
  limit: SortingLimit | null
  items: TriedTransaction[]
  truncated: boolean
}

export type RunKind = 'rules' | 'assistant'
export interface SortingRun {
  id: string
  kind: RunKind
  trigger: string
  state: string
  reason: string | null
  planned: number
  done: number
  changed: number
  started_at: string
  ended_at: string | null
  undone_at: string | null
}
export interface RunScope {
  kind: RunKind
  rule_ids?: string[]
  from?: string
}
export interface RunCount {
  transactions: number
  /** How many of them the assistant's daily limit leaves for today. */
  today: number
}
export interface UndoResult {
  restored: number
  left: number
  removed: number
  kept: number
}

/** What Ledger made of a category a person set: a rule, or rules it offers. */
export interface Remembered {
  rule: SortingRule | null
  proposed: RuleFields[]
  limit: SortingLimit | null
  replaces: string[]
}

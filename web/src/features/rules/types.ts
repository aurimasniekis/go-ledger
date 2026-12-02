// The matching rule object of /api/v1/rules (task X2b, ADR-0072; internal/httpapi/openapi.yaml is the contract).
export interface MatchingRule {
  id: string
  name: string
  /** Can hold bank-text fragments such as a payee name: shown only to people holding rules:read. */
  expression: string
  purpose: 'matching'
  confirming: boolean
  priority: number
  enabled: boolean
  archived: boolean
  archived_at: string | null
  version: number
  created_at: string
  updated_at: string
  /** The rule's outcome in the latest matching run that evaluated it (ADR-0106); null when no run has. */
  last_run: MatchingRuleLastRun | null
}

export type RuleRunOutcome = 'complete' | 'incomplete' | 'failed'
export type RuleRunReason = 'evaluation_budget' | 'time_limit' | 'cancelled' | 'evaluation_errors' | 'not_compiled' | 'run_failed'

/**
 * One rule's outcome in a matching run (ADR-0106). The counts are of candidate pairs (a bank transaction and a commitment
 * occurrence) and are null when the outcome is failed; a match is a candidate, never a payment.
 */
export interface MatchingRuleLastRun {
  at: string
  /** The rule's version the run evaluated: lower than the rule's version when it changed since. */
  rule_version: number
  outcome: RuleRunOutcome
  evaluated: number | null
  matched: number | null
  errors: number | null
  /** Empty exactly when complete, in the server's order. */
  reasons: RuleRunReason[]
}

/** The sample pair a dry run is asked about: every member is a string, amounts are exact decimals. */
export interface RuleSample {
  expression: string
  transaction: { amount: string; currency: string; date: string; status: string; description: string; counterparty: string }
  occurrence: { commitment: string; amount: string; currency: string; due_date: string; planned_date: string }
}

export interface RuleEvaluation {
  matched: boolean
  error: string | null
}

/** Limits the server enforces (internal/domain/rules): shown as hints; the server stays the judge. */
export const MAX_NAME = 120
export const MAX_EXPRESSION = 1000
export const MAX_PRIORITY = 1000

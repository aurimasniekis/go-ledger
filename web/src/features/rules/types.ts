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

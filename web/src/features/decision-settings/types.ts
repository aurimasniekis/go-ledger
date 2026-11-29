// The decision settings API (ADR-0066 points 8 and 23; S8 and S9). internal/httpapi/openapi.yaml is the contract.

export const PROVIDERS = ['openrouter', 'openai', 'anthropic', 'typesafe'] as const
export type ProviderName = (typeof PROVIDERS)[number]
export const TASKS = ['categorisation', 'label_suggestion', 'alerts', 'payment_matching'] as const
export type TaskName = (typeof TASKS)[number]
export type ObjectKind = 'decision-providers' | 'decision-tasks'

export type SettingSource = 'default' | 'api' | 'captured' | 'yaml' | 'environment' | 'dotenv' | 'flag' | 'file'

export interface ApplyState {
  state: 'applied' | 'failed' | 'restart_required'
  /** A stable error code, never a value. */
  code?: string
  at?: string
}

/** What every settings object carries besides its members. */
export interface SettingsMeta {
  version: number
  updated_at: string | null
  sources: Record<string, SettingSource>
  pinned: string[]
  apply_state: ApplyState
}

export interface DecisionProviderSettings extends SettingsMeta {
  api_key_set: boolean
  api_key_set_at: string | null
  api_key_source?: 'api' | 'environment' | 'dotenv' | 'file'
  api_key_state?: 'ok' | 'unreadable'
  /** openrouter only. */
  allowed_upstreams?: string[]
}

export interface DecisionTaskSettings extends SettingsMeta {
  enabled: boolean
  provider: string
  model: string
  capability: string
  timeout: string
  monthly_requests: number
  retries: number
  auto_apply: boolean
  /** Exact decimal text in (0, 1]; absent from an older server (the default is 0.90). */
  auto_apply_min_confidence?: string
  fields: string[]
  fallback: string[]
  /** Read-only, computed by the server (S8f): what the runner sends on the main route. Absent from an older server. */
  effective_fields?: string[]
  /** Read-only: the main route first, then each fallback. Absent from an older server. */
  effective_fields_by_route?: { route: string; fields: string[] }[]
}

export interface ObjectSummary {
  name: string
  version: number
  updated_at: string | null
  pinned: boolean
  apply_state: ApplyState
}

export type Attestation = 'no_data_collection' | 'zdr_only'

export interface Actor {
  kind: 'user' | 'token' | 'system'
  user_id: string | null
  via: 'session' | 'token' | 'mcp' | 'system' | null
}

export interface DecisionConsent {
  id: string
  provider: ProviderName
  purpose: TaskName
  terms: string
  fields: string[]
  attestations: Attestation[]
  state: 'active' | 'revoked'
  granted_by: Actor
  granted_at: string
  revoked_by: Actor | null
  revoked_at: string | null
  version: number
}

export interface GrantConsent {
  provider: ProviderName
  purpose: TaskName
  terms: string
  fields: string[]
  attestations?: Attestation[]
}

// Shapes of the runtime settings routes (internal/httpapi/openapi.yaml: SettingsGroup*, DeploymentSetting; ADR-0066).
export type SettingsSource = 'default' | 'api' | 'captured' | 'yaml' | 'environment' | 'dotenv' | 'flag' | 'file'

export interface ApplyState {
  state: 'applied' | 'failed' | 'restart_required'
  /** A stable error code, never a value. */
  code?: string
  at?: string
}

export interface SettingsGroupSummary {
  group: string
  grant: 'settings' | 'integrations'
  version: number
  updated_at: string | null
  pinned: boolean
  apply_state: ApplyState
}

/**
 * One group: the effective value of every member as a top-level member (dotted names are flat), the read-only
 * companions of each secret (<name>_set, _set_at, _source, _state) and the metadata below. A secret's value is never sent.
 */
export interface SettingsGroup {
  version: number
  updated_at: string | null
  /** Where each member's effective value comes from. */
  sources: Record<string, SettingsSource>
  /** The members a configuration layer sets: a write to one is refused (409 setting_pinned). */
  pinned: string[]
  apply_state: ApplyState
  [member: string]: unknown
}

export interface DeploymentSetting {
  key: string
  source: Exclude<SettingsSource, 'api' | 'captured'>
  /** Absent for secrets, secret-file paths and application identifiers. */
  value?: unknown
  /** For a withheld value: whether it has one. */
  set?: boolean
}

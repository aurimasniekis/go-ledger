// The bank application routes (internal/httpapi/openapi.yaml: BankApplication, BankApplicationCreate, BankApplicationPatch).
import type { BankApplication } from '@/features/banking/types'
import type { ApplyState } from '@/features/settings/types'

export interface ManagedApplication extends Omit<BankApplication, 'enabled'> {
  /** The stable key of a stored application; null for a configured one. The name is the address. */
  id: string | null
  enabled: boolean
  /** The application id from the provider's control panel; null for a configured application (config-only). */
  app_id: string | null
  /** The application's own API address; null: the shared banking address. */
  base_url: string | null
  source: 'config' | 'api'
  private_key_set: boolean
  private_key_set_at: string | null
  private_key_state: 'ok' | 'unreadable' | null
  /** SHA-256 (hex) of the public half of the private key: compare it with the provider's control panel. */
  public_key_sha256: string
  apply_state: ApplyState
  /** Null for a configured application. */
  version: number | null
  created_at: string | null
  updated_at: string | null
}

export interface ApplicationDraft {
  name: string
  mode: 'app' | 'developer'
  environment: 'production' | 'sandbox'
  app_id: string
  base_url: string
  enabled: boolean
  /** Write-only: lives in the dialog's state, is sent once and never rendered back. */
  private_key: string
}

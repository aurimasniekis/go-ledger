import type { DecisionConsent, DecisionProviderSettings, DecisionTaskSettings } from './types'

export const provider = (over: Partial<DecisionProviderSettings> = {}): DecisionProviderSettings => ({
  version: 1, updated_at: null, sources: { api_key: 'default' }, pinned: [], apply_state: { state: 'applied' }, api_key_set: false, api_key_set_at: null, ...over,
})

export const task = (over: Partial<DecisionTaskSettings> = {}): DecisionTaskSettings => ({
  version: 1, updated_at: null, sources: { enabled: 'default', provider: 'default', model: 'default', fields: 'default' }, pinned: [], apply_state: { state: 'applied' },
  enabled: false, provider: '', model: '', capability: '', timeout: '30s', monthly_requests: 500, retries: 1, auto_apply: false, auto_apply_min_confidence: '0.90', fields: [], fallback: [], ...over,
})

export const consent = (over: Partial<DecisionConsent> = {}): DecisionConsent => ({
  id: '01JD3Y4C8V9M2Q7W5R6T0XZC01', provider: 'openrouter', purpose: 'categorisation', terms: 'ledger-ui-consent-statement-1', fields: ['description', 'amount'], attestations: ['zdr_only'],
  state: 'active', granted_by: { kind: 'user', user_id: 'u1', via: 'session' }, granted_at: '2026-11-20T09:00:00Z', revoked_by: null, revoked_at: null, version: 1, ...over,
})

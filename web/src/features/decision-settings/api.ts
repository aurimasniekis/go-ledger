import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { usePagedList } from '@/lib/paged'
import type { DecisionConsent, DecisionProviderSettings, DecisionTaskSettings, GrantConsent, ObjectKind } from './types'

/** Every cached query of these screens starts with this key, so one invalidation reloads them all. */
export const decisionSettingsKey = ['decision-settings'] as const

const enc = encodeURIComponent
const path = (kind: ObjectKind, name: string) => `/api/v1/${kind}/${enc(name)}`

type SettingsFor<K extends ObjectKind> = K extends 'decision-providers' ? DecisionProviderSettings : DecisionTaskSettings

/** One provider or task: effective values, the source of each, pins, version and apply state. The object always exists. */
export function useDecisionObject<K extends ObjectKind>(kind: K, name: string) {
  return useQuery({
    queryKey: [...decisionSettingsKey, kind, name],
    queryFn: ({ signal }) => apiFetch<SettingsFor<K>>(path(kind, name), { signal }),
  })
}

/**
 * A merge patch carrying the version the person saw. Every write is sensitive: a session without a recent
 * authentication gets the re-authentication prompt (the API client retries once), a token needs the root token.
 */
export function usePatchDecisionObject(kind: ObjectKind, name: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { version: number; patch: Record<string, unknown> }) =>
      apiFetch<DecisionProviderSettings | DecisionTaskSettings>(path(kind, name), { method: 'PATCH', json: { ...v.patch, version: v.version } }),
    // A refused write may mean the object changed elsewhere: reload either way.
    onSettled: () => qc.invalidateQueries({ queryKey: decisionSettingsKey }),
  })
}

/** Removes every stored member that nothing pins, so each falls back to configuration or the default; a stored key is cleared too. */
export function useResetDecisionObject(kind: ObjectKind, name: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (version: number) => apiFetch(path(kind, name), { method: 'DELETE', headers: { 'If-Match': `"${version}"` } }),
    onSettled: () => qc.invalidateQueries({ queryKey: decisionSettingsKey }),
  })
}

export const consentsKey = [...decisionSettingsKey, 'consents'] as const

/** Every consent, active and revoked, oldest first: also the history of what was allowed. */
export function useConsents() {
  return usePagedList<DecisionConsent>(consentsKey, '/api/v1/decision-consents')
}

export function useGrantConsent() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: GrantConsent) => apiFetch<DecisionConsent>('/api/v1/decision-consents', { method: 'POST', json: body }),
    onSettled: () => qc.invalidateQueries({ queryKey: decisionSettingsKey }),
  })
}

/** Ends a consent once; it is never reinstated (grant a new one). */
export function useRevokeConsent() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiFetch<DecisionConsent>(`/api/v1/decision-consents/${enc(id)}/revoke`, { method: 'POST', json: {} }),
    onSettled: () => qc.invalidateQueries({ queryKey: decisionSettingsKey }),
  })
}

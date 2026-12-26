import { useQueries, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { useSave } from '@/lib/saves'
import { usePagedList } from '@/lib/paged'
import type { DecisionConsent, DecisionProviderSettings, DecisionTaskSettings, GrantConsent, ObjectKind } from './types'

/** Every cached query of these screens starts with this key, so one invalidation reloads them all. */
export const decisionSettingsKey = ['decision-settings'] as const

const enc = encodeURIComponent
const path = (kind: ObjectKind, name: string) => `/api/v1/${kind}/${enc(name)}`
export const decisionObjectPath = path

type SettingsFor<K extends ObjectKind> = K extends 'decision-providers' ? DecisionProviderSettings : DecisionTaskSettings

const objectKey = (kind: ObjectKind, name: string) => [...decisionSettingsKey, kind, name] as const

/** Every provider or every task: effective values, the source of each, pins, version and apply state. The objects always exist. */
export function useDecisionObjects<K extends ObjectKind, N extends string>(kind: K, names: readonly N[]) {
  const queries = useQueries({
    queries: names.map((name) => ({
      queryKey: objectKey(kind, name),
      queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<SettingsFor<K>>(path(kind, name), { signal }),
    })),
  })
  return names.map((name, i) => ({ name, query: queries[i]! }))
}
/** One provider or task with its query. */
export type Loaded<K extends ObjectKind, N extends string = string> = ReturnType<typeof useDecisionObjects<K, N>>[number]

/**
 * A merge patch carrying the version the person saw. Every write is sensitive: a session without a recent
 * authentication gets the re-authentication prompt (the API client retries once), a token needs the root token.
 */
export function usePatchDecisionObject(kind: ObjectKind, name: string, what = 'The change') {
  const qc = useQueryClient()
  return useSave({
    what,
    // A key travels in the variables: they are dropped as soon as nothing shows the mutation.
    gcTime: 0,
    // A key cannot be found again in what the server shows, so a save with one is not compared.
    sends: (v) => ('api_key' in v.patch ? undefined : { version: v.version, values: v.patch }),
    // leaveTold: the save of an open form (lib/sheet-form), whose own edits need no second question on the way to the provider.
    mutationFn: (v: { version: number; patch: Record<string, unknown>; leaveTold?: boolean }) =>
      apiFetch<DecisionProviderSettings | DecisionTaskSettings>(path(kind, name), { method: 'PATCH', json: { ...v.patch, version: v.version }, leaveTold: v.leaveTold }),
    onSuccess: (saved) => qc.setQueryData(objectKey(kind, name), saved),
    // A refused write may mean the object changed elsewhere: reload either way.
    onSettled: () => void qc.invalidateQueries({ queryKey: decisionSettingsKey }),
  })
}

/** Removes every stored member that nothing pins, so each falls back to configuration or the default; a stored key is cleared too. */
export function useResetDecisionObject(kind: ObjectKind, name: string) {
  const qc = useQueryClient()
  return useSave({
    what: 'The reset',
    mutationFn: (version: number) => apiFetch(path(kind, name), { method: 'DELETE', headers: { 'If-Match': `"${version}"` } }),
    onSettled: () => void qc.invalidateQueries({ queryKey: decisionSettingsKey }),
  })
}

export const consentsKey = [...decisionSettingsKey, 'consents'] as const

/** Every consent, active and revoked, oldest first: also the history of what was allowed. */
export function useConsents() {
  return usePagedList<DecisionConsent>(consentsKey, '/api/v1/decision-consents')
}

export function useGrantConsent() {
  const qc = useQueryClient()
  return useSave({
    what: 'The consent',
    mutationFn: (body: GrantConsent) => apiFetch<DecisionConsent>('/api/v1/decision-consents', { method: 'POST', json: body, leaveTold: true }),
    onSettled: () => void qc.invalidateQueries({ queryKey: decisionSettingsKey }),
  })
}

/** Ends a consent once; it is never reinstated (grant a new one). */
export function useRevokeConsent() {
  const qc = useQueryClient()
  return useSave({
    what: 'The revocation',
    mutationFn: (id: string) => apiFetch<DecisionConsent>(`/api/v1/decision-consents/${enc(id)}/revoke`, { method: 'POST', json: {} }),
    onSettled: () => void qc.invalidateQueries({ queryKey: decisionSettingsKey }),
  })
}

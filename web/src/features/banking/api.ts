import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { usePagedList } from '@/lib/paged'
import type { BankApplication, BankConnection, BankInstitution, ConsentStart } from './types'

export const REFRESH_POLL_MS = 3000
export const connectionsKey = ['bank-connections'] as const
/** The mutation key of a refresh on request: the page shows a bank as refreshing while one is not answered. Its variable is the connection's id. */
export const refreshKey = ['bank-refresh'] as const
const base = '/api/v1/bank-connections'
export const connectionPath = (id: string) => `${base}/${encodeURIComponent(id)}`

export function useConnections(enabled = true) {
  // While a refresh is still running in the background (D40.4) the list is polled until it ends.
  return usePagedList<BankConnection>(connectionsKey, base, {}, { enabled, refetchInterval: (pages) => (pages.some((p) => p.items.some((c) => c.refresh_running)) ? REFRESH_POLL_MS : false) })
}

/** One connection, polled while its refresh is still running (the return page after the first fetch). */
export function useConnection(id: string, enabled: boolean) {
  return useQuery({
    queryKey: [...connectionsKey, 'one', id],
    enabled,
    queryFn: () => apiFetch<BankConnection>(`${base}/${encodeURIComponent(id)}`),
    refetchInterval: (q) => (q.state.status === 'error' || (q.state.data && !q.state.data.refresh_running) ? false : REFRESH_POLL_MS),
  })
}

export function useApplications(enabled = true) {
  return useQuery({
    queryKey: ['bank-applications'],
    enabled,
    // A disabled application is listed too, but cannot start a connection or list institutions: the connect flow offers enabled ones only.
    queryFn: () => apiFetch<{ items: BankApplication[] }>('/api/v1/bank-applications').then((r) => r.items.filter((a) => a.enabled !== false)),
  })
}

export function listInstitutions(application: string, country: string): Promise<BankInstitution[]> {
  return apiFetch<{ items: BankInstitution[] }>(
    `/api/v1/bank-applications/${encodeURIComponent(application)}/institutions?country=${encodeURIComponent(country)}`,
  ).then((r) => r.items)
}

export function startConnection(body: { application: string; institution_id: string; country: string }): Promise<ConsentStart> {
  return apiFetch<ConsentStart>(base, { method: 'POST', json: body })
}

export function reconnect(id: string): Promise<ConsentStart> {
  return apiFetch<ConsentStart>(`${base}/${encodeURIComponent(id)}/reconnect`, { method: 'POST' })
}

/** Refreshes now. A 200 answer can still carry a failed run: read last_refresh_run. */
export function refresh(id: string): Promise<BankConnection> {
  return apiFetch<BankConnection>(`${base}/${encodeURIComponent(id)}/refresh`, { method: 'POST' })
}

export function disconnect(c: Pick<BankConnection, 'id' | 'version'>): Promise<BankConnection> {
  return apiFetch<BankConnection>(`${base}/${encodeURIComponent(c.id)}/disconnect`, { method: 'POST', headers: { 'If-Match': `"${c.version}"` } })
}

/** What the bank's redirect brought back; the code is sent once and never kept. */
export function completeConsent(body: { state: string; code?: string; error?: string }): Promise<BankConnection> {
  return apiFetch<BankConnection>(`${base}/complete`, { method: 'POST', json: body })
}

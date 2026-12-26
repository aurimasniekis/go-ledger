import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import type { ManagedApplication } from './types'

/** Under the key of the connect flow's list, so one invalidation refreshes both. */
export const managedKey = ['bank-applications', 'managed'] as const
const base = '/api/v1/bank-applications'

export function useManagedApplications() {
  return useQuery({
    queryKey: managedKey,
    queryFn: ({ signal }) => apiFetch<{ items: ManagedApplication[] }>(base, { signal }).then((r) => r.items),
  })
}

export const applicationPath = (name: string) => `${base}/${encodeURIComponent(name)}`

/** body may hold the write-only private key: it is only ever passed to the request. leaveTold: the save of the open form (lib/sheet-form). */
export const createApplication = (body: Record<string, unknown>) => apiFetch<ManagedApplication>(base, { method: 'POST', json: body, leaveTold: true })

export const updateApplication = (name: string, version: number, patch: Record<string, unknown>, o?: { leaveTold: boolean }) =>
  apiFetch<ManagedApplication>(`${base}/${encodeURIComponent(name)}`, { method: 'PATCH', headers: { 'If-Match': `"${version}"` }, json: patch, ...o })

export const deleteApplication = (name: string, version: number) =>
  apiFetch<void>(`${base}/${encodeURIComponent(name)}`, { method: 'DELETE', headers: { 'If-Match': `"${version}"` } })

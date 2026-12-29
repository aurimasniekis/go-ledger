import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { usePagedList } from '@/lib/paged'
import type { Page } from '@/lib/types'
import { bankDataKey } from '@/features/bank-data/api'
import type { BankTransaction } from '@/features/bank-data/types'
import type { Decision, ListedMerchantRecord, MergeResult, MerchantLogo, MerchantRecord, MerchantSource, TransactionMerchant } from './types'

/** Every cached query of the merchant screens starts with this key, so one invalidation reloads them all. */
export const merchantsKey = ['merchants'] as const
export const merchantKey = (id: string) => [...merchantsKey, 'item', id] as const
export const txMerchantKey = (txId: string) => [...merchantsKey, 'transaction', txId] as const

const base = '/api/v1/merchants'
const enc = encodeURIComponent
const ifMatch = (m: Pick<MerchantRecord, 'version'>) => ({ 'If-Match': `"${m.version}"` })

/** Merchant records, cursor-paged. Archived ones (and merged ones, which are archived) only when asked. */
export function useMerchants(includeArchived: boolean, enabled = true) {
  return usePagedList<ListedMerchantRecord>([...merchantsKey, 'list'], base, { archived: includeArchived ? 'true' : undefined }, { enabled })
}

export function useMerchant(id: string, enabled = true) {
  return useQuery({ queryKey: merchantKey(id), enabled, queryFn: ({ signal }) => apiFetch<ListedMerchantRecord>(`${base}/${enc(id)}`, { signal }) })
}

/** How many of a merchant's newest transactions its record shows. */
export const RECENT_LIMIT = 5

/**
 * A merchant's newest countable transactions (ADR-0105: booked, still reported, not superseded, so each payment once),
 * newest first. Needs merchants:read (the filter) and connections:read (the list). Under the bank-data transactions
 * prefix, so a change to bank data refetches it.
 */
export function useMerchantTransactions(merchantId: string, enabled = true) {
  return useQuery({
    queryKey: [...bankDataKey, 'transactions', 'merchant', merchantId, RECENT_LIMIT],
    enabled,
    queryFn: async ({ signal }) => {
      const q = new URLSearchParams({ merchant_id: merchantId, countable: 'true', limit: String(RECENT_LIMIT) })
      return (await apiFetch<Page<BankTransaction>>(`/api/v1/transactions?${q.toString()}`, { signal })).items
    },
  })
}

export const getMerchant = (id: string) => apiFetch<MerchantRecord>(`${base}/${enc(id)}`)
export const createMerchant = (body: { display_name: string; aliases?: string[] }) => apiFetch<MerchantRecord>(base, { method: 'POST', json: body })
export const renameMerchant = (m: MerchantRecord, displayName: string) => apiFetch<MerchantRecord>(`${base}/${enc(m.id)}`, { method: 'PATCH', headers: ifMatch(m), json: { display_name: displayName } })
/** Its website, which its logo is looked up by; null takes it away. */
export const setMerchantDomain = (m: MerchantRecord, domain: string | null) => apiFetch<MerchantRecord>(`${base}/${enc(m.id)}`, { method: 'PATCH', headers: ifMatch(m), json: { domain } })
/** Looks for the logo again, now. */
export const refreshMerchantLogo = (id: string) => apiFetch<MerchantLogo>(`${base}/${enc(id)}/logo/refresh`, { method: 'POST' })
/** Takes the logo away; it is not looked up again until it is asked for. */
export const removeMerchantLogo = (id: string) => apiFetch<void>(`${base}/${enc(id)}/logo`, { method: 'DELETE' })
export const archiveMerchant = (m: MerchantRecord, archive: boolean) =>
  apiFetch<MerchantRecord>(`${base}/${enc(m.id)}/${archive ? 'archive' : 'unarchive'}`, { method: 'POST', headers: ifMatch(m), json: {} })
export const deleteMerchant = (m: MerchantRecord) => apiFetch<void>(`${base}/${enc(m.id)}`, { method: 'DELETE', headers: ifMatch(m) })
export const addAlias = (m: MerchantRecord, name: string) => apiFetch<MerchantRecord>(`${base}/${enc(m.id)}/aliases`, { method: 'POST', json: { name } })
export const removeAlias = (m: MerchantRecord, aliasId: string) => apiFetch<MerchantRecord>(`${base}/${enc(m.id)}/aliases/${enc(aliasId)}`, { method: 'DELETE' })
/** Merges `from` into `into` (the remaining merchant, whose version is the If-Match), refused when either has changed. */
export const mergeMerchants = (into: MerchantRecord, from: MerchantRecord) =>
  apiFetch<MergeResult>(`${base}/${enc(into.id)}/merge`, { method: 'POST', headers: ifMatch(into), json: { merchant_id: from.id, merchant_version: from.version } })

/** The merchant of a bank transaction, read only when asked (enabled): a long list must not fetch one request per row. */
export function useTransactionMerchant(txId: string, enabled: boolean) {
  return useQuery({ queryKey: txMerchantKey(txId), enabled, queryFn: ({ signal }) => apiFetch<TransactionMerchant>(`/api/v1/transactions/${enc(txId)}/merchant`, { signal }) })
}
export const reviewTransactionMerchant = (txId: string, body: { decision: Decision; name?: string; merchant_id?: string }) =>
  apiFetch<TransactionMerchant>(`/api/v1/transactions/${enc(txId)}/merchant/review`, { method: 'PUT', json: body })
export const clearTransactionMerchantReview = (txId: string) => apiFetch<TransactionMerchant>(`/api/v1/transactions/${enc(txId)}/merchant/review`, { method: 'DELETE' })

/** What each identification source is and the attribution its licence asks to be shown with its answers. */
export function useMerchantSources(enabled = true) {
  return useQuery({ queryKey: [...merchantsKey, 'sources'], enabled, staleTime: 60_000, queryFn: async () => (await apiFetch<{ sources: MerchantSource[] }>(`${base}/sources`)).sources })
}

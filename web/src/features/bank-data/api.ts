import { useQuery, type InfiniteData, type QueryClient } from '@tanstack/react-query'
import { apiFetch, isGone } from '@/lib/api'
import { usePagedList } from '@/lib/paged'
import type { Page } from '@/lib/types'
import { isULID } from '@/lib/ulid'
import { useLoadAll } from '@/features/organisation/api'
import { NO_CATEGORY } from './address-ids'
import { merchantFilter } from './merchant-filter'
import type { BalanceSnapshot, BankAccountEntry, BankTransaction, Presentation, TransferMark, TransferMarkValue, TxSearch } from './types'

/** Every cached query of these screens starts with this key. */
export const bankDataKey = ['bank-data'] as const

const accountsPath = '/api/v1/bank-accounts'

/** Every imported account (a personal-sized set): loaded page after page, so the freshness shown covers all of them. */
export function useBankAccounts(enabled = true) {
  const q = usePagedList<BankAccountEntry>([...bankDataKey, 'accounts'], accountsPath, undefined, { enabled })
  useLoadAll(q)
  return q
}

export function useBankAccount(id: string) {
  return useQuery({ queryKey: [...bankDataKey, 'account', id], queryFn: () => apiFetch<BankAccountEntry>(`${accountsPath}/${encodeURIComponent(id)}`) })
}

/** The stored balance snapshots of one account, newest first (append-only history). */
export function useBalanceHistory(id: string) {
  return usePagedList<BalanceSnapshot>([...bankDataKey, 'balances', id], `${accountsPath}/${encodeURIComponent(id)}/balances`)
}

/**
 * What this session may filter by: the match state needs commitments:read, the text search banking:read and the filters by
 * category, label and origin organisation:read. The server refuses a filter sent without its grant (403), and a filter from the address
 * (a shared link, an older bookmark) must not turn the whole list into that refusal, so it is left out instead.
 */
export interface TxGrants {
  match: boolean
  search: boolean
  category: boolean
  merchant: boolean
}

/** The server's query parameters for the address filters; a filter the session may not use is never sent (TxGrants). */
export function txParams(s: TxSearch, can: TxGrants): Record<string, string | string[] | undefined> {
  return {
    // A refused id is never sent (resource.ValidID): the list and the counts then show what the address can ask for.
    account_id: isULID(s.account) ? s.account : undefined,
    'date[gte]': s.from,
    'date[lte]': s.to,
    status: s.status,
    reported: s.reported === 'yes' ? 'true' : s.reported === 'no' ? 'false' : undefined,
    match_state: can.match ? s.match : undefined,
    direction: s.direction,
    // The transfer, category and text filters (ADR-0099).
    transfer: s.transfer,
    category_id: can.category && (isULID(s.category) || s.category === NO_CATEGORY) ? s.category : undefined,
    label_id: can.category && isULID(s.label) ? s.label : undefined,
    origin: can.category ? s.origin : undefined,
    kind: s.type,
    merchant_id: merchantFilter(s, can),
    q: can.search ? s.q : undefined,
    order: s.order,
  }
}

/** `ready` waits for the grants: a filter is sent only to a session that may use it, and the first request already carries it. */
export function useTransactions(s: TxSearch, can: TxGrants, ready = true) {
  return usePagedList<BankTransaction>([...bankDataKey, 'transactions'], '/api/v1/transactions', txParams(s, can), { enabled: ready })
}

/** One transaction, read again from the server; `placeholder` (the list's copy) is shown meanwhile. */
export function useTransaction(id: string, placeholder?: BankTransaction) {
  return useQuery({
    queryKey: [...bankDataKey, 'transaction', id],
    queryFn: ({ signal }) => getTransaction(id, signal),
    placeholderData: placeholder,
  })
}

const one = (id: string) => `/api/v1/transactions/${encodeURIComponent(id)}`
export const transactionKey = (id: string) => [...bankDataKey, 'transaction', id] as const
export const getTransaction = (id: string, signal?: AbortSignal) => apiFetch<BankTransaction>(one(id), { signal })

// ---- what a person set on a transaction (ADR-0121) ----
export type DetailField = 'title' | 'branch' | 'kind'
interface Presented {
  transaction_id: string
  presentation: Presentation
}
export const putDetail = (id: string, field: DetailField, value: string) => apiFetch<Presented>(`${one(id)}/details/${field}`, { method: 'PUT', json: { value } })
/** Takes the value away: an automatic one is not set again, a person's gives way to the automatic one. */
export const deleteDetail = (id: string, field: DetailField) => apiFetch<Presented>(`${one(id)}/details/${field}`, { method: 'DELETE' })
/** The payment this is a fee of; null: none. */
export const putFeeOf = (id: string, payment: string | null) => apiFetch<Presented>(`${one(id)}/fee-of`, { method: 'PUT', json: { payment_id: payment } })
export const deleteFeeOf = (id: string) => apiFetch<Presented>(`${one(id)}/fee-of`, { method: 'DELETE' })

/** Changes one transaction in every cached list and on its own. */
export function patchTransaction(qc: QueryClient, id: string, change: (t: BankTransaction) => BankTransaction) {
  const each = (items: BankTransaction[]) => (items.some((t) => t.id === id) ? items.map((t) => (t.id === id ? change(t) : t)) : items)
  qc.setQueriesData<unknown>({ queryKey: [...bankDataKey, 'transactions'] }, (data: unknown) => {
    if (Array.isArray(data)) return each(data as BankTransaction[])
    const paged = data as InfiniteData<Page<BankTransaction>> | undefined
    return Array.isArray(paged?.pages) ? { ...paged, pages: paged.pages.map((p) => ({ ...p, items: each(p.items) })) } : data
  })
  qc.setQueryData<BankTransaction>(transactionKey(id), (t) => t && change(t))
}

/** How many of a merchant's newest transactions "Likely here" and "lately" look at: one page. */
export const HISTORY = 100

/** A merchant's newest transactions, and whether there are more: what was chosen there before, and what it cost lately. */
export function useMerchantHistory(merchantId: string | null | undefined, enabled: boolean) {
  return useQuery({
    queryKey: [...bankDataKey, 'history', merchantId ?? ''],
    enabled: enabled && !!merchantId,
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const q = new URLSearchParams({ merchant_id: merchantId!, countable: 'true', limit: String(HISTORY) })
      const page = await apiFetch<Page<BankTransaction>>('/api/v1/transactions?' + q.toString(), { signal })
      return { items: page.items, more: !!page.next_cursor }
    },
  })
}


/** One transaction's transfer mark (ADR-0088). */
export const transferMarkKey = (id: string) => [...bankDataKey, 'transaction', id, 'transfer-mark'] as const

/** GET /transactions/{id}/transfer-mark: the person's mark, or null when there is none (the server answers 404). */
export function useTransferMark(id: string, enabled = true) {
  return useQuery({
    queryKey: transferMarkKey(id),
    enabled,
    queryFn: ({ signal }) => readTransferMark(id, signal),
  })
}

/** The mark as it is now, or null. */
export async function readTransferMark(id: string, signal?: AbortSignal): Promise<TransferMark | null> {
  try {
    return await apiFetch<TransferMark>(`/api/v1/transactions/${encodeURIComponent(id)}/transfer-mark`, { signal })
  } catch (e) {
    if (isGone(e)) return null
    throw e
  }
}

/** Marks a transaction (PUT): a new mark needs no version, replacing one needs the version the person saw. */
export function putTransferMark(id: string, mark: TransferMarkValue, version: number | null): Promise<TransferMark> {
  return apiFetch<TransferMark>(`/api/v1/transactions/${encodeURIComponent(id)}/transfer-mark`, {
    method: 'PUT',
    headers: version ? { 'If-Match': `"${version}"` } : {},
    json: version ? { mark, version } : { mark },
  })
}

/**
 * Undoes the removal of a mark: `removed` is the version the removal took away. The server sets the mark again only while
 * there is none and that was the last removal, else 409 (ADR-0011).
 */
export function restoreTransferMark(id: string, mark: TransferMarkValue, removed: number): Promise<TransferMark> {
  return apiFetch<TransferMark>(`/api/v1/transactions/${encodeURIComponent(id)}/transfer-mark?removed_version=${removed}`, { method: 'PUT', json: { mark } })
}

/** Removes the mark (DELETE, its version in If-Match): the transaction counts as the bank reported it again. */
export function deleteTransferMark(id: string, version: number): Promise<void> {
  return apiFetch<void>(`/api/v1/transactions/${encodeURIComponent(id)}/transfer-mark`, { method: 'DELETE', headers: { 'If-Match': `"${version}"` } })
}

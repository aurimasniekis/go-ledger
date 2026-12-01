import { useQuery } from '@tanstack/react-query'
import { ApiError, apiFetch } from '@/lib/api'
import { usePagedList } from '@/lib/paged'
import { useLoadAll } from '@/features/organisation/api'
import type { BalanceSnapshot, BankAccountEntry, BankTransaction, TransferMark, TransferMarkValue, TxSearch } from './types'

/** Every cached query of these screens starts with this key. */
export const bankDataKey = ['bank-data'] as const

const accountsPath = '/api/v1/bank-accounts'

/** Every imported account (a personal-sized set): loaded page after page, so the freshness shown covers all of them. */
export function useBankAccounts() {
  const q = usePagedList<BankAccountEntry>([...bankDataKey, 'accounts'], accountsPath)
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

/** The server's query parameters for the address filters. match_state is sent only when the caller may use it (without commitments:read it is refused). */
export function txParams(s: TxSearch, canFilterMatch: boolean): Record<string, string | string[] | undefined> {
  return {
    account_id: s.account,
    'date[gte]': s.from,
    'date[lte]': s.to,
    status: s.status,
    reported: s.reported === 'yes' ? 'true' : s.reported === 'no' ? 'false' : undefined,
    match_state: canFilterMatch ? s.match : undefined,
    direction: s.direction,
    // S5-API filters (C-UI-S5-API-1); the address only carries them once the list offers them (TX_LIST_FEATURES).
    transfer: s.transfer,
    category_id: s.category,
    q: s.q,
    order: s.order,
  }
}

/** `ready` waits for the grants: a match filter is sent only to a session that may use it, and the first request already carries it. */
export function useTransactions(s: TxSearch, canFilterMatch: boolean, ready = true) {
  return usePagedList<BankTransaction>([...bankDataKey, 'transactions'], '/api/v1/transactions', txParams(s, canFilterMatch), { enabled: ready })
}

/** One transaction, read again from the server; `placeholder` (the list's copy) is shown meanwhile. */
export function useTransaction(id: string, placeholder?: BankTransaction) {
  return useQuery({
    queryKey: [...bankDataKey, 'transaction', id],
    queryFn: ({ signal }) => apiFetch<BankTransaction>(`/api/v1/transactions/${encodeURIComponent(id)}`, { signal }),
    placeholderData: placeholder,
  })
}


/** One transaction's transfer mark (ADR-0088). */
export const transferMarkKey = (id: string) => [...bankDataKey, 'transaction', id, 'transfer-mark'] as const

/** GET /transactions/{id}/transfer-mark: the person's mark, or null when there is none (the server answers 404). */
export function useTransferMark(id: string, enabled = true) {
  return useQuery({
    queryKey: transferMarkKey(id),
    enabled,
    queryFn: async ({ signal }) => {
      try {
        return await apiFetch<TransferMark>(`/api/v1/transactions/${encodeURIComponent(id)}/transfer-mark`, { signal })
      } catch (e) {
        if (e instanceof ApiError && e.status === 404 && e.code === 'not_found') return null
        throw e
      }
    },
  })
}

/** Marks a transaction (PUT): a new mark needs no version, replacing one needs the version the person saw. */
export function putTransferMark(id: string, mark: TransferMarkValue, version: number | null): Promise<TransferMark> {
  return apiFetch<TransferMark>(`/api/v1/transactions/${encodeURIComponent(id)}/transfer-mark`, {
    method: 'PUT',
    headers: version ? { 'If-Match': `"${version}"` } : {},
    json: version ? { mark, version } : { mark },
  })
}

/** Removes the mark (DELETE, its version in If-Match): the transaction counts as the bank reported it again. */
export function deleteTransferMark(id: string, version: number): Promise<void> {
  return apiFetch<void>(`/api/v1/transactions/${encodeURIComponent(id)}/transfer-mark`, { method: 'DELETE', headers: { 'If-Match': `"${version}"` } })
}

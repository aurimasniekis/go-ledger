import { useQuery, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import type { Page } from '@/lib/types'
import { bankDataKey } from '@/features/bank-data/api'
import { connectionsKey } from '@/features/banking/api'
import type { BankTransaction } from '@/features/bank-data/types'
import type { MonthItem } from '@/features/month/types'
import { attentionKey } from '@/lib/attention'
import { cashFlowPrefix } from '@/features/cash-flow/api'
import { matchesKey } from '@/features/matches/api'

/** Occurrences due in a date range (B2a), for "Next due" across a month boundary. Under the occurrences prefix, so every payment change refetches it. */
/** One page: a range that fills it may have more. */
export const DUE_RANGE_LIMIT = 200
export const dueRangeKey = (from: string, to: string) => ['occurrences', 'range', from, to] as const
export function useDueRange(from: string | undefined, to: string | undefined, enabled = true) {
  return useQuery({
    queryKey: dueRangeKey(from ?? '', to ?? ''),
    enabled: enabled && !!from && !!to,
    queryFn: async ({ signal }) => {
      const q = new URLSearchParams({ 'due_date[gte]': from!, 'due_date[lte]': to!, limit: String(DUE_RANGE_LIMIT) })
      return (await apiFetch<Page<MonthItem>>(`/api/v1/occurrences?${q.toString()}`, { signal })).items
    },
  })
}

/** The five newest bank transactions, under the bank-data transactions prefix (F6), so any change to bank data refetches them. */
export const latestTransactionsKey = [...bankDataKey, 'transactions', 'latest', 5] as const
export function useLatestTransactions(enabled = true) {
  return useQuery({
    queryKey: latestTransactionsKey,
    enabled,
    queryFn: async ({ signal }) => (await apiFetch<Page<BankTransaction>>('/api/v1/transactions?limit=5', { signal })).items,
  })
}

/**
 * Every query prefix Home reads (spec v2 5.4): the outlook, the estimate, the month summary and the due range (occurrences), the
 * attention counts, the payment matches, the bank data and the cash flow. A recorded payment, a status set by hand or the
 * undo of either invalidates the first four (it also changes which match decisions can still be undone); Refresh all of them,
 * the bank connections included (the attention strip reads them).
 */
export const PAYMENT_KEYS: QueryKey[] = [['occurrences'], ['outlook'], ['estimate'], attentionKey, matchesKey]
/** What Home reads from the fetched bank data, which changes when a bank refresh ends. */
export const FETCHED_KEYS: QueryKey[] = [['outlook'], ['estimate'], ['expected-income'], attentionKey, matchesKey, [...bankDataKey, 'transactions'], [...cashFlowPrefix]]
export const HOME_KEYS: QueryKey[] = [...PAYMENT_KEYS, ['expected-income'], [...bankDataKey, 'transactions'], [...cashFlowPrefix], connectionsKey]

/** Refetches what Home shows and resolves when every refetch has settled. */
export function refreshHome(qc: QueryClient): Promise<unknown> {
  return Promise.all(HOME_KEYS.map((queryKey) => qc.invalidateQueries({ queryKey })))
}

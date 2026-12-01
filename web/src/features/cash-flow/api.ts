import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import type { CashFlow } from './types'

/** Every cash-flow query sits under this prefix, so a transfer mark (S5) or a bank refresh can refetch them all. */
export const cashFlowPrefix = ['cash-flow'] as const
export const cashFlowKey = (month?: string) => [...cashFlowPrefix, month ?? 'current'] as const

/** GET /cash-flow (ADR-0088): money in and out per currency for a month (the current one when absent). Needs connections:read. */
export function useCashFlow(month?: string, enabled = true) {
  return useQuery({
    queryKey: cashFlowKey(month),
    enabled,
    queryFn: ({ signal }) => apiFetch<CashFlow>('/api/v1/cash-flow' + (month ? '?month=' + encodeURIComponent(month) : ''), { signal }),
  })
}

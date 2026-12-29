import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch, ApiError } from '@/lib/api'
import type { BudgetPage, Contract, GroupBy, Money, Proposal, RecurringCosts, RecurringGroupBy, Spending } from './types'

const enc = encodeURIComponent
const ifMatch = (version: number) => ({ 'If-Match': `"${version}"` })

/** Every spending figure sits under this prefix, so a correction or a refresh can refetch them all. */
export const spendingPrefix = ['spending'] as const

/** Keeps only one category, label or merchant ("none": what has none). */
export interface Narrow {
  category_id?: string
  label_id?: string
  merchant_id?: string
}

export function useSpending(from: string, to: string, groupBy: GroupBy = 'category', enabled = true, narrow: Narrow = {}) {
  const q = new URLSearchParams({ from, to, group_by: groupBy, ...narrow }).toString()
  return useQuery({
    queryKey: [...spendingPrefix, q],
    enabled,
    queryFn: ({ signal }) => apiFetch<Spending>(`/api/v1/spending?${q}`, { signal }),
  })
}

export const budgetsPrefix = ['budgets'] as const

/** One page of budgets judged for the month; a person has far fewer budgets than a page holds. */
export function useBudgets(month: string, enabled = true) {
  return useQuery({
    queryKey: [...budgetsPrefix, month],
    enabled,
    queryFn: ({ signal }) => apiFetch<BudgetPage>(`/api/v1/budgets?limit=200&month=${enc(month)}`, { signal }),
  })
}

export const createBudget = (body: { category_id?: string; label_id?: string; from_month: string; amount: Money; notify?: boolean }) =>
  apiFetch('/api/v1/budgets', { method: 'POST', json: body })
/** A null amount ends the budget from that month; earlier months keep theirs. */
export const changeBudget = (id: string, version: number, body: { from_month: string; amount: Money | null; notify?: boolean }) =>
  apiFetch(`/api/v1/budgets/${enc(id)}`, { method: 'PATCH', headers: ifMatch(version), json: body })
export const deleteBudget = (id: string, version: number) => apiFetch<void>(`/api/v1/budgets/${enc(id)}`, { method: 'DELETE', headers: ifMatch(version) })

export const recurringPrefix = ['recurring-costs'] as const

export function useRecurringCosts(groupBy: RecurringGroupBy, enabled = true) {
  return useQuery({
    queryKey: [...recurringPrefix, groupBy],
    enabled,
    queryFn: ({ signal }) => apiFetch<RecurringCosts>(`/api/v1/recurring-costs?group_by=${groupBy}`, { signal }),
  })
}

export const contractKey = (id: string) => ['contracts', id] as const

/** The commitment's contract, or null when it has none. */
export function useContract(id: string) {
  return useQuery({
    queryKey: contractKey(id),
    queryFn: async ({ signal }) => {
      try {
        return await apiFetch<Contract>(`/api/v1/commitments/${enc(id)}/contract`, { signal })
      } catch (e) {
        if (e instanceof ApiError && e.status === 404 && e.code === 'not_found') return null
        throw e
      }
    },
  })
}

export const setContract = (id: string, version: number | undefined, body: Record<string, unknown>) =>
  apiFetch<Contract>(`/api/v1/commitments/${enc(id)}/contract`, { method: 'PUT', headers: version ? ifMatch(version) : undefined, json: body })
export const deleteContract = (id: string, version: number) => apiFetch<void>(`/api/v1/commitments/${enc(id)}/contract`, { method: 'DELETE', headers: ifMatch(version) })

export const proposalsKey = ['commitment-proposals'] as const

export function useProposals(enabled = true) {
  return useQuery({
    queryKey: proposalsKey,
    enabled,
    queryFn: ({ signal }) => apiFetch<{ items: Proposal[]; next_cursor: string | null }>('/api/v1/commitment-proposals?limit=50', { signal }),
  })
}

export const acceptProposal = (p: Pick<Proposal, 'id' | 'version'>, commitmentId: string) =>
  apiFetch<Proposal>(`/api/v1/commitment-proposals/${enc(p.id)}/accept`, { method: 'POST', headers: ifMatch(p.version), json: { commitment_id: commitmentId } })
export const dismissProposal = (p: Pick<Proposal, 'id' | 'version'>) =>
  apiFetch<Proposal>(`/api/v1/commitment-proposals/${enc(p.id)}/dismiss`, { method: 'POST', headers: ifMatch(p.version), json: {} })

/** What a change to a budget, contract or proposal makes stale. */
export function useInvalidate() {
  const qc = useQueryClient()
  return (...keys: (readonly string[])[]) => Promise.all(keys.map((queryKey) => qc.invalidateQueries({ queryKey })))
}

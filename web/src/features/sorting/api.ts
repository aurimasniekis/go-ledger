import { keepPreviousData, useQuery, type QueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { usePagedList } from '@/lib/paged'
import { bankDataKey } from '@/features/bank-data/api'
import { merchantsKey } from '@/features/merchants/api'
import { orgKey } from '@/features/organisation/api'
import type { RuleFields, RulePreview, RuleProposal, RunCount, RunScope, SortingRule, SortingRun, UndoResult } from './types'

/** Every cached query of the sorting and assistant screens starts with this key. */
export const sortingKey = ['sorting'] as const
const enc = encodeURIComponent
const RULES = '/api/v1/sorting-rules'
const RUNS = '/api/v1/sorting-runs'

/** Sorting changes what other screens show of a transaction: its category, labels, title and merchant. */
export const refreshSorted = (qc: QueryClient) => Promise.all([sortingKey, bankDataKey, orgKey, merchantsKey].map((queryKey) => qc.invalidateQueries({ queryKey })))

export const useRules = (enabled = true, merchantId?: string) => usePagedList<SortingRule>([...sortingKey, 'rules'], RULES, { merchant_id: merchantId }, { enabled })
export const useProposals = (enabled: boolean) =>
  useQuery({ queryKey: [...sortingKey, 'proposals'], enabled, queryFn: ({ signal }) => apiFetch<{ items: RuleProposal[] }>(RULES + '/proposals', { signal }) })

/** What rules would do to the stored transactions. Nothing is changed by asking. */
export const usePreview = (rules: RuleFields[], replaces: string[], enabled: boolean) =>
  useQuery({
    queryKey: [...sortingKey, 'preview', rules, replaces],
    enabled,
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => apiFetch<RulePreview>(RULES + '/preview', { method: 'POST', json: { rules, replaces }, signal }),
  })

/** Creates rules in place of others: all or none. */
export const createRules = (rules: RuleFields[], replaces: string[]) =>
  apiFetch<{ items: SortingRule[] }>(RULES, { method: 'POST', json: { rules, replaces } }).then((r) => r.items)
export const patchRule = (r: Pick<SortingRule, 'id' | 'version'>, patch: Partial<RuleFields> & { enabled?: boolean }) =>
  apiFetch<SortingRule>(RULES + '/' + enc(r.id), { method: 'PATCH', headers: { 'If-Match': `"${r.version}"` }, json: patch })
export const deleteRule = (r: Pick<SortingRule, 'id' | 'version'>) => apiFetch<void>(RULES + '/' + enc(r.id), { method: 'DELETE', headers: { 'If-Match': `"${r.version}"` } })

const going = (r: SortingRun) => r.state === 'running'
/** The runs, newest first; read again every second while one goes. */
export const useRuns = (enabled = true) => usePagedList<SortingRun>([...sortingKey, 'runs'], RUNS, { limit: '5' }, { enabled, refetchInterval: (p) => (p.some((x) => x.items.some(going)) ? 1000 : false) })
export const useRunCount = (scope: RunScope, enabled: boolean) =>
  useQuery({
    queryKey: [...sortingKey, 'count', scope],
    enabled,
    staleTime: 0,
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => apiFetch<RunCount>(RUNS + '/preview', { method: 'POST', json: scope, signal }),
  })
/** `confirmed` is the count the person was shown: the run never handles more. */
export const startRun = (scope: RunScope, confirmed: number) => apiFetch<SortingRun>(RUNS, { method: 'POST', json: { ...scope, confirmed } })
export const stopRun = (id: string) => apiFetch<SortingRun>(`${RUNS}/${enc(id)}/stop`, { method: 'POST', json: {} })
export const undoRun = (id: string, transactionId?: string) =>
  apiFetch<UndoResult>(`${RUNS}/${enc(id)}/undo`, { method: 'POST', json: transactionId ? { transaction_id: transactionId } : {} })

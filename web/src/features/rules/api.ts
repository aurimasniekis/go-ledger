import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { usePagedList } from '@/lib/paged'
import type { MatchingRule, RuleEvaluation, RuleSample } from './types'

/** Every cached query of the rules screens starts with this key, so one invalidation reloads them all. */
export const rulesKey = ['rules'] as const
export const ruleKey = (id: string) => [...rulesKey, 'item', id] as const

const base = '/api/v1/rules'
const enc = encodeURIComponent
const ifMatch = (r: Pick<MatchingRule, 'version'>) => ({ 'If-Match': `"${r.version}"` })

export type ArchivedFilter = 'false' | 'true' | 'all'

/** Rules, cursor-paged; archived ones only when asked ('all' sends no filter). */
export function useRules(archived: ArchivedFilter, namePrefix: string, enabled = true) {
  return usePagedList<MatchingRule>([...rulesKey, 'list'], base, { archived: archived === 'all' ? undefined : archived, 'name[prefix]': namePrefix || undefined }, { enabled })
}

export const rulePath = (id: string) => `${base}/${enc(id)}`

export function useRule(id: string) {
  return useQuery({ queryKey: ruleKey(id), queryFn: ({ signal }) => apiFetch<MatchingRule>(rulePath(id), { signal }) })
}

export type NewRule = { name: string; expression: string; confirming: boolean; priority: number; enabled: boolean }
export const createRule = (body: NewRule) => apiFetch<MatchingRule>(base, { method: 'POST', json: body })
/** A merge patch of the changed members, based on the version the person saw. */
export const patchRule = (r: MatchingRule, patch: Partial<NewRule>) => apiFetch<MatchingRule>(`${base}/${enc(r.id)}`, { method: 'PATCH', headers: ifMatch(r), json: patch })
export const archiveRule = (r: MatchingRule, archive: boolean) => apiFetch<MatchingRule>(`${base}/${enc(r.id)}/${archive ? 'archive' : 'unarchive'}`, { method: 'POST', headers: ifMatch(r), json: {} })
export const deleteRule = (r: MatchingRule) => apiFetch<void>(`${base}/${enc(r.id)}`, { method: 'DELETE', headers: ifMatch(r) })
/** A dry run: nothing is stored. A compile problem is a 400 on expression, with its line and column. */
export const evaluateRule = (s: RuleSample) => apiFetch<RuleEvaluation>(`${base}/evaluate`, { method: 'POST', json: s })

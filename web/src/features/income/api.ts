import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import type { Page } from '@/lib/types'
import type { ExpectedIncome, IncomeDay, IncomeDays, IncomeDraft, IncomeEntry, IncomeOffer, IncomeSplit, Money, ShareInput, SplitDraft } from './types'

const base = '/api/v1/expected-incomes'
const splits = '/api/v1/expected-income-splits'
const enc = encodeURIComponent
const ifMatch = (version: number) => ({ 'If-Match': `"${version}"` })

export const incomePrefix = ['expected-income'] as const
export const incomeKey = (id: string) => [...incomePrefix, 'detail', id] as const

async function every<T>(path: string, signal: AbortSignal) {
  const items: T[] = []
  let cursor: string | null = null
  do {
    const page: Page<T> = await apiFetch<Page<T>>(`${path}?limit=200${cursor ? '&cursor=' + enc(cursor) : ''}`, { signal })
    items.push(...page.items)
    cursor = page.next_cursor
  } while (cursor)
  return items
}

/** Every recorded income, the parts of a split salary each on their own: far fewer than one page holds, but the pages are followed to the end all the same. */
export function useIncomes(enabled = true) {
  return useQuery({ queryKey: [...incomePrefix, 'list'], enabled, queryFn: ({ signal }) => every<ExpectedIncome>(base, signal) })
}

/** The list a person sees: a salary paid in parts is one line, and its parts are not lines of their own. */
export function useIncomeEntries(enabled = true) {
  return useQuery({
    queryKey: [...incomePrefix, 'entries'],
    enabled,
    queryFn: async ({ signal }): Promise<IncomeEntry[]> => {
      const [one, split] = await Promise.all([every<ExpectedIncome>(base, signal), every<IncomeSplit>(splits, signal)])
      return [...one.filter((i) => !i.split), ...split]
    },
  })
}

export const getIncome = (id: string) => apiFetch<ExpectedIncome>(`${base}/${enc(id)}`)
export function useIncome(id: string, enabled = true) {
  return useQuery({ queryKey: incomeKey(id), enabled, queryFn: ({ signal }) => apiFetch<ExpectedIncome>(`${base}/${enc(id)}`, { signal }) })
}

/** Income days in a range of at most 366 days; without one the server gives this month and the next. */
export function useIncomeDays(range: { from?: string; to?: string; income_id?: string } = {}, enabled = true) {
  const q = new URLSearchParams(Object.entries(range).filter((e): e is [string, string] => !!e[1])).toString()
  return useQuery({
    queryKey: [...incomePrefix, 'days', q],
    enabled,
    queryFn: ({ signal }) => apiFetch<IncomeDays>('/api/v1/expected-income-days' + (q ? '?' + q : ''), { signal }),
  })
}

export function useIncomeOffers(enabled = true) {
  return useQuery({
    queryKey: [...incomePrefix, 'offers'],
    enabled,
    queryFn: async ({ signal }) => (await apiFetch<{ items: IncomeOffer[] }>('/api/v1/expected-income-offers', { signal })).items,
  })
}

export const createIncome = (body: IncomeDraft) => apiFetch<ExpectedIncome>(base, { method: 'POST', json: body })
export const patchIncome = (id: string, version: number, body: Partial<IncomeDraft>) => apiFetch<ExpectedIncome>(`${base}/${enc(id)}`, { method: 'PATCH', headers: ifMatch(version), json: body })
export const deleteIncome = (id: string, version: number) => apiFetch<void>(`${base}/${enc(id)}`, { method: 'DELETE', headers: ifMatch(version) })

export const splitKey = (id: string) => [...incomePrefix, 'split', id] as const
export const getSplit = (id: string) => apiFetch<IncomeSplit>(`${splits}/${enc(id)}`)
export function useSplit(id: string | undefined) {
  return useQuery({ queryKey: splitKey(id ?? ''), enabled: !!id, queryFn: ({ signal }) => apiFetch<IncomeSplit>(`${splits}/${enc(id!)}`, { signal }) })
}
export const createSplit = (body: SplitDraft) => apiFetch<IncomeSplit>(splits, { method: 'POST', json: body })
export const patchSplit = (id: string, version: number, body: Partial<SplitDraft>) => apiFetch<IncomeSplit>(`${splits}/${enc(id)}`, { method: 'PATCH', headers: ifMatch(version), json: body })
export const deleteSplit = (id: string, version: number) => apiFetch<void>(`${splits}/${enc(id)}`, { method: 'DELETE', headers: ifMatch(version) })

/** What each part comes to. The server works it out and stores nothing. */
export function useSplitAmounts(body: { amount: Money; parts: ShareInput[] } | undefined) {
  return useQuery({
    queryKey: ['expected-income-split-amounts', body],
    enabled: !!body,
    retry: false,
    staleTime: Infinity,
    queryFn: async ({ signal }) => (await apiFetch<{ amounts: Money[] }>(splits + '/amounts', { method: 'POST', json: body, signal })).amounts,
  })
}

export const dismissOffer = (key: string) => apiFetch<void>(`/api/v1/expected-income-offers/${enc(key)}/dismissal`, { method: 'PUT' })
export const restoreOffer = (key: string) => apiFetch<void>(`/api/v1/expected-income-offers/${enc(key)}/dismissal`, { method: 'DELETE' })

type DayRef = Pick<IncomeDay, 'income_id' | 'scheduled_date' | 'version'>
const dayPath = (d: DayRef) => `${base}/${enc(d.income_id)}/days/${enc(d.scheduled_date)}`
/** Version 0 is a day nothing was stored about yet: there is nothing to match then. */
const dayHeaders = (d: DayRef) => (d.version > 0 ? ifMatch(d.version) : undefined)

/** "That is all of it" or "it does not come this time". */
export const decideDay = (d: DayRef, decision: 'complete' | 'skipped') => apiFetch<IncomeDay>(dayPath(d) + '/decision', { method: 'PUT', headers: dayHeaders(d), json: { decision } })
export const undecideDay = (d: DayRef) => apiFetch<IncomeDay>(dayPath(d) + '/decision', { method: 'DELETE', headers: dayHeaders(d) })
/** Says that a bank transaction is this income ('confirmed') or is not ('rejected', which also undoes an automatic link). */
export const answerArrival = (d: DayRef, transactionId: string, state: 'confirmed' | 'rejected') =>
  apiFetch<IncomeDay>(`${dayPath(d)}/arrivals/${enc(transactionId)}`, { method: 'PUT', headers: dayHeaders(d), json: { state } })
export const forgetArrival = (d: DayRef, transactionId: string) => apiFetch<IncomeDay>(`${dayPath(d)}/arrivals/${enc(transactionId)}`, { method: 'DELETE', headers: dayHeaders(d) })

/** What a change to an income or one of its days makes stale: the incomes, the estimate and every month's figures. */
export function useInvalidateIncome() {
  const qc = useQueryClient()
  return () => Promise.all([incomePrefix, ['estimate'], ['occurrences', 'summary'], ['outlook']].map((queryKey) => qc.invalidateQueries({ queryKey })))
}

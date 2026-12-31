import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import type { Page } from '@/lib/types'
import type { ExpectedIncome, IncomeDay, IncomeDays, IncomeDraft, IncomeOffer } from './types'

const base = '/api/v1/expected-incomes'
const enc = encodeURIComponent
const ifMatch = (version: number) => ({ 'If-Match': `"${version}"` })

export const incomePrefix = ['expected-income'] as const
export const incomeKey = (id: string) => [...incomePrefix, 'detail', id] as const

/** Every recorded income: a person has far fewer than one page holds, but the pages are followed to the end all the same. */
export function useIncomes(enabled = true) {
  return useQuery({
    queryKey: [...incomePrefix, 'list'],
    enabled,
    queryFn: async ({ signal }) => {
      const items: ExpectedIncome[] = []
      let cursor: string | null = null
      do {
        const page: Page<ExpectedIncome> = await apiFetch<Page<ExpectedIncome>>(`${base}?limit=200${cursor ? '&cursor=' + enc(cursor) : ''}`, { signal })
        items.push(...page.items)
        cursor = page.next_cursor
      } while (cursor)
      return items
    },
  })
}

export const getIncome = (id: string) => apiFetch<ExpectedIncome>(`${base}/${enc(id)}`)
export function useIncome(id: string) {
  return useQuery({ queryKey: incomeKey(id), queryFn: ({ signal }) => apiFetch<ExpectedIncome>(`${base}/${enc(id)}`, { signal }) })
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

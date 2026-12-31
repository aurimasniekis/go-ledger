import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch, isGone } from '@/lib/api'
import { incomePrefix, useIncomeDays, useIncomes } from '@/features/income/api'
import type { MonthItem } from '@/features/month/types'
import { dateOfDay, dayNumber, lastArrived } from './model'
import type { Estimate, OutlookItems, PaidFrom, Pick, StretchIncome } from './types'

const enc = encodeURIComponent

export const estimatePrefix = ['estimate'] as const

/** The estimate until a day; without one the server takes the end of next month. */
export function useEstimate(until?: string, currency?: string, enabled = true) {
  const q = new URLSearchParams({ ...(until ? { until } : {}), ...(currency ? { currency } : {}) }).toString()
  return useQuery({
    queryKey: [...estimatePrefix, q],
    enabled,
    queryFn: ({ signal }) => apiFetch<Estimate>('/api/v1/estimate' + (q ? '?' + q : ''), { signal }),
  })
}

/** The income days around today, the arrived ones too: the estimate itself lists only what is still to come. */
export const useDaysAround = (asOf: string | undefined, enabled = true) => useIncomeDays(asOf ? { from: dateOfDay(dayNumber(asOf) - 320), to: dateOfDay(dayNumber(asOf) + 45) } : {}, enabled && !!asOf)

/** Tells the salary that came last up to a day, in a currency; none while that is not known. */
export function useArrived(asOf: string | undefined, enabled = true): (currency: string, upTo?: string) => StretchIncome[] {
  const days = useDaysAround(asOf, enabled).data?.items
  const incomes = useIncomes(enabled && !!asOf).data
  const starting = new Set(incomes?.filter((i) => i.starts_stretch).map((i) => i.id))
  return (currency, upTo = asOf ?? '') => (days && incomes ? lastArrived(days, starting, currency, upTo) : [])
}

/** A salary tried for a payment without saving it: the parameters of GET /estimate that begin with try_. */
export type Try = Partial<Record<'try_occurrence' | 'try_commitment' | 'try_income' | 'try_day' | 'try_pick', string>>

/** The estimate as it would be with the tried salary. */
export function useTriedEstimate(until: string, tried: Try | null) {
  const q = new URLSearchParams({ until, ...tried }).toString()
  return useQuery({
    queryKey: [...estimatePrefix, 'try', q],
    enabled: tried !== null,
    queryFn: ({ signal }) => apiFetch<Estimate>('/api/v1/estimate?' + q, { signal }),
  })
}

/** The items behind the outlook's overdue and upcoming totals, for the same months and bucket. Under the outlook's key, so what refetches the totals refetches them. */
export function useOutlookItems(through: string | undefined, bucket: string | undefined, enabled = true) {
  const q = new URLSearchParams({ ...(through ? { through } : {}), ...(bucket ? { bucket } : {}) }).toString()
  return useQuery({
    queryKey: ['outlook', 'items', q],
    enabled,
    queryFn: ({ signal }) => apiFetch<OutlookItems>('/api/v1/outlook/items' + (q ? '?' + q : ''), { signal }),
  })
}

export const getOccurrence = (id: string) => apiFetch<MonthItem>(`/api/v1/occurrences/${enc(id)}`)

const everyTime = (commitmentId: string) => `/api/v1/commitments/${enc(commitmentId)}/paid-from`
const once = (occurrenceId: string) => `/api/v1/occurrences/${enc(occurrenceId)}/paid-from`

/** The salary chosen for every time, or null. */
export const getEveryTime = (commitmentId: string) => apiFetch<PaidFrom>(everyTime(commitmentId)).catch((e: unknown) => {
  if (isGone(e)) return null
  throw e
})
/** The salary chosen for every time. A grouping only: it changes no due date and no status, and the last write wins. */
export const payEveryTime = (commitmentId: string, body: { income_id: string; pick: Pick }) => apiFetch<PaidFrom>(everyTime(commitmentId), { method: 'PUT', json: body })
export const clearEveryTime = (commitmentId: string) => apiFetch<void>(everyTime(commitmentId), { method: 'DELETE' })
/** The salary chosen for this payment only; both null: by its date, although the commitment has a salary for every time. */
export const payOnce = (occurrenceId: string, body: { income_id: string | null; scheduled_date: string | null }) => apiFetch<PaidFrom>(once(occurrenceId), { method: 'PUT', json: body })
export const clearOnce = (occurrenceId: string) => apiFetch<void>(once(occurrenceId), { method: 'DELETE' })

/** What a chosen salary or a change to a payment makes stale. */
export function useInvalidateEstimate() {
  const qc = useQueryClient()
  return () => Promise.all([estimatePrefix, ['outlook'], ['occurrences', 'summary'], incomePrefix].map((queryKey) => qc.invalidateQueries({ queryKey })))
}

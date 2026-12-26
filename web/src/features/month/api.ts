import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { endsUndo, occurrenceChange } from '@/lib/undo-window'
import type { ManualPayment, MonthItem, MonthSummary } from './types'

export const monthKey = (month: string) => ['occurrences', 'summary', month] as const

/**
 * One month of the monthly view. category_id and label_id restrict it to the commitments in them: the rows and the totals
 * then cover only those (the response's filter member says so).
 */
export function useMonthSummary(month: string, filter: { category_id?: string; label_id?: string } = {}, enabled = true) {
  return useQuery({
    enabled,
    // The unfiltered month keeps the plain key (what a payment's Undo invalidates by prefix); a filter adds to it.
    queryKey: filter.category_id || filter.label_id ? [...monthKey(month), filter] : monthKey(month),
    queryFn: ({ signal }) => {
      const q = new URLSearchParams({ month })
      if (filter.category_id) q.set('category_id', filter.category_id)
      if (filter.label_id) q.set('label_id', filter.label_id)
      return apiFetch<MonthSummary>(`/api/v1/occurrences/summary?${q.toString()}`, { signal })
    },
  })
}

export const manualPaymentsKey = (occurrenceId: string) => ['occurrences', 'manual-payments', occurrenceId] as const

/** An occurrence's manual payments, replaced ones included (they carry replaced_by_match_id). One page of up to 200 is all a record list needs. */
export function useManualPayments(occurrenceId: string, enabled = true) {
  return useQuery({
    queryKey: manualPaymentsKey(occurrenceId),
    enabled,
    queryFn: async ({ signal }) =>
      (await apiFetch<{ items: ManualPayment[] }>(`/api/v1/occurrences/${encodeURIComponent(occurrenceId)}/manual-payments?limit=200`, { signal })).items,
  })
}

/** Records a manual payment (C3). The response is the saved record: nothing is saved until it arrives. */
export function recordPayment(occurrenceId: string, body: { amount: string; currency: string; paid_on: string }, occurrenceVersion?: number): Promise<ManualPayment> {
  return apiFetch<ManualPayment>(`/api/v1/occurrences/${encodeURIComponent(occurrenceId)}/manual-payments`, {
    method: 'POST',
    json: { amount: { amount: body.amount, currency: body.currency }, paid_on: body.paid_on },
    // Optional: the occurrence version the record is based on. The server refuses it on any other version (409), so the
    // same press cannot record a payment twice (ADR-0101).
    ...(occurrenceVersion ? { headers: { 'If-Match': `"${occurrenceVersion}"` } } : {}),
  }).then(endsUndo(occurrenceChange(occurrenceId)))
}

/** The occurrence as PUT/DELETE status-override answer it: only what the view reads back (its new version and state). */
export interface OverrideResult {
  id: string
  version: number
}

/** The override an occurrence has now, as OverrideForm sent it. */
export const getOverride = async (occurrenceId: string) => {
  const o = await apiFetch<{ id: string; version: number; payment: Pick<MonthItem['payment'], 'override'> }>(`/api/v1/occurrences/${encodeURIComponent(occurrenceId)}`)
  return { id: o.id, version: o.version, status: o.payment.override?.status, reason: o.payment.override?.reason }
}

/**
 * Sets a status override with a reason (ADR-0031, D7). "paid" needs payment evidence: the server answers 409
 * payment_evidence_required without it. The occurrence's version goes in If-Match.
 */
export function setStatusOverride(occurrenceId: string, version: number, body: { status: 'paid' | 'unpaid'; reason: string }): Promise<OverrideResult> {
  return apiFetch<OverrideResult>(`/api/v1/occurrences/${encodeURIComponent(occurrenceId)}/status-override`, {
    method: 'PUT',
    headers: { 'If-Match': `"${version}"` },
    json: body,
  }).then(endsUndo(occurrenceChange(occurrenceId)))
}

/** Undoes the active status override: the override it replaced, if any, is active again; otherwise the derived status applies. */
export function undoStatusOverride(occurrenceId: string, version: number): Promise<OverrideResult> {
  return apiFetch<OverrideResult>(`/api/v1/occurrences/${encodeURIComponent(occurrenceId)}/status-override`, {
    method: 'DELETE',
    headers: { 'If-Match': `"${version}"` },
  }).then(endsUndo(occurrenceChange(occurrenceId)))
}

/** Deletes a manual payment record: the undo of recordPayment. */
export function deletePayment(p: Pick<ManualPayment, 'id' | 'occurrence_id' | 'version'>): Promise<void> {
  return apiFetch<void>(`/api/v1/occurrences/${encodeURIComponent(p.occurrence_id)}/manual-payments/${encodeURIComponent(p.id)}`, {
    method: 'DELETE',
    headers: { 'If-Match': `"${p.version}"` },
  }).then(endsUndo(occurrenceChange(p.occurrence_id)))
}

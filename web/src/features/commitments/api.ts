import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import type { Page } from '@/lib/types'
import type { MonthItem } from '@/features/month/types'
import type { Commitment } from './types'

const base = '/api/v1/commitments'

export const commitmentKey = (id: string) => ['commitments', 'detail', id] as const

export function useCommitment(id: string) {
  return useQuery({ queryKey: commitmentKey(id), queryFn: ({ signal }) => apiFetch<Commitment>(`${base}/${encodeURIComponent(id)}`, { signal }) })
}

/**
 * Every occurrence due in a date range (B2a), all pages: the Commitments list's "Next due" (spec v2 6.7). Under the
 * occurrences prefix, so a payment or a commitment change refetches it. Home reads the first page of the same range under
 * its own key (features/home/api.ts); this one follows the cursor, because a list with many commitments can pass 200.
 */
export const allDueRangeKey = (from: string, to: string) => ['occurrences', 'range', from, to, 'all'] as const
export function useAllDueRange(from: string | undefined, to: string | undefined, enabled = true) {
  return useQuery({
    queryKey: allDueRangeKey(from ?? '', to ?? ''),
    enabled: enabled && !!from && !!to,
    queryFn: async ({ signal }) => {
      const out: MonthItem[] = []
      let cursor = ''
      // The server bounds a range read (366 days at most), so the loop ends; the guard stops a server that repeats a cursor.
      for (let i = 0; i < 100; i++) {
        const q = new URLSearchParams({ 'due_date[gte]': from!, 'due_date[lte]': to!, limit: '200' })
        if (cursor) q.set('cursor', cursor)
        const page = await apiFetch<Page<MonthItem>>(`/api/v1/occurrences?${q.toString()}`, { signal })
        out.push(...page.items)
        if (!page.next_cursor || page.next_cursor === cursor) break
        cursor = page.next_cursor
      }
      return out
    },
  })
}

export const createCommitment = (body: Record<string, unknown>) => apiFetch<Commitment>(base, { method: 'POST', json: body })

/** A merge patch (RFC 7396) with the version the form was loaded at; the server refuses it when the commitment changed since. */
export const patchCommitment = (id: string, version: number, body: Record<string, unknown>) =>
  apiFetch<Commitment>(`${base}/${encodeURIComponent(id)}`, { method: 'PATCH', json: { ...body, version } })

export const deleteCommitment = (id: string, version: number) =>
  apiFetch<void>(`${base}/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { 'If-Match': `"${version}"` } })

/**
 * What a change to a commitment makes stale: the list, the commitment, and everything derived from its occurrences
 * (the monthly view, the outlook, matches, deferral plans). They are refetched, so the server stays the truth.
 */
export function useInvalidateCommitments() {
  const qc = useQueryClient()
  return () =>
    Promise.all(['commitments', 'occurrences', 'month', 'outlook', 'matches'].map((k) => qc.invalidateQueries({ queryKey: [k] })))
}

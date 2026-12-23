import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { isULID } from '@/lib/ulid'
import type { Outlook } from './types'

/** The bucket the outlook is sliced by: a bucket id the server accepts (resource.ValidID), otherwise none (the whole outlook). */
export function sliceBucket(bucket: unknown): string | undefined {
  return isULID(bucket) ? bucket : undefined
}

export const outlookKey = (through: string | undefined, currency: string | undefined, bucket?: string) =>
  ['outlook', through ?? '', currency ?? '', sliceBucket(bucket) ?? ''] as const

/** The query string of the outlook; a refused bucket id is never sent. */
export function outlookQuery(through?: string, currency?: string, bucket?: string): string {
  const q = new URLSearchParams()
  if (through) q.set('through', through)
  if (currency) q.set('currency', currency)
  const b = sliceBucket(bucket)
  if (b) q.set('bucket', b)
  return q.toString()
}

/**
 * The outlook against recorded commitments; through and currency default on the server (current month,
 * reporting.currency). A bucket slices it to that bucket's commitments and accounts.
 */
export function useOutlook(through?: string, currency?: string, bucket?: string, enabled = true) {
  return useQuery({
    queryKey: outlookKey(through, currency, bucket),
    enabled,
    queryFn: ({ signal }) => {
      const s = outlookQuery(through, currency, bucket)
      return apiFetch<Outlook>('/api/v1/outlook' + (s ? '?' + s : ''), { signal })
    },
  })
}

// Shape of GET /api/v1/attention (B1, ADR-0087). A member the caller holds no grant for is null, which is not the
// same as zero: null means "cannot see", 0 means "nothing". Amounts are decimal strings with their currency.
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import type { Money } from '@/features/month/types'

export interface Attention {
  as_of: string
  /** commitments:read. needs_review counts open matches whose bank transaction can no longer back them. */
  matches: { suggested: number; needs_review: number } | null
  /** decisions:read */
  suggestions_pending: number | null
  /** decisions:read: open alerts per kind. */
  alerts_open: { kind: string; count: number }[] | null
  /** connections:read */
  connections: { needs_action: number; consent_expiring: number } | null
  /** connections:read and commitments:read: booked outgoing transactions since `since` with no open payment match. */
  unmatched_outgoing: { count: number; since: string } | null
  /** commitments:read: one line per currency with a commitment still due, equal to that currency's line of GET /outlook. */
  overdue: { currency: string; count: number; amount: Money }[] | null
}

export const attentionKey = ['attention'] as const

/** What needs the person's attention (B1). Every member is gated by its own grant on the server; null means no grant. */
export function useAttention(enabled = true) {
  return useQuery({
    queryKey: attentionKey,
    enabled,
    queryFn: ({ signal }) => apiFetch<Attention>('/api/v1/attention', { signal }),
  })
}

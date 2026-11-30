import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { holds } from '@/lib/auth'
import type { Money } from '@/features/month/types'

// GET /api/v1/attention (ADR-0087): exact server counts. A member is null when the caller lacks its grant ("cannot see"),
// which is not the same as 0 ("nothing").
export interface Attention {
  as_of: string
  matches: { suggested: number; needs_review: number } | null
  suggestions_pending: number | null
  alerts_open: { kind: string; count: number }[] | null
  connections: { needs_action: number; consent_expiring: number } | null
  unmatched_outgoing: { count: number; since: string } | null
  overdue: { currency: string; count: number; amount: Money }[] | null
}

export const attentionKey = ['attention'] as const

/** The route needs one of these grants; without any of them the query is not made. */
export function canReadAttention(grants: readonly string[] | undefined): boolean {
  return holds(grants, 'commitments:read') || holds(grants, 'decisions:read') || holds(grants, 'connections:read')
}

/**
 * How long the counts are reused (C-UI-S2B-3): 5 min, and not refetched when the window regains focus, because every
 * signed-in page shows them and GET /attention builds the outlook (a server write, tracked separately). They stay
 * current anyway: every successful write invalidates them (makeQueryClient in lib/query.ts), which covers the writes
 * they count (matches, suggestions and alerts, bank connections, payments and commitments).
 */
export const ATTENTION_STALE_MS = 5 * 60_000

export function useAttention(grants: readonly string[] | undefined) {
  return useQuery({
    queryKey: attentionKey,
    queryFn: ({ signal }) => apiFetch<Attention>('/api/v1/attention', { signal }),
    enabled: canReadAttention(grants),
    staleTime: ATTENTION_STALE_MS,
    refetchOnWindowFocus: false,
  })
}

/**
 * What waits in Review (spec v2 1.1): suggested and needs-review matches, pending suggestions and open alerts, each part
 * only when its member is present. Tone: the overdue hue when an integrity flag (needs_review) is set, else upcoming.
 * Counts are whole numbers from the server, never money.
 */
export function reviewCount(a: Attention | undefined): { count: number; urgent: boolean } {
  if (!a) return { count: 0, urgent: false }
  const alerts = (a.alerts_open ?? []).reduce((n, x) => n + x.count, 0)
  const count = (a.matches?.suggested ?? 0) + (a.matches?.needs_review ?? 0) + (a.suggestions_pending ?? 0) + alerts
  return { count, urgent: (a.matches?.needs_review ?? 0) > 0 }
}

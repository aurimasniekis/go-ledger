// Shape of GET /api/v1/attention (B1, ADR-0087): exact server counts. A member the caller holds no grant for is null,
// which is not the same as zero: null means "cannot see", 0 means "nothing". Amounts are decimal strings with their
// currency.
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { holds } from '@/lib/auth'
import type { Money } from '@/features/month/types'

export interface Attention {
  as_of: string
  /**
   * commitments:read. needs_review counts open matches whose bank transaction can no longer back them; it overlaps
   * suggested, so never add the two: to_review is their union, each match once (C-UI-S6-1).
   */
  matches: { suggested: number; needs_review: number; to_review: number } | null
  /** decisions:read */
  suggestions_pending: number | null
  /** sorting:read: open questions of the assistant (ADR-0122). */
  assistant_questions?: number | null
  /** income:read: expected income a payment was found for and that waits for an answer. Answered on the income pages, not in Review. */
  income_questions?: number | null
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

/** The route needs one of these grants; without any of them the query is not made. */
export function canReadAttention(grants: readonly string[] | undefined): boolean {
  return holds(grants, 'commitments:read') || holds(grants, 'decisions:read') || holds(grants, 'connections:read') || holds(grants, 'income:read')
}

/**
 * How long the counts are reused (C-UI-S2B-3): 5 min, and not refetched when the window regains focus, because every
 * signed-in page shows them and GET /attention builds the outlook (a server write, tracked separately). They stay
 * current anyway: every successful write invalidates them (makeQueryClient in lib/query.ts), which covers the writes
 * they count (matches, suggestions and alerts, bank connections, payments and commitments).
 */
export const ATTENTION_STALE_MS = 5 * 60_000

/** What needs the person's attention (B1). Every member is gated by its own grant on the server; null means no grant. */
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
 * What waits in Review (spec v2 1.1): matches to review (suggested or needing review, each once: the server's to_review),
 * pending suggestions and open alerts, each part
 * only when its member is present. Tone: the overdue hue when an integrity flag (needs_review) is set, else upcoming.
 * Counts are whole numbers from the server, never money.
 */
export function reviewCount(a: Attention | undefined): { count: number; urgent: boolean } {
  if (!a) return { count: 0, urgent: false }
  const alerts = (a.alerts_open ?? []).reduce((n, x) => n + x.count, 0)
  const count = (a.matches?.to_review ?? 0) + (a.suggestions_pending ?? 0) + (a.assistant_questions ?? 0) + alerts
  return { count, urgent: (a.matches?.needs_review ?? 0) > 0 }
}

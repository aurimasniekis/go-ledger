// A commitment's due dates of all months, and what a change would do to them (ADR-0027, amendment of 2027-01-01). The
// server says everything: which date is paid by what, which is left over, and since when it can be removed.
import { useQueries, useQuery, keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { apiFetch, ApiError } from '@/lib/api'
import { matchesKey } from '@/features/matches/api'
import type { PaymentMatch } from '@/features/matches/types'
import type { MonthItem } from '@/features/month/types'
import type { Page } from '@/lib/types'
import type { MoneyValue } from './types'

/** One due date in GET /commitments/{id}/occurrences: a month's item, with whether the schedule still has it. */
export interface DueDateItem extends MonthItem {
  cancelled_at?: string | null
  /** Unpaid, and the schedule as it is now does not have it: it can be removed. */
  left_over: boolean
  /** The day a change that is still ahead takes effect: it can be removed from then. */
  left_over_from: string | null
}

interface DueDatesPage extends Page<DueDateItem> {
  last_paid: DueDateItem | null
}

export interface DueAmount {
  due_date: string
  amount: MoneyValue
}

export type Outcome = 'kept_paid' | 'kept_unpaid' | 'kept_override' | 'rewritten' | 'removed' | 'created'

export interface DueDateChange {
  occurrence_id: string | null
  month: string
  outcome: Outcome
  before: DueAmount | null
  after: DueAmount | null
  left_over: boolean
  left_over_from: string | null
}

export interface EditPreviewAnswer {
  commitment_id: string
  version: number
  effective_from: string
  generated_through: string | null
  next_after_generated: DueAmount | null
  occurrences: DueDateChange[]
}

const path = (id: string) => '/api/v1/commitments/' + encodeURIComponent(id)
/** Under the occurrences: every payment, match and edit reads them again. */
export const dueDatesKey = (id: string) => ['occurrences', 'of-commitment', id] as const
const PAGE = 100
const pageOf = (id: string, cursor: string, signal?: AbortSignal) => apiFetch<DueDatesPage>(path(id) + '/occurrences?limit=' + PAGE + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), { signal })

/** The due dates of a commitment, newest first, a page at a time, with the one paid last. */
export function useDueDates(id: string) {
  return useInfiniteQuery({
    queryKey: [...dueDatesKey(id), 'pages'],
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) => pageOf(id, pageParam, signal),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  })
}

/**
 * The due dates left over by a change of schedule among the given commitments, by occurrence. The month's own answer does
 * not say it, so each commitment with something overdue is asked; what could not be read just has no pointer.
 */
export function useLeftOvers(commitments: string[]): Map<string, DueDateItem> {
  const ids = [...new Set(commitments)].sort()
  const answers = useQueries({ queries: ids.map((id) => ({ queryKey: [...dueDatesKey(id), 'first'], queryFn: ({ signal }: { signal: AbortSignal }) => pageOf(id, '', signal) })) })
  const out = new Map<string, DueDateItem>()
  for (const a of answers) for (const i of a.data?.items ?? []) if (i.left_over || i.left_over_from) out.set(i.id, i)
  return out
}

/** The due dates whose confirmed payment needs a look, because the bank changed or dropped it: never called paid. */
export function usePaymentsToReview(enabled: boolean): ReadonlySet<string> {
  const q = useQuery({
    queryKey: [...matchesKey, 'to-review-occurrences'],
    enabled,
    queryFn: ({ signal }) => apiFetch<Page<PaymentMatch>>('/api/v1/payment-matches?state=confirmed&needs_review=true&limit=100', { signal }),
  })
  return new Set((q.data?.items ?? []).map((m) => m.occurrence_id))
}

/**
 * What the change in the form would do, date by date. The server runs the edit and takes it back, holding its write lock,
 * so it is asked once the person pauses (`body` is the settled one), never on every key, and never again by itself.
 */
export function useEditPreview(id: string, version: number, body: Record<string, unknown> | undefined) {
  return useQuery({
    queryKey: ['commitments', 'preview', id, version, body ?? null],
    enabled: !!body,
    queryFn: ({ signal }) => apiFetch<EditPreviewAnswer>(path(id) + '/preview', { method: 'POST', headers: { 'Content-Type': 'application/merge-patch+json' }, json: { ...body, version }, signal }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: (n, e) => n < 1 && !(e instanceof ApiError),
  })
}

/** What one due date's payment is: nothing here says "paid" unless the server does. */
export function paidState(i: DueDateItem | undefined, toReview: ReadonlySet<string>): 'paid' | 'part' | 'review' | 'unknown' {
  if (!i) return 'unknown'
  if (toReview.has(i.id)) return 'review'
  return i.payment.status === 'paid' ? 'paid' : i.payment.status === 'partially_paid' ? 'part' : 'review'
}

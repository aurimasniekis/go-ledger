import { useEffect, useMemo } from 'react'
import { useQuery, type QueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { attentionKey } from '@/lib/attention'
import { usePagedList } from '@/lib/paged'
import type { Page } from '@/lib/types'
import { MATCH_DECISION, endsUndo, occurrenceChange } from '@/lib/undo-window'
import type { Money } from '@/features/month/types'
import { canTakePayment } from './choose'
import type { LatestMatchingRun, MatchAction, MatchRef, MatchingRunResult, OccurrenceLite, PaymentMatch } from './types'

/** Every cached query of this screen starts with this key, so one invalidation reloads them all. */
export const matchesKey = ['payment-matches'] as const

/**
 * Loads again what a decision on a match, or its undo, changes: every match list (which decision can still be undone
 * changes without the match's version changing), the occurrences, the outlook and the Review counts.
 */
export function refreshMatches(qc: QueryClient): Promise<unknown> {
  return Promise.all([matchesKey, ['occurrences'], ['outlook'], ['estimate'], attentionKey].map((queryKey) => qc.invalidateQueries({ queryKey })))
}

const base = '/api/v1/payment-matches'

export interface ActionInput {
  action: MatchAction
  /** The match version the person saw: a stale one is refused with 409 version_conflict. */
  version: number
  reason?: string
  /** Only for correct. */
  amount?: string
  currency?: string
  allowOverpayment?: boolean
}

/** Runs one action on a match. The response is the saved match: nothing is saved until it arrives. */
export function matchAction(id: string, a: ActionInput): Promise<PaymentMatch> {
  const json: Record<string, unknown> = { version: a.version }
  if (a.reason) json.reason = a.reason
  if (a.action === 'correct') json.amount = { amount: a.amount, currency: a.currency }
  if (a.allowOverpayment && (a.action === 'correct' || a.action === 'confirm')) json.allow_overpayment = true
  return apiFetch<PaymentMatch>(`${base}/${encodeURIComponent(id)}/${a.action}`, {
    method: 'POST',
    headers: { 'If-Match': `"${a.version}"` },
    json,
  }).then(endsUndo(MATCH_DECISION))
}

/** The person's own match (C-HAND-1): this payment pays this occurrence. It is confirmed at once, and an earlier rejection of the pair stays in the history. */
export function createMatch(a: { transactionId: string; occurrenceId: string; amount: Money; allowOverpayment?: boolean }): Promise<PaymentMatch> {
  const json = { transaction_id: a.transactionId, occurrence_id: a.occurrenceId, amount: a.amount, ...(a.allowOverpayment ? { allow_overpayment: true } : {}) }
  return apiFetch<PaymentMatch>(base, { method: 'POST', json }).then(endsUndo(MATCH_DECISION)).then(endsUndo(occurrenceChange(a.occurrenceId)))
}

/** Every match of one occurrence or of one transaction, whatever its state, in the order they were made. */
export async function readMatches(of: { occurrence_id?: string; transaction_id?: string }, signal?: AbortSignal): Promise<PaymentMatch[]> {
  const out: PaymentMatch[] = []
  let cursor: string | null = null
  do {
    const q = new URLSearchParams({ ...of, limit: '100', ...(cursor ? { cursor } : {}) })
    const page: Page<PaymentMatch> = await apiFetch<Page<PaymentMatch>>(`${base}?${q.toString()}`, { signal })
    out.push(...page.items)
    cursor = page.next_cursor
  } while (cursor)
  return out
}

/** The matches of an occurrence or a transaction, under matchesKey: every decision reads them again. */
export function useMatchesOf(of: { occurrence_id?: string; transaction_id?: string }, enabled = true) {
  return useQuery({ queryKey: [...matchesKey, 'of', of], enabled, queryFn: ({ signal }) => readMatches(of, signal) })
}

/** The most matches one group request may name (OpenAPI PaymentMatchGroupInput). */
export const GROUP_MAX = 20

const group = (path: string, matches: MatchRef[], reason?: string) =>
  apiFetch<{ matches: PaymentMatch[] }>(`${base}/${path}`, { method: 'POST', json: { matches, ...(reason ? { reason } : {}) } })
    .then(endsUndo(MATCH_DECISION))
    .then((g) => g.matches)

/** Rejects several suggestions of one occurrence as one decision: all of them or none (ADR-0045, second amendment). */
export const rejectGroup = (matches: MatchRef[], reason?: string) => group('reject-group', matches, reason)

/** Takes a rejection of several matches back, all or none. `matches` is the server's own undo_matches, sent back as it came. */
export const unrejectGroup = (matches: MatchRef[]) => group('unreject-group', matches)

/** "This is the payment I recorded" (D45): confirms the suggestion and replaces the listed manual records, in one save. */
export function confirmReplacing(id: string, a: { version: number; manualPaymentIds: string[]; reason?: string; allowOverpayment?: boolean }): Promise<PaymentMatch> {
  const json: Record<string, unknown> = { version: a.version, manual_payment_ids: a.manualPaymentIds }
  if (a.reason) json.reason = a.reason
  if (a.allowOverpayment) json.allow_overpayment = true
  return apiFetch<PaymentMatch>(`${base}/${encodeURIComponent(id)}/confirm-replacing`, { method: 'POST', headers: { 'If-Match': `"${a.version}"` }, json }).then(endsUndo(MATCH_DECISION))
}

/** Asks the matching engine to run now (it also runs after every bank refresh). */
export function runMatching(): Promise<MatchingRunResult> {
  return apiFetch<MatchingRunResult>('/api/v1/payment-matching/runs', { method: 'POST', json: {} })
}

/** Same prefix as the matches, so a run (or any match change) reloads the latest-run state too. */
export const latestRunKey = [...matchesKey, 'latest-run'] as const

/** One match. Under matchesKey, so every decision loads it again. */
export const matchPath = (id: string) => `${base}/${encodeURIComponent(id)}`
export const matchQuery = (id: string) => ({
  queryKey: [...matchesKey, 'one', id] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<PaymentMatch>(matchPath(id), { signal }),
})

/**
 * A match decided on this view, as the server has it now: its `undo` ends with the next decision although the match
 * itself does not change. Once it has ended it never comes back, so the match is not read again after that.
 */
export function useDecidedMatch(saved: PaymentMatch | undefined): PaymentMatch | undefined {
  const latest = (read: PaymentMatch | undefined) => (read && saved && read.version >= saved.version ? read : saved)
  const open = (m: PaymentMatch | undefined) => !!m && !!m.undo && m.undo !== 'none'
  const q = useQuery({ ...matchQuery(saved?.id ?? ''), enabled: (query) => open(latest(query.state.data)) })
  return latest(q.data)
}

/** GET /payment-matches/counts: exact counts per review segment, each match once in to_review (C-UI-S6-1, the S6-API counts). */
export interface PaymentMatchCounts {
  to_review: number
  confirmed: number
  closed: number
}

/** The segment counts. Under matchesKey, so every action's invalidation reloads them with the lists. */
export function useMatchCounts(enabled = true) {
  return useQuery({ queryKey: [...matchesKey, 'counts'], enabled, queryFn: ({ signal }) => apiFetch<PaymentMatchCounts>('/api/v1/payment-matches/counts', { signal }) })
}

/** The outcome of the latest matching run, including whether every rule was evaluated (X2d). */
export function useLatestRun() {
  return useQuery({ queryKey: latestRunKey, queryFn: () => apiFetch<LatestMatchingRun>('/api/v1/payment-matching/runs/latest') })
}

/**
 * The occurrences that have a suggestion waiting, for a pointer from the month view. It reads every page of the queue,
 * and is unknown (no pointer) until the last one has loaded. A failure just means no pointer.
 */
/** Occurrences with a suggested match waiting for review. `enabled` false (no commitments:read) makes no request. */
export function useWaitingSuggestions(enabled = true): ReadonlySet<string> | undefined {
  const byOccurrence = useSuggestionsByOccurrence(enabled)
  return useMemo(() => (byOccurrence ? new Set(byOccurrence.keys()) : undefined), [byOccurrence])
}

/**
 * The same waiting suggestions, by occurrence: the Monthly view's pointer names the bank transaction (description and
 * amount as the provider reported them). Undefined until every page has loaded.
 */
export function useSuggestionsByOccurrence(enabled = true): ReadonlyMap<string, PaymentMatch[]> | undefined {
  const q = usePagedList<PaymentMatch>(matchesKey, base, { state: 'suggested' }, { enabled })
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = q
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage()
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage])
  return useMemo(() => {
    if (!q.data || hasNextPage) return undefined
    const m = new Map<string, PaymentMatch[]>()
    for (const s of q.data) m.set(s.occurrence_id, [...(m.get(s.occurrence_id) ?? []), s])
    return m
  }, [q.data, hasNextPage])
}

export function useOccurrence(id: string, enabled = true) {
  return useQuery({ queryKey: ['occurrences', 'detail', id], enabled, queryFn: ({ signal }) => apiFetch<OccurrenceLite>(`/api/v1/occurrences/${encodeURIComponent(id)}`, { signal }) })
}

/**
 * Whether a closed match can be made again by hand, or what stands instead: the pair has an open match already, or its
 * occurrence needs no payment. While that is being read nothing is offered; when it cannot be read, the dialog says it.
 */
export function useMatchAgain(m: { occurrence_id: string; transaction_id: string }, enabled: boolean, unusable?: string): { offer: boolean; instead?: string } {
  const o = useOccurrence(m.occurrence_id, enabled)
  const of = useMatchesOf({ occurrence_id: m.occurrence_id }, enabled)
  if (!enabled || o.isPending || of.isPending) return { offer: false }
  const pair = of.data?.filter((x) => x.transaction_id === m.transaction_id)
  if (pair?.some((x) => x.state === 'confirmed')) return { offer: false, instead: 'Matched again' }
  if (pair?.some((x) => x.state === 'suggested')) return { offer: false, instead: 'Waiting in To review' }
  if (o.data?.cancelled_at) return { offer: false, instead: 'Cancelled' }
  if (o.data && !canTakePayment(o.data)) return { offer: false, instead: 'Already paid' }
  if (unusable) return { offer: false, instead: unusable }
  return { offer: true }
}

export function useCommitmentName(id: string | undefined) {
  return useQuery({ ...commitmentLite(id), select: (c) => c.name })
}

/** The commitment's name and kind (for the kind icon); one cached request serves both hooks. */
export function useCommitmentLite(id: string | undefined) {
  return useQuery(commitmentLite(id))
}

const commitmentLite = (id: string | undefined) => ({
  queryKey: ['commitments', 'lite', id] as const,
  enabled: !!id,
  queryFn: async ({ signal }: { signal: AbortSignal }) => {
    const c = await apiFetch<{ name: string; kind?: string | null }>(`/api/v1/commitments/${encodeURIComponent(id!)}`, { signal })
    return { name: c.name, kind: c.kind ?? null }
  },
})

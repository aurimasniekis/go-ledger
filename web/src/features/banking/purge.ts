import type { QueryClient } from '@tanstack/react-query'
import { ApiError, apiFetch, type ReauthWords, answerUnknown, isGone } from '@/lib/api'
import { methodsQuery } from '@/lib/oidc'
import type { Page } from '@/lib/types'
import { connectionPath, connectionsKey } from './api'
import type { BankConnection } from './types'

// Deleting a disconnected bank and what is stored from it (ADR-0111): the preview, the deletion and what its answer means.

/** What a deletion deletes, removes, keeps and changes: counts only. */
export interface PurgeCounts {
  deleted: { accounts: number; balances: number; transactions: number; refresh_runs: number; merchant_enrichments: number; derived_assignments: number; derived_matches: number; derived_details: number }
  removed_decisions: { merchant_decisions: number; assignments: number; bucket_members: number; transfer_marks: number; account_purposes: number; transaction_details: number; income_links: number }
  kept_matches: { paid_evidence: number; within_tolerance: number; replacing_manual_payments: number; other_history: number; closed_suggestions: number; occurrences: number }
  changed: { suggestions_superseded: number; alerts_resolved: number; income_arrivals: number; incomes_without_account: number }
}
export interface PurgePreview extends PurgeCounts {
  connection_id: string
  can_purge: boolean
  /** Error codes of the deletion: why it would be refused now. */
  refusals: string[]
  /** What the deletion has to repeat; null when it would be refused. */
  confirmation: string | null
  as_of: string
  version: number
}
export interface Purged extends PurgeCounts {
  connection_id: string
  purged_at: string
  /** The backup's name without its directory. It still holds the deleted data. */
  backup_file: string
}

/** Outside connectionsKey: what is on the screen is what gets confirmed, so nothing but the person loads it again. */
export const previewKey = ['bank-purge-preview'] as const
export const readPreview = (id: string, signal?: AbortSignal) => apiFetch<PurgePreview>(connectionPath(id) + '/purge-preview', { signal })

export type PurgeAnswer = { deleted: Purged } | { refused: ApiError }

/** A deletion sent from this page: no answer yet, an answer that broke off, or an error that does not say what happened. */
export type Unanswered = 'sent' | 'broke' | 'error'
/** What this page has sent for one bank and what came of it. It lives as long as the page, not as long as a sheet. */
interface Attempts {
  unknown: Map<object, Unanswered>
  /** The answer of the one that deleted it, for a sheet that was not there when it came. */
  purged?: Purged
}
const attempts = new WeakMap<QueryClient, Map<string, Attempts>>()
function of(qc: QueryClient, id: string): Attempts {
  const all = attempts.get(qc) ?? new Map<string, Attempts>()
  attempts.set(qc, all)
  const one = all.get(id) ?? { unknown: new Map() }
  all.set(id, one)
  return one
}
/** Whether it is not known what became of a deletion sent from this page, and how it was left. */
export const unanswered = (qc: QueryClient, id: string): Unanswered | undefined => [...of(qc, id).unknown.values()].at(-1)
export const purgedHere = (qc: QueryClient, id: string) => of(qc, id).purged

/**
 * The refusals that the server gives while it holds the lock a deletion holds (ADR-0111): an earlier request for this
 * bank has ended, and it did not delete it. Every other refusal is about the new request only.
 */
const EARLIER_ENDED = ['purge_preview_changed', 'version_conflict', 'connection_not_disconnected', 'purge_backup_failed', 'dependency_unavailable']
/** Whether a refusal with this code proves that no earlier deletion of the bank still runs, or has deleted it. */
export const endedEarlier = (code: string) => EARLIER_ENDED.includes(code)

/** `deleteBank`, with what it leaves unknown noted for this page. */
export async function deleteNoted(qc: QueryClient, shown: PurgePreview, reauth: ReauthWords): Promise<PurgeAnswer> {
  const one = of(qc, shown.connection_id)
  const mine = {}
  const earlier = one.unknown.size > 0
  one.unknown.set(mine, 'sent')
  try {
    const answer = await deleteBank(shown, reauth)
    if ('deleted' in answer) {
      one.purged = answer.deleted
      one.unknown.clear()
    } else if (endedEarlier(answer.refused.code)) one.unknown.clear()
    // A bank that is gone leaves the question of the earlier request open: it may be the one that deleted it.
    else if (!(earlier && isGone(answer.refused))) one.unknown.delete(mine)
    return answer
  } catch (e) {
    one.unknown.set(mine, e instanceof ApiError ? 'error' : 'broke')
    throw e
  }
}

/**
 * The 5xx of this route that say that nothing was deleted: the backup could not be written, or backup and deletion ran out
 * of time, which is the only thing dependency_unavailable means here.
 */
const NOT_DONE = ['purge_backup_failed', 'dependency_unavailable']
/** Only Ledger's own words are a refusal: a proxy's 4xx, 404 or 503 says nothing, and the request may have gone through. */
const refusal = (e: unknown): e is ApiError => e instanceof ApiError && e.code !== 'unknown' && (!answerUnknown(e) || (e.status === 503 && NOT_DONE.includes(e.code)))

/** Deletes what `shown` says, or nothing. It throws when it is not known whether the bank was deleted. */
async function deleteBank(shown: PurgePreview, reauth: ReauthWords): Promise<PurgeAnswer> {
  try {
    const json = { confirmation: shown.confirmation, version: shown.version }
    // leaveTold: the words for the identity provider say that the person comes back and starts again.
    const deleted = await apiFetch<Purged>(connectionPath(shown.connection_id) + '/purge', { method: 'POST', json, reauth, leaveTold: true })
    // An answer that is not Ledger's does not say that anything was deleted.
    if (!deleted?.connection_id || !deleted.backup_file) throw new ApiError(200, {})
    return { deleted }
  } catch (e) {
    if (refusal(e)) return { refused: e }
    throw e
  }
}

// 'own-secret-writes' was not read from the server: it is what the settings page wrote (features/settings/own-writes).
const KEPT: unknown[] = ['session', 'me', methodsQuery.queryKey[0], previewKey[0], 'own-secret-writes']

/**
 * Drops everything read before a deletion, so no page shows the bank's data from the cache, not even while it loads
 * again. The list of banks stays on the screen, without `gone`, and is read again.
 */
export function forgetBankData(qc: QueryClient, gone?: string) {
  const others = (q: { queryKey: readonly unknown[] }) => !KEPT.includes(q.queryKey[0]) && q.queryKey[0] !== connectionsKey[0]
  qc.removeQueries({ type: 'inactive', predicate: (q) => others(q) || q.queryKey[0] === connectionsKey[0] })
  void qc.resetQueries({ predicate: others })
  if (gone)
    qc.setQueryData<{ pages: Page<BankConnection>[]; pageParams: unknown[] }>([...connectionsKey, {}], (d) => d && { ...d, pages: d.pages.map((p) => ({ ...p, items: p.items.filter((c) => c.id !== gone) })) })
  void qc.invalidateQueries({ queryKey: connectionsKey })
}

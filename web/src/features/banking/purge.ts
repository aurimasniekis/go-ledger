import type { QueryClient } from '@tanstack/react-query'
import { ApiError, apiFetch, type ReauthWords } from '@/lib/api'
import { methodsQuery } from '@/lib/oidc'
import type { Page } from '@/lib/types'
import { connectionPath, connectionsKey } from './api'
import type { BankConnection } from './types'

// Deleting a disconnected bank and what is stored from it (ADR-0111): the preview, the deletion and what its answer means.

/** What a deletion deletes, removes, keeps and changes: counts only. */
export interface PurgeCounts {
  deleted: { accounts: number; balances: number; transactions: number; refresh_runs: number; merchant_enrichments: number; derived_assignments: number; derived_matches: number }
  removed_decisions: { merchant_decisions: number; assignments: number; bucket_members: number; transfer_marks: number; account_purposes: number }
  kept_matches: { paid_evidence: number; within_tolerance: number; replacing_manual_payments: number; other_history: number; closed_suggestions: number; occurrences: number }
  changed: { suggestions_superseded: number; alerts_resolved: number }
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

/**
 * The 5xx of this route that say that nothing was deleted: the backup could not be written, or backup and deletion ran out
 * of time, which is the only thing dependency_unavailable means here.
 */
const NOT_DONE = ['purge_backup_failed', 'dependency_unavailable']
/** Only Ledger's own words are a refusal: a proxy's 4xx or 503 has no code, and the request may have gone through. */
const refusal = (e: unknown): e is ApiError => e instanceof ApiError && e.code !== 'unknown' && (e.status < 500 || (e.status === 503 && NOT_DONE.includes(e.code)))

/** Deletes what `shown` says, or nothing. It throws when it is not known whether the bank was deleted. */
export async function deleteBank(shown: PurgePreview, reauth: ReauthWords): Promise<PurgeAnswer> {
  try {
    const json = { confirmation: shown.confirmation, version: shown.version }
    // leaveTold: the words for the identity provider say that the person comes back and starts again.
    return { deleted: await apiFetch<Purged>(connectionPath(shown.connection_id) + '/purge', { method: 'POST', json, reauth, leaveTold: true }) }
  } catch (e) {
    if (refusal(e)) return { refused: e }
    throw e
  }
}

const KEPT: unknown[] = ['session', 'me', methodsQuery.queryKey[0], previewKey[0]]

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

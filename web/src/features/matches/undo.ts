import { UndoRefused } from '@/components/toast'
import { ApiError } from '@/lib/api'
import { isVersionConflict } from '@/lib/optimistic-save'
import { matchAction } from './api'
import type { PaymentMatch } from './types'

/** The server's rule for taking back a reject (ADR-0045 amendment, D-REJECT-UNDO), in plain words. */
export const REJECT_UNDO_RULE = 'You can undo this for as long as nothing later depends on it.'

/**
 * How long a reject's toast offers its Undo. Longer than the default 8 s: a reject takes one step, and until the
 * server reports which rejects it would still take back, no list offers this Undo a second time.
 */
export const REJECT_UNDO_MS = 20_000

/**
 * Un-reject (ADR-0045 amendment) as a toast's Undo. The server alone decides whether it may: a refusal that can never
 * succeed drops the Undo and says why.
 */
export async function undoRejection(m: Pick<PaymentMatch, 'id' | 'version'>): Promise<PaymentMatch> {
  try {
    return await matchAction(m.id, { action: 'unreject', version: m.version })
  } catch (e) {
    const code = e instanceof ApiError ? e.code : ''
    if (code === 'match_undo_window_closed') throw new UndoRefused('Undo is no longer possible: you decided another match since, or something else changed this occurrence. The suggestion stays rejected.')
    if (code === 'match_undo_not_decider') throw new UndoRefused('Only the person who rejected this suggestion can undo it. It stays rejected.')
    if (code === 'invalid_match_state') throw new UndoRefused('This match is not a rejected suggestion any more, so there is nothing to undo. Reload the list to see its current state.')
    if (isVersionConflict(e)) throw new UndoRefused('Something else changed this match since you rejected it, so the undo was not applied and is no longer offered here. Reload the list to see its current state.')
    throw e
  }
}

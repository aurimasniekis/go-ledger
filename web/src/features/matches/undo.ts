import { useRef, useState } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { STICKY, UndoRefused, useToast, type ToastInput } from '@/components/toast'
import { isGone, mayBeSaved, maybeSavedText } from '@/lib/saves'
import { ApiError } from '@/lib/api'
import { isVersionConflict } from '@/lib/optimistic-save'
import { MATCH_DECISION, endsUndo, occurrenceChange } from '@/lib/undo-window'
import { matchAction, refreshMatches, unrejectGroup } from './api'
import type { PaymentMatch } from './types'

/** The server's rule for taking back a reject (ADR-0045 amendments, D-REJECT-UNDO), in plain words. */
export const REJECT_UNDO_RULE = 'You can undo this until you decide another match or something else changes this occurrence.'

/** What stays possible once the Undo is over (C-HAND-1), said only of a payment that can be chosen (canChooseAgain). */
export const AFTER_ALL = 'You can still choose it yourself.'

/** The same rule where the Undo's notification closes with no control left in sight (the transaction panel): it names the other place. */
export const REJECT_UNDO_ELSEWHERE = 'You can undo this here, or in Review under Recently decided, until you decide another match or something else changes this occurrence.'

/** What ends the Undo of a decision on this match, for its notification (ToastInput.undoEnds). */
export const undoEnds = (m: Pick<PaymentMatch, 'occurrence_id'>) => [MATCH_DECISION, occurrenceChange(m.occurrence_id)]

type Undoable = Pick<PaymentMatch, 'id' | 'version' | 'occurrence_id' | 'undo' | 'undo_matches'>

/** Whether the server would take the decision back now. The browser never works this out for itself. */
export const canUndo = (m: Pick<PaymentMatch, 'undo'> | undefined) => !!m && !!m.undo && m.undo !== 'none'

/** How many matches the undo brings back: a rejection of several is taken back whole. */
const size = (m: Undoable) => (m.undo === 'unreject_group' ? (m.undo_matches?.length ?? 1) : 1)

/** The Undo button's words, and what they add for a screen reader. */
export function undoWords(m: Undoable): { label: string; of: string } {
  const n = size(m)
  if (n > 1) return { label: n === 2 ? 'Undo both' : 'Undo all ' + n, of: 'rejections' }
  return { label: 'Undo', of: m.undo === 'unconfirm' ? 'this confirmation' : 'this rejection' }
}

/** What the notification says once the decision is taken back. */
export function undoneToast(m: Undoable, name = 'the match', where?: string): ToastInput {
  const n = size(m)
  // It goes with the next decision, so it never stands beside that decision's own notification.
  const staleOn = [MATCH_DECISION]
  if (n > 1) return { staleOn, title: 'Undone: ' + n + ' suggestions' + (where ? ' for ' + where : '') + ' are back', description: 'They wait under To review for your decision.' }
  return {
    staleOn,
    title: 'Undone: ' + name + ' is a suggestion again',
    description: m.undo === 'unconfirm' ? 'It waits under To review' + (where ? ' and no longer pays ' + where + '.' : '; the occurrence is no longer paid by this transaction.') : 'It waits under To review for your decision' + (where ? ' on ' + where : '') + '.',
  }
}

const WORDS = {
  unconfirm: {
    match_undo_window_closed: 'Undo is no longer possible: another match was decided or corrected since, or this match or occurrence has changed. The match stays confirmed; if it is wrong, use Unmatch in the Confirmed list.',
    match_undo_not_decider: 'Only the person who confirmed this match can undo it. The match stays confirmed.',
    invalid_match_state: 'This match was not a suggestion before, so it cannot go back to one. Use Unmatch in the Confirmed list.',
    version_conflict: 'This match has changed since you saved it, so the undo was not applied and is no longer offered here. The match stays as it is now; reload the list to see its current state.',
    forbidden: 'Your account may no longer change payment matches, so this Undo was not applied.',
  },
  unreject: {
    match_undo_window_closed: 'Another match was decided or corrected since, or this occurrence changed. It stays rejected.',
    match_undo_not_decider: 'Only the person who rejected this suggestion can undo it. It stays rejected.',
    invalid_match_state: 'This match is not a rejected suggestion any more, so there is nothing to undo. Reload the list to see its current state.',
    version_conflict: 'This match has changed since you rejected it, so nothing was undone. Reload the list to see its current state.',
    forbidden: 'Your account may no longer change payment matches, so this Undo was not applied.',
  },
  unreject_group: {
    match_undo_window_closed: 'Another match was decided or corrected since, or this occurrence changed. They stay rejected.',
    match_undo_not_decider: 'Only the person who rejected these suggestions can undo it. They stay rejected.',
    invalid_match_state: 'One of these matches is not a rejected suggestion any more, so none was brought back. Reload the list to see their current state.',
    version_conflict: 'One of these matches has changed since you rejected them, so none was brought back. Reload the list to see their current state.',
    forbidden: 'Your account may no longer change payment matches, so this Undo was not applied.',
  },
} as const

/**
 * Takes a decision back with the undo the server named for it (ADR-0045). A refusal that can never succeed is an
 * UndoRefused with the reason in plain words: whoever offers the Undo drops it. Anything else can be tried again.
 */
export async function takeBack(m: Undoable, reason?: string): Promise<void> {
  const kind = m.undo === 'none' ? 'unreject' : m.undo
  try {
    if (kind === 'unreject_group') await unrejectGroup(m.undo_matches ?? [])
    else await matchAction(m.id, { action: kind, version: m.version, ...(reason ? { reason } : {}) })
  } catch (e) {
    if (!(e instanceof ApiError)) throw e
    // Nothing is known of what became of it, whatever else the answer says: it can be tried again.
    if (mayBeSaved(e)) throw e
    // An earlier press was saved and only its answer was lost: the suggestion is back, which is what was asked for.
    if (isVersionConflict(e) && (e.reconciliation?.current as Partial<PaymentMatch> | undefined)?.state === 'suggested') return
    const words: Partial<Record<string, string>> = WORDS[kind]
    if (e.code === 'match_group_mismatch') throw new UndoRefused('These suggestions were not rejected together as this page has them, so none was brought back. Reload the list to see their current state.')
    if (isGone(e)) throw new UndoRefused('This match no longer exists: its commitment or occurrence was removed. There is nothing to undo.')
    const why = e.code ? words[e.code] : undefined
    if (why) throw new UndoRefused(why)
    throw e
  }
}

/** The Undo of a decision's notification: only when the server says it would take it back, and gone once that ends. */
export function undoOffer(saved: PaymentMatch, qc: QueryClient, show: (t: ToastInput) => void, name?: string, where?: string): Pick<ToastInput, 'undo' | 'undoEnds' | 'undoLabel'> {
  if (!canUndo(saved)) return {}
  return {
    undoEnds: undoEnds(saved),
    undoLabel: undoWords(saved).label,
    undo: async () => {
      try {
        await takeBack(saved)
      } finally {
        void refreshMatches(qc)
      }
      show(undoneToast(saved, name, where))
    },
  }
}

/**
 * The Undo of a decided card or a list row. It is one save at a time, reports in a notification, and stays pending until
 * the lists have loaded again, so the button never stands there for a decision that is already taken back.
 */
export function useTakeBack() {
  const qc = useQueryClient()
  const toast = useToast()
  const running = useRef(false)
  /** The match whose Undo once got no answer that says what became of it. */
  const unsure = useRef<string | null>(null)
  const [undoing, setUndoing] = useState(false)
  const [refused, setRefused] = useState(false)
  const undo = async (m: Undoable, name?: string, where?: string) => {
    if (running.current) return
    running.current = true
    setUndoing(true)
    try {
      await takeBack(m)
      // Also when an earlier press was saved and only its answer was lost: the decision's own notification goes.
      endsUndo(MATCH_DECISION)(undefined)
      toast(undoneToast(m, name, where))
    } catch (e) {
      if (e instanceof UndoRefused) {
        setRefused(true)
        // Its notification may still offer the same Undo, which would only be refused again.
        endsUndo(occurrenceChange(m.occurrence_id))(undefined)
      }
      // It stays until dismissed and says which match: the card or row may be far away by the time it is read.
      // After such a try, a later refusal does not say the decision stands: it may be taken back by it.
      const unconfirmed = !(e instanceof UndoRefused) && (mayBeSaved(e) || unsure.current === m.id)
      if (unconfirmed) unsure.current = m.id
      const why = e instanceof Error ? e.message : 'The request failed.'
      const refusedTitle = unsure.current === m.id ? 'Undo no longer offered' : 'Not undone'
      toast({ title: (unconfirmed ? 'Undo not confirmed' : refusedTitle) + (where ? ': ' + where : ''), tone: 'error', duration: STICKY, description: unconfirmed ? maybeSavedText(why, 'The change may be undone: check before you try again.') : why })
    } finally {
      await refreshMatches(qc)
      running.current = false
      setUndoing(false)
    }
  }
  return { undoing, refused, undo }
}

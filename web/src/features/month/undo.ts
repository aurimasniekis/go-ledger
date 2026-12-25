import { UndoRefused, UndoUnconfirmed, type ToastInput } from '@/components/toast'
import { isVersionConflict } from '@/lib/optimistic-save'
import { isGone, mayBeSaved } from '@/lib/saves'
import { deletePayment, getOverride, setStatusOverride, undoStatusOverride } from './api'
import type { ManualPayment } from './types'

// The Undos of a payment record and of a status set by hand. Each one reads the lists again however it ends
// (`reload`), acts only on what it made (the record's own ID, or the version it left), and after a try that got no
// answer says nothing about how things stand that Ledger has not just answered (ADR-0116, point 8).

type Show = (t: ToastInput) => void

/** The Undo of a recorded payment, wherever it was recorded: deletes that record and no other one. */
export function paymentUndo(saved: Pick<ManualPayment, 'id' | 'occurrence_id' | 'version'>, reload: () => unknown, show: Show) {
  let unanswered = false
  return async () => {
    try {
      await deletePayment(saved)
    } catch (e) {
      if (isGone(e)) {
        show({ title: 'The payment record is gone', description: unanswered ? 'It was removed, perhaps by your earlier try.' : 'It is no longer there: it was deleted elsewhere.' })
        return
      }
      if (mayBeSaved(e)) unanswered = true
      if (isVersionConflict(e)) throw new UndoRefused('The record changed elsewhere since you made it, so it was not deleted. Change it from the Monthly view.')
      throw e
    } finally {
      await reload()
    }
  }
}

/** The override as it is now. A failed read leaves it unknown, so nothing is claimed about it. */
async function readOverride(occurrenceId: string) {
  try {
    return await getOverride(occurrenceId)
  } catch (e) {
    if (isGone(e)) return null
    throw new UndoUnconfirmed()
  }
}

/**
 * The Undo of "Mark paid": takes the override off, on the version that mark made. When the server says that this version
 * is not the latest, or that there is no override, the occurrence is read to say which.
 */
export function markPaidUndo(occurrenceId: string, version: number, reload: () => unknown, show: Show) {
  return async () => {
    try {
      await undoStatusOverride(occurrenceId, version)
    } catch (e) {
      if (!isVersionConflict(e) && !isGone(e)) throw e
      const now = await readOverride(occurrenceId)
      if (!now) show({ title: 'Nothing left to undo', description: 'This payment is no longer in Ledger.' })
      else if (now.status !== 'paid') show({ title: 'Your "paid" status is off', description: 'It is no longer on this payment, perhaps by an earlier try.' })
      else throw new UndoRefused('This payment changed since you marked it, and it has a "paid" status set by you now, so this Undo did not take it off. Use Undo override on its row if you want it gone.')
    } finally {
      await reload()
    }
  }
}

/** The Undo of "Undo override": sets the same status again, on the version the removal left. */
export function overrideAgain(occurrenceId: string, version: number, before: { status: 'paid' | 'unpaid'; reason: string }, reload: () => unknown, show: Show) {
  return async () => {
    try {
      await setStatusOverride(occurrenceId, version, { status: before.status, reason: before.reason })
    } catch (e) {
      if (!isVersionConflict(e) && !isGone(e)) throw e
      const now = await readOverride(occurrenceId)
      if (!now) show({ title: 'Nothing left to undo', description: 'This payment is no longer in Ledger.' })
      else if (now.status === before.status && now.reason === before.reason) show({ title: 'Your status is set', description: 'It is on this payment again, perhaps by an earlier try.' })
      else throw new UndoRefused('This payment changed since, so your status was not set by this try. Check its row before you set it again.')
    } finally {
      await reload()
    }
  }
}

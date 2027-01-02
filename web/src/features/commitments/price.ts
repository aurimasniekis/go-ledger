// The expected amount of one due date (ADR-0129). The server decides what an amount does to a date: nothing here adds or
// compares money beyond telling two decimal strings apart.
import { useQueryClient } from '@tanstack/react-query'
import { UndoRefused, type ToastInput } from '@/components/toast'
import { apiFetch } from '@/lib/api'
import { isVersionConflict } from '@/lib/optimistic-save'
import { endsUndo, occurrenceChange } from '@/lib/undo-window'
import { PAYMENT_KEYS } from '@/features/home/api'
import { isZeroAmount } from '@/features/month/month'
import { overriddenShort } from '@/features/month/month-model'
import type { Money, MonthItem, PaymentState } from '@/features/month/types'
import { getCommitment, patchCommitment, useInvalidateCommitments } from './api'
import type { DueDateItem } from './due-dates'

/** A person's change of one date's expected amount, while it can be taken back. */
export type AmountChange = NonNullable<MonthItem['amount_change']>

export interface DueDate {
  id: string
  commitment_id: string
  month: string
  due_date: string
  amount: Money
  version: number
  payment: PaymentState
  cancelled_at?: string | null
  amount_change?: AmountChange | null
}

const path = (id: string) => '/api/v1/occurrences/' + encodeURIComponent(id)
export const dueDateKey = (id: string) => ['occurrences', 'one', id] as const
export const getDueDate = (id: string) => apiFetch<DueDate>(path(id))

export const setExpectedAmount = (id: string, version: number, amount: Money) =>
  apiFetch<DueDate>(path(id) + '/expected-amount', { method: 'PUT', headers: { 'If-Match': `"${version}"` }, json: { amount } }).then(endsUndo(occurrenceChange(id)))

export const restoreExpectedAmount = (id: string, version: number) =>
  apiFetch<DueDate>(path(id) + '/expected-amount', { method: 'DELETE', headers: { 'If-Match': `"${version}"` } }).then(endsUndo(occurrenceChange(id)))

/** The date as it would be with this amount; nothing is saved. */
export const previewExpectedAmount = (id: string, version: number, amount: Money, signal?: AbortSignal) =>
  apiFetch<DueDate>(path(id) + '/expected-amount/preview', { method: 'POST', headers: { 'If-Match': `"${version}"` }, json: { amount }, signal })

/** The commitment's stored due dates after the given day, cancelled ones left out. Pages run newest first. */
export async function laterDueDates(commitmentId: string, after: string, signal?: AbortSignal): Promise<DueDateItem[]> {
  const out: DueDateItem[] = []
  let cursor = ''
  do {
    const page = await apiFetch<{ items: DueDateItem[]; next_cursor?: string | null }>(
      '/api/v1/commitments/' + encodeURIComponent(commitmentId) + '/occurrences?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
      { signal },
    )
    out.push(...page.items.filter((i) => i.due_date > after && !i.cancelled_at))
    cursor = page.items.every((i) => i.due_date > after) ? (page.next_cursor ?? '') : ''
  } while (cursor)
  return out
}

/** Everything a change of an expected amount makes stale. */
export function useReloadPrices() {
  const qc = useQueryClient()
  const commitments = useInvalidateCommitments()
  return () => Promise.all([commitments(), ...PAYMENT_KEYS.map((queryKey) => qc.invalidateQueries({ queryKey }))])
}

/**
 * Whether a due date offers "The price changed…": it was paid with another amount than it expects, the commitment has
 * another amount by now, or the person changed this date's amount and may want the earlier one back.
 */
export function offersPriceChange(i: MonthItem): boolean {
  const p = i.payment
  if (p.status === 'cancelled') return false
  if (i.commitment_amount || i.amount_change) return true
  return p.evidence_count > 0 && (p.status === 'partially_paid' || overriddenShort(i) || !isZeroAmount(p.overpaid_amount.amount) || !isZeroAmount(p.shortfall_amount.amount))
}

type Show = (t: ToastInput) => void

const CHANGED = 'It changed since, so this Undo did not finish. Check the due dates before you change anything.'

/** Runs an Undo: a version that moved on under it is refused with words, and the lists are read again however it ends. */
function undoing(reload: () => unknown, run: () => Promise<void>) {
  return async () => {
    try {
      await run()
    } catch (e) {
      if (isVersionConflict(e)) throw new UndoRefused(CHANGED)
      throw e
    } finally {
      await reload()
    }
  }
}

/** The Undo of "Only this date": restores what the date expected. A second try finds it restored. */
export function dateUndo(id: string, before: Money, after: Money, reload: () => unknown, show: Show) {
  return undoing(reload, async () => {
    const now = await getDueDate(id)
    if (now.amount.amount === before.amount) show({ title: 'Nothing left to undo', description: 'The date expects the earlier amount again.' })
    else if (now.amount.amount !== after.amount) throw new UndoRefused(CHANGED)
    else await restoreExpectedAmount(id, now.version)
  })
}

export interface Following {
  commitmentId: string
  /** The commitment's amount before and after. */
  was: Money
  now: Money
  /** Every date named, with what it expected before. */
  dates: { id: string; before: Money }[]
  effectiveFrom?: string
}

/**
 * The Undo of "This date and the following ones": the commitment takes its earlier amount again, then each named date
 * that still differs from what it expected. It reads before every step, so a second try finishes what the first left.
 */
export function followingUndo(f: Following, reload: () => unknown) {
  return undoing(reload, async () => {
    if (f.was.amount !== f.now.amount) {
      const c = await getCommitment(f.commitmentId)
      if (c.amount.amount === f.now.amount) await patchCommitment(c.id, c.version, { amount: f.was, ...(f.effectiveFrom ? { effective_from: f.effectiveFrom } : {}) })
      else if (c.amount.amount !== f.was.amount) throw new UndoRefused(CHANGED)
    }
    for (const d of f.dates) {
      if (d.before.amount === f.now.amount) continue
      const now = await getDueDate(d.id)
      if (now.amount.amount === d.before.amount || now.cancelled_at) continue
      if (now.amount_change && now.amount_change.previous_amount.amount === d.before.amount) await restoreExpectedAmount(d.id, now.version)
      else await setExpectedAmount(d.id, now.version, d.before)
    }
  })
}

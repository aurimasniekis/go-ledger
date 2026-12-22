import { useState } from 'react'
import { ApiError } from '@/lib/api'
import { isVersionConflict } from '@/lib/optimistic-save'
import { takeOver, type Change, type FormMembers } from '@/lib/sheet-form'
import { describeSchedule, toValues, type FormValues } from './form-model'
import { kindLabel, type Commitment, type Schedule } from './types'

// A commitment changed elsewhere while the person was editing it or about to act on it (ADR-0109's rule, see takeOver).
// What the server takes as one value is one value here too: the amount with its currency, the schedule, the grace.

/** An amount with its currency. The tolerance comes along only when it was typed in a currency that is no longer the commitment's. */
interface Money {
  amount: string
  currency: string
  tolerance?: string
}
type Schedules = Pick<FormValues, 'frequency' | 'interval' | 'day' | 'month'>
type Grace = Pick<FormValues, 'leewayKind' | 'leewayDays' | 'leewayUntil' | 'conditions' | 'consequences' | 'source'>

export interface Draft {
  name: string
  kind: string
  priority: string
  money: Money
  tolerance: string
  schedule: Schedules
  startDate: string
  endDate: string
  notes: string
  grace: Grace
  effectiveFrom: string
}

export function toDraft(v: FormValues): Draft {
  return {
    name: v.name,
    kind: v.kind,
    priority: v.priority,
    money: { amount: v.amount, currency: v.currency },
    tolerance: v.tolerance,
    schedule: { frequency: v.frequency, interval: v.interval, day: v.day, month: v.month },
    startDate: v.startDate,
    endDate: v.endDate,
    notes: v.notes,
    grace: { leewayKind: v.leewayKind, leewayDays: v.leewayDays, leewayUntil: v.leewayUntil, conditions: v.conditions, consequences: v.consequences, source: v.source },
    effectiveFrom: v.effectiveFrom,
  }
}

/** The form fields a member of the draft stands for. */
export function fieldsOf<K extends keyof Draft>(k: K, value: Draft[K]): Partial<FormValues> {
  if (k === 'money' || k === 'schedule' || k === 'grace') return { ...(value as Money | Schedules | Grace) } as Partial<FormValues>
  return { [k]: value } as Partial<FormValues>
}

const fromDraft = (d: Draft): FormValues => Object.assign({}, ...(Object.keys(d) as (keyof Draft)[]).map((k) => fieldsOf(k, d[k]))) as FormValues

const trimmed = (a: string, b: string) => a.trim() === b.trim()
const sameMoney = (a: Money, b: Money) => trimmed(a.amount, b.amount) && trimmed(a.currency, b.currency) && (a.tolerance === undefined || b.tolerance === undefined || trimmed(a.tolerance, b.tolerance))
const sameSchedule = (a: Schedules, b: Schedules) => a.frequency === b.frequency && trimmed(a.day, b.day) && (a.frequency === 'monthly' ? trimmed(a.interval, b.interval) : a.month === b.month)
const sameGrace = (a: Grace, b: Grace) =>
  a.leewayKind === b.leewayKind &&
  (a.leewayKind === '' ||
    (trimmed(a.conditions, b.conditions) && trimmed(a.consequences, b.consequences) && trimmed(a.source, b.source) &&
      (a.leewayKind !== 'period' || trimmed(a.leewayDays, b.leewayDays)) && (a.leewayKind !== 'deadline' || trimmed(a.leewayUntil, b.leewayUntil))))

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const showSchedule = (s: Schedules) =>
  describeSchedule({ version: 1, frequency: s.frequency, interval: Number(s.interval), day: Number(s.day), month: Number(s.month) } as Schedule)
const showGrace = (g: Grace) => {
  if (g.leewayKind === '') return 'nothing recorded'
  const what = g.leewayKind === 'period' ? g.leewayDays + ' days' : g.leewayKind === 'deadline' ? 'until ' + g.leewayUntil : g.leewayKind === 'none' ? 'no grace' : 'not known'
  return [what, g.conditions && 'conditions: ' + g.conditions, g.consequences && 'consequences: ' + g.consequences, g.source && 'source: ' + g.source].filter(Boolean).join('; ')
}

export const MEMBERS: FormMembers<Commitment, Draft> = {
  name: { label: 'Name' },
  kind: { label: 'Kind', show: kindLabel },
  priority: { label: 'Priority', show: (p) => (p ? capital(p) : 'not prioritised') },
  money: { label: 'Amount', same: sameMoney, show: (m) => m.amount + ' ' + m.currency + (m.tolerance ? ', match tolerance ' + m.tolerance + ' ' + m.currency : '') },
  tolerance: { label: 'Match tolerance' },
  schedule: { label: 'Schedule', same: sameSchedule, show: showSchedule },
  startDate: { label: 'Start date' },
  endDate: { label: 'End date' },
  notes: { label: 'Notes' },
  grace: { label: 'Grace', same: sameGrace, show: showGrace },
  effectiveFrom: { label: 'Apply changed terms from' },
}

/** Whether two values of a member mean the same. */
export const same = <K extends keyof Draft>(k: K, a: Draft[K], b: Draft[K]) => {
  const eq = MEMBERS[k].same as ((x: Draft[K], y: Draft[K]) => boolean) | undefined
  return eq ? eq(a, b) : trimmed(a as string, b as string)
}

/** The person's edits, made on `was`, carried over to `now`, and what changed between the two. */
export function carryOver(was: Commitment, now: Commitment, edits: Partial<Draft>) {
  const [a, b] = [toDraft(toValues(was)), toDraft(toValues(now))]
  const next = takeOver<Commitment, Draft>(a, b, edits, MEMBERS, () => false)
  // A tolerance is in the commitment's currency. One typed in another currency is never kept as a number alone: it goes
  // with the amount it was typed beside, for the person to take back whole.
  const typed = edits.tolerance
  const mine = edits.money ?? a.money
  if (typed?.trim() && !trimmed(typed, a.tolerance) && !trimmed(mine.currency, (next.edits.money ?? b.money).currency)) {
    delete next.edits.tolerance
    const value: Money = { ...mine, tolerance: typed }
    const entry: Change<Draft> = {
      member: 'money',
      text: next.changes.find((c) => c.member === 'money')?.text ?? 'Its currency is not the one your match tolerance was typed in.',
      mine: { value, text: MEMBERS.money.show!(value) },
    }
    next.changes = [...next.changes.filter((c) => c.member !== 'money' && c.member !== 'tolerance'), entry]
  }
  // What differs from `now`: the fields that still hold something of the person's.
  const theirs = fromDraft(b)
  const values: Partial<FormValues> = Object.fromEntries(Object.entries(fromDraft({ ...b, ...next.edits })).filter(([k, v]) => v !== theirs[k as keyof FormValues]))
  return { values, edits: next.edits, changes: next.changes }
}

/** A refusal that the latest commitment has not been looked at for yet, and whether `latest` is new enough to do that. */
export function loadedFor(refusal: ApiError, held: Commitment, latest: Commitment): boolean {
  const wanted = refusal.reconciliation?.current_version
  return latest.version > held.version && !(typeof wanted === 'number' && latest.version < wanted)
}

/**
 * An action (End, Undo, Delete) on the version the person was looking at. After the server refuses it for a newer one, the
 * latest is taken over once and listed; `mine` is what the action would write, and `taken` what is left of it.
 */
export function useHeldCommitment(start: Commitment, latest: Commitment, mine: Partial<Draft>, taken?: (kept: Partial<Draft>, was: Commitment) => void) {
  const [held, setHeld] = useState(start)
  const [changes, setChanges] = useState<Change<Draft>[]>([])
  const [refusal, setRefusal] = useState<ApiError>()
  if (refusal && loadedFor(refusal, held, latest)) {
    const next = carryOver(held, latest, mine)
    setHeld(latest)
    setChanges(next.changes)
    setRefusal(undefined)
    taken?.(next.edits, held)
  }
  return {
    held,
    changes,
    /** True for a version conflict, which this takes care of. */
    refused: (e: unknown) => {
      if (!isVersionConflict(e)) return false
      setRefusal(e)
      return true
    },
    /** Said under the refused action until the latest version is here, and after. */
    waiting: refusal !== undefined,
  }
}

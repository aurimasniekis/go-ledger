import { useState } from 'react'
import { ApiError } from '@/lib/api'
import { isVersionConflict } from '@/lib/optimistic-save'
import { sameDecimal } from '@/lib/same-value'
import { takeOver, type Change, type FormMembers } from '@/lib/sheet-form'
import { describeSchedule, toValues, type FormValues } from './form-model'
import { kindLabel, type Commitment, type Schedule } from './types'

// A commitment changed elsewhere while the person was editing it or about to act on it (ADR-0109's rule, see takeOver).
// What the server takes as one value is one value here too: the amount with its currency, the schedule, the grace.

/**
 * An amount with its currency. The match tolerance is in that currency too: as soon as two of the sides differ in currency
 * it travels inside this value (empty for none), so choosing a side never leaves its number under the other currency.
 */
interface Money {
  amount: string
  currency: string
  tolerance?: string
}

/** A value of the person's beside the form, with the amount, currency and tolerance they had when it was set aside. */
interface Had {
  value: Draft[keyof Draft]
  text: string
  had?: Money
  /** A match tolerance the person typed that waits with this value, in the currency of `had`. */
  typed?: string
}
const hadOf = (c: Change<Draft>) => (c.mine as Had).had!
export const isMoney = (k: keyof Draft) => k === 'money' || k === 'tolerance'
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

/** A tolerance carried inside the money wins over the separate member. */
export const fromDraft = (d: Draft): FormValues =>
  Object.assign({}, ...(Object.keys(d) as (keyof Draft)[]).map((k) => fieldsOf(k, d[k])), d.money.tolerance === undefined ? {} : { tolerance: d.money.tolerance }) as FormValues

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
  money: { label: 'Amount', same: sameMoney, show: (m) => m.amount + ' ' + m.currency + (m.tolerance === undefined ? '' : m.tolerance.trim() ? ', match tolerance ' + m.tolerance + ' ' + m.currency : ', no match tolerance') },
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

/**
 * What an edit sends of a form made on `on`: the members that differ, from it or from one of `lefts`, what each save
 * without an answer would have left.
 */
export function sentOf(on: Commitment, v: FormValues, lefts: Draft[] = []): Partial<Draft> {
  const [was, now] = [toDraft(toValues(on)), toDraft(v)]
  // The tolerance is in the commitment's currency, so it goes along when that changes.
  const sent = (k: keyof Draft) => [was, ...lefts].some((l) => !same(k, l[k], now[k])) || (k === 'tolerance' && !trimmed(was.money.currency, now.money.currency))
  return Object.fromEntries((Object.keys(now) as (keyof Draft)[]).filter(sent).map((k) => [k, now[k]]))
}

/** Whether a loaded commitment holds all that an edit sent, amounts by value. The date the terms apply from is not part of a commitment. */
export function holdsEdit(sent: Partial<Draft>, now: Commitment): boolean {
  const d = toDraft(toValues(now))
  return (Object.keys(sent) as (keyof Draft)[]).every((k) => {
    if (k === 'effectiveFrom') return true
    if (k === 'tolerance') return sameDecimal(sent.tolerance!, d.tolerance)
    if (k === 'money') return sameDecimal(sent.money!.amount, d.money.amount) && trimmed(sent.money!.currency, d.money.currency)
    return same(k, sent[k]!, d[k])
  })
}

/** The match tolerance of the person's that waits beside the form in `currency`, if there is one. */
function typedWaiting(before: Change<Draft>[], currency: string): string | undefined {
  const of = (c: Change<Draft> | undefined, t: (c: Change<Draft>) => string | undefined) => (c && trimmed(hadOf(c).currency, currency) ? t(c) : undefined)
  const waits = (k: keyof Draft) => before.find((c) => c.member === k && c.mine)
  return of(waits('tolerance'), (c) => c.mine!.value as string) ?? of(waits('money'), (c) => (c.mine as Had).typed)
}

/** What waits beside the form, with a waiting amount or tolerance made into one value with its currency. */
function together(before: Change<Draft>[], show: (m: Money) => string, now: Money): Change<Draft>[] {
  const money = before.find((c) => c.member === 'money' && c.mine)
  const tolerance = before.find((c) => c.member === 'tolerance' && c.mine)
  if (!money && !tolerance) return before
  const value: Money = money
    ? { ...(money.mine!.value as Money), tolerance: (money.mine!.value as Money).tolerance ?? (tolerance?.mine!.value as string | undefined) ?? hadOf(money).tolerance }
    : { ...hadOf(tolerance!), tolerance: tolerance!.mine!.value as string }
  const typed = typedWaiting(before, value.currency)
  const mine: Had = { value, text: show(value), had: value, typed }
  // A tolerance's own line would read as the amount under "Amount", so the whole value is said instead.
  return [...before.filter((c) => !isMoney(c.member)), { member: 'money', text: money ? money.text : 'Now ' + show(now) + '.', mine }]
}

/**
 * The changes after the person gave up their value of `k` for the newer one, which the form holds (`on`). A waiting amount
 * or tolerance remembers the other as it was beside it, so there the given-up one is replaced by the newer one too.
 */
export function givenUp(changes: Change<Draft>[], k: keyof Draft, on: FormValues): Change<Draft>[] {
  return changes.map((c) => {
    if (c.member === k) return { member: c.member, text: c.text }
    if (!c.mine || !isMoney(k) || !isMoney(c.member)) return c
    const mine = c.mine as Had
    const left: Had =
      k === 'money' ? { ...mine, had: { ...mine.had!, amount: on.amount } } : { ...mine, had: { ...mine.had!, tolerance: on.tolerance }, typed: undefined }
    return { ...c, mine: left }
  })
}

/**
 * The person's edits, made on `was`, carried over to `now`, and what changed between the two. `before` is what an earlier
 * conflict still lists. `stored` is what an earlier save of the person's stored (ADR-0116, point 8): the edits start from
 * it, so it is not listed, and only what was typed since is still an edit.
 */
export function carryOver(was: Commitment, now: Commitment, typedOn: Partial<Draft>, before: Change<Draft>[] = [], stored: Partial<Draft> = {}) {
  const b = toDraft(toValues(now))
  const a = { ...toDraft(toValues(was)) }
  const edits = { ...typedOn }
  const take = <K extends keyof Draft>(k: K) => {
    a[k] = b[k]
    if (edits[k] !== undefined && same(k, edits[k] as Draft[K], stored[k] as Draft[K])) edits[k] = b[k]
  }
  ;(Object.keys(stored) as (keyof Draft)[]).forEach(take)
  const offered = before.filter((c) => isMoney(c.member) && c.mine)
  const m = edits.money ?? a.money
  const inCurrency = (x: Money) => trimmed(m.currency, x.currency)
  // The tolerance the person typed or took back; otherwise they have none of their own. One in the field beside another
  // currency than the commitment's is theirs even as the same number: the form empties a tolerance from another currency.
  const typed =
    edits.tolerance !== undefined &&
    (!trimmed(edits.tolerance, a.tolerance) || (!inCurrency(a.money) && edits.tolerance.trim() !== ''))
      ? edits.tolerance
      : undefined
  // Without one of their own they had the one of the commitment in their currency, and none in a currency nobody set one for.
  const own: Money = { amount: m.amount, currency: m.currency, tolerance: typed ?? (inCurrency(a.money) ? a.tolerance : inCurrency(b.money) ? b.tolerance : '') }
  const one =
    new Set([a.money, b.money, m, ...offered.map(hadOf)].map((x) => x.currency.trim())).size > 1 ||
    offered.some((c) => c.member === 'money' && (c.mine!.value as Money).tolerance !== undefined)

  let [from, to, mine, waiting] = [a, b, edits, before]
  let members: typeof MEMBERS
  if (one) {
    const whole = (d: Draft): Draft => ({ ...d, money: { ...d.money, tolerance: d.tolerance }, tolerance: '' })
    // With no tolerance anywhere there is none to speak of.
    const any = [a.tolerance, b.tolerance, own.tolerance, ...offered.map((c) => hadOf(c).tolerance)].some((t) => t?.trim())
    const show = (x: Money) => MEMBERS.money.show!(any ? x : { amount: x.amount, currency: x.currency })
    members = { ...MEMBERS, money: { ...MEMBERS.money, show } }
    ;[from, to, waiting] = [whole(a), whole(b), together(before, show, whole(b).money)]
    mine = { ...edits }
    delete mine.tolerance
    if (edits.money || typed !== undefined) mine.money = own
  } else {
    const currency = b.money.currency
    members = { ...MEMBERS, tolerance: { ...MEMBERS.tolerance, show: (v) => (v.trim() ? v.trim() + ' ' + currency : 'none') } }
  }
  const next = takeOver<Commitment, Draft>(from, to, mine, members, () => false, waiting)
  // A tolerance of the person's that already waits stays with a newer amount of theirs: they have not given it up. An
  // empty field beside another currency than the commitment's is not a newer one: the form empties it there.
  const kept = typed === undefined || (!typed.trim() && !inCurrency(a.money)) ? typedWaiting(before, m.currency) : undefined
  for (const c of next.changes) {
    // One without `had` is new from this conflict.
    if (!c.mine || !isMoney(c.member) || (c.mine as Had).had) continue
    const had: Had = c.mine as Had
    had.had = one ? (had.value as Money) : own
    if (c.member !== 'money') continue
    had.typed = kept ?? typed
    if (one && kept !== undefined) {
      const value: Money = { ...own, tolerance: kept }
      c.mine = { value, text: members.money.show!(value), had: value, typed: kept } as Had
    }
  }
  // What differs from `now`: the fields that still hold something of the person's.
  const theirs = fromDraft(to)
  const values: Partial<FormValues> = Object.fromEntries(Object.entries(fromDraft({ ...to, ...next.edits })).filter(([k, v]) => v !== theirs[k as keyof FormValues]))
  return { values, edits: next.edits, changes: next.changes }
}

/** Whether the form holds the person's value of a change. */
export function holds(c: Change<Draft>, form: Draft): boolean {
  if (!c.mine) return false
  if (c.member === 'money' && (c.mine.value as Money).tolerance !== undefined) return same('money', { ...form.money, tolerance: form.tolerance }, c.mine.value as Money)
  return same(c.member, form[c.member], c.mine.value) && (!isMoney(c.member) || trimmed(form.money.currency, hadOf(c).currency))
}

/**
 * The fields to set when the person picks a side of a change. A side in another currency than the form's brings its amount,
 * currency and tolerance together.
 */
export function chosen(c: Change<Draft>, mine: boolean, on: FormValues, form: Draft): Partial<FormValues> {
  const server = toDraft(on)
  if (isMoney(c.member)) {
    const side: Money = mine ? hadOf(c) : { ...server.money, tolerance: server.tolerance }
    const whole = c.member === 'money' && (c.mine!.value as Money).tolerance !== undefined
    if (whole || !trimmed(side.currency, form.money.currency)) return { ...side }
  }
  return fieldsOf(c.member, mine ? c.mine!.value : server[c.member])
}

/** A refusal that the latest commitment has not been looked at for yet, and whether `latest` is new enough to do that. */
export function loadedFor(refusal: ApiError, held: Commitment, latest: Commitment): boolean {
  const wanted = refusal.reconciliation?.current_version
  return latest.version > held.version && !(typeof wanted === 'number' && latest.version < wanted)
}

/**
 * An action (End, Undo, Delete) on the version the person was looking at. After the server refuses it for a newer one, the
 * latest is taken over once and listed; `mine` is what the action would write, and `taken` what is left of it. A value
 * that still waits from an earlier refusal stays listed.
 */
export function useHeldCommitment(
  start: Commitment,
  latest: Commitment,
  mine: Partial<Draft> | ((listed: Change<Draft>[]) => Partial<Draft>),
  taken?: (kept: Partial<Draft>, was: Commitment, now: Commitment, own?: Partial<Draft>) => void,
  /** What an earlier write whose answer was lost turns out to have stored. */
  ownOf?: (was: Commitment, now: Commitment) => Partial<Draft> | undefined,
) {
  const [held, setHeld] = useState(start)
  const [changes, setChanges] = useState<Change<Draft>[]>([])
  const [refusal, setRefusal] = useState<ApiError>()
  const [takenOver, setTakenOver] = useState(false)
  if (refusal && loadedFor(refusal, held, latest)) {
    const own = ownOf?.(held, latest)
    const next = carryOver(held, latest, typeof mine === 'function' ? mine(changes) : mine, changes, own)
    setHeld(latest)
    setChanges(next.changes)
    setRefusal(undefined)
    setTakenOver(true)
    taken?.(next.edits, held, latest, own)
  }
  return {
    held,
    changes,
    /** A refusal has been looked at, whether or not anything listed differs. */
    takenOver,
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

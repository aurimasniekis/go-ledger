import { MONTH_NAMES, isIsoDate } from '@/lib/format'
import { dateOfDay, dayNumber, monthEnd } from '@/features/estimate/model'
import type { ExpectedIncome, IncomeDay, IncomeDraft, IncomeEntry, IncomeSchedule, IncomeSplit, Money, Share, ShareInput, SplitDraft, SplitPart, SplitPartInput, Weekend } from './types'

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const
/** 1970-01-01 was a Thursday. */
const weekday = (iso: string) => (((dayNumber(iso) + 4) % 7) + 7) % 7
export const weekdayName = (iso: string) => WEEKDAYS[weekday(iso)]!
export const ordinal = (n: number) => n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th')

const WEEKEND: Record<Weekend, string> = { same: '', before: ', or the Friday before', after: ', or the Monday after' }
export const WEEKEND_CHOICES: Record<Weekend, string> = { before: 'The last working day before', after: 'The Monday after', same: 'The day itself' }

/** When an income comes, in words that start a sentence: "Monthly on the 15th, or the Friday before". */
export function comes(s: IncomeSchedule, start: string): string {
  if (s.kind === 'every_weeks') {
    const day = weekday(start)
    const on = isIsoDate(start) ? ', on ' + WEEKDAYS[day] : ''
    return (s.every === 1 ? 'Every week' : 'Every ' + s.every + ' weeks') + on + (day === 0 || day === 6 ? WEEKEND[s.weekend] : '')
  }
  const often = s.every === 1 ? 'Monthly' : s.every === 12 ? 'Once a year' : 'Every ' + s.every + ' months'
  if (s.kind === 'last_working_day') return s.every === 1 ? 'Last working day of the month' : often + ', on the last working day'
  return often + ' on the ' + (s.day === 31 ? 'last day' : ordinal(s.day ?? 1)) + WEEKEND[s.weekend]
}

/** The same after an amount: "on the 15th of each month". The weekend rule is left to the days it moves. */
export function comesOn(s: IncomeSchedule, start: string): string {
  const words = comes({ ...s, weekend: 'same' }, start)
  if (s.kind === 'every_weeks' || s.every !== 1) return words.charAt(0).toLowerCase() + words.slice(1)
  return s.kind === 'last_working_day' ? 'on the last working day of each month' : 'on the ' + (s.day === 31 ? 'last day' : ordinal(s.day ?? 1)) + ' of each month'
}

export const isSplit = (i: IncomeEntry): i is IncomeSplit => 'parts' in i
/** The expected incomes behind a line of the list: a salary has one for each part, and for the parts it had. */
export const incomeIds = (i: IncomeEntry) => (isSplit(i) ? [...i.parts.map((p) => p.income_id), ...i.former_income_ids] : [i.id])

const andList = (words: string[]) => (words.length < 2 ? words.join('') : words.slice(0, -1).join(', ') + ' and ' + words.at(-1))
/** The day of a part, in a sentence: "the 15th", "the last working day". */
export const partDay = (s: IncomeSchedule) => (s.kind === 'last_working_day' ? 'the last working day' : 'the ' + (s.day === 31 ? 'last day' : ordinal(s.day ?? 1)))
/** When any income of the list comes. */
export const entryComes = (i: IncomeEntry) => (isSplit(i) ? 'Monthly, in ' + i.parts.length + ' parts: ' + andList(i.parts.map((p) => partDay(p.schedule))) : comes(i.schedule, i.start_date))

/** A day of the schedule and the day after the weekend rule, for the form's "Next times". The server makes the real ones. */
export interface Time {
  scheduled: string
  expected: string
}

function shifted(iso: string, w: Weekend): string {
  const day = weekday(iso)
  if (w === 'same' || (day !== 0 && day !== 6)) return iso
  const move = w === 'before' ? (day === 6 ? -1 : -2) : day === 6 ? 2 : 1
  return dateOfDay(dayNumber(iso) + move)
}

/** The next `count` times of a schedule from `from` on, by the rules of ADR-0126. */
export function nextTimes(s: IncomeSchedule, start: string, end: string | null | undefined, from: string, count = 3): Time[] {
  if (!isIsoDate(start) || s.every < 1) return []
  const out: Time[] = []
  for (let i = 0; i < 1200 && out.length < count; i++) {
    let scheduled: string
    let expected: string
    if (s.kind === 'every_weeks') {
      scheduled = dateOfDay(dayNumber(start) + i * 7 * s.every)
      expected = shifted(scheduled, s.weekend)
    } else {
      const m = Number(start.slice(0, 4)) * 12 + Number(start.slice(5, 7)) - 1 + i * s.every
      const month = String(Math.floor(m / 12)).padStart(4, '0') + '-' + String((m % 12) + 1).padStart(2, '0')
      const last = monthEnd(month)
      if (s.kind === 'last_working_day') scheduled = expected = shifted(last, 'before')
      else {
        scheduled = month + '-' + String(Math.min(s.day ?? 1, Number(last.slice(8)))).padStart(2, '0')
        expected = shifted(scheduled, s.weekend)
      }
    }
    if (end && scheduled > end) break
    if (scheduled >= start && expected >= from) out.push({ scheduled, expected })
  }
  return out
}

/** Why a day is not the one the schedule names: "the 15th is a Saturday". */
export function movedBecause(s: IncomeSchedule, t: Time): string {
  const named = s.kind === 'last_working_day' ? monthEnd(t.expected.slice(0, 7)) : t.scheduled
  return named === t.expected ? '' : 'the ' + ordinal(Number(named.slice(8))) + ' is a ' + weekdayName(named)
}

// ---------- the form ----------
export interface PartValues {
  /** Tells the rows of the form apart; it is not a value of the salary. */
  key: string
  income_id: string | null
  kind: 'day_of_month' | 'last_working_day'
  day: string
  weekend: Weekend
  share: Share
  /** The amount or the percentage as typed; empty for the rest. */
  figure: string
}

export interface IncomeValues {
  name: string
  amount: string
  currency: string
  amount_kind: 'exact' | 'about'
  account_id: string
  kind: IncomeSchedule['kind']
  day: string
  every: string
  weekend: Weekend
  start_date: string
  end_date: string
  /** The date fields whose text is not a date yet. */
  unread: string
  starts_stretch: boolean
  notes: string
  /** Paid in parts within a month: then the parts say when it comes, and the amount is the whole. */
  split: boolean
  parts: PartValues[]
}

let made = 0
export const newPart = (over: Partial<PartValues> = {}): PartValues => ({ key: 'new-' + ++made, income_id: null, kind: 'day_of_month', day: '', weekend: 'before', share: 'percent', figure: '', ...over })
export const MOST_PARTS = 4

const partValues = (p: SplitPartInput | SplitPart): PartValues => ({
  key: p.income_id ?? 'new-' + ++made,
  income_id: p.income_id ?? null,
  kind: p.schedule.kind === 'last_working_day' ? 'last_working_day' : 'day_of_month',
  day: p.schedule.day ? String(p.schedule.day) : '',
  weekend: p.schedule.weekend,
  share: p.share,
  figure: p.share === 'amount' ? (p.amount?.amount ?? '') : p.share === 'percent' ? (p.percent ?? '') : '',
})

export function valuesOf(d?: IncomeDraft | SplitDraft | IncomeEntry, currency = ''): IncomeValues {
  const schedule = d && 'schedule' in d ? d.schedule : undefined
  const parts = d && 'parts' in d ? d.parts : undefined
  return {
    name: d?.name ?? '',
    amount: d?.amount.amount ?? '',
    currency: d?.amount.currency ?? currency,
    amount_kind: d?.amount_kind ?? 'exact',
    account_id: d?.account_id ?? '',
    kind: schedule?.kind ?? 'day_of_month',
    day: schedule?.day ? String(schedule.day) : schedule ? '1' : '',
    every: String(schedule?.every ?? 1),
    weekend: schedule?.weekend ?? 'before',
    start_date: d?.start_date ?? '',
    end_date: d?.end_date ?? '',
    unread: '',
    starts_stretch: d?.starts_stretch ?? true,
    notes: d?.notes ?? '',
    split: !!parts,
    parts: parts?.map(partValues) ?? [newPart(), newPart({ kind: 'last_working_day', share: 'rest' })],
  }
}

const partSchedule = (p: PartValues): IncomeSchedule => ({ kind: p.kind, every: 1, day: p.kind === 'day_of_month' ? Number(p.day) : null, weekend: p.kind === 'last_working_day' ? 'same' : p.weekend })
/** What a part is of the whole. A percentage and the rest go without an amount: the server works them out. */
const shareInput = (p: PartValues, currency: string): ShareInput => ({
  share: p.share,
  ...(p.share === 'amount' ? { amount: { amount: p.figure.trim(), currency } } : p.share === 'percent' ? { percent: p.figure.trim() } : {}),
})
export const partsOf = (v: Pick<IncomeValues, 'parts' | 'currency'>): SplitPartInput[] => v.parts.map((p) => ({ ...(p.income_id ? { income_id: p.income_id } : {}), ...shareInput(p, v.currency.trim()), schedule: partSchedule(p) }))
/** Two lists of parts that say the same, whatever rows they stand in. */
export const sameParts = (a: PartValues[], b: PartValues[]) => JSON.stringify(partsOf({ parts: a, currency: '' })) === JSON.stringify(partsOf({ parts: b, currency: '' }))

export const scheduleOf = (v: IncomeValues): IncomeSchedule => ({
  kind: v.kind,
  every: Number(v.every),
  day: v.kind === 'day_of_month' ? Number(v.day) : null,
  weekend: v.kind === 'last_working_day' ? 'same' : v.weekend,
})

export type PartField = `parts.${number}.${'day' | 'figure' | 'weekend'}`
export type Problems = Partial<Record<keyof IncomeValues | PartField, string>>
/** The problems that an edit has not dealt with. */
export const stillWrong = (p: Problems, edit: Partial<IncomeValues>): Problems => Object.fromEntries(Object.entries(p).filter(([k]) => !(k in edit) && !(k.startsWith('parts.') && 'parts' in edit)))
const whole = (s: string, max: number) => /^\d{1,2}$/.test(s.trim()) && Number(s) >= 1 && Number(s) <= max

const isAmount = (s: string) => /^\d+(\.\d+)?$/.test(s.trim()) && !/^0+(\.0+)?$/.test(s.trim())
const isPercent = (s: string) => /^(0|[1-9]\d?)(\.\d{1,2})?$/.test(s.trim()) && !/^0+(\.0+)?$/.test(s.trim())
const figureOk = (p: PartValues) => p.share === 'rest' || (p.share === 'percent' ? isPercent(p.figure) : isAmount(p.figure))

/** What the server needs to work the parts out, once every share is typed; undefined before that. */
export function amountsInput(v: IncomeValues): { amount: Money; parts: ShareInput[] } | undefined {
  const currency = v.currency.trim()
  if (!v.split || !isAmount(v.amount) || !/^[A-Z]{3}$/.test(currency) || !v.parts.every(figureOk)) return undefined
  return { amount: { amount: v.amount.trim(), currency }, parts: v.parts.map((p) => shareInput(p, currency)) }
}

function checkParts(v: IncomeValues): Problems {
  const p: Problems = {}
  const taken = new Set<number>()
  v.parts.forEach((x, i) => {
    if (!figureOk(x)) p[`parts.${i}.figure`] = x.share === 'percent' ? 'Enter a percentage above 0 and below 100, such as 40 or 33.33.' : 'Enter an amount above zero.'
    if (x.kind === 'day_of_month' && !whole(x.day, 31)) p[`parts.${i}.day`] = 'Enter a day from 1 to 31.'
    else {
      const day = x.kind === 'last_working_day' ? 31 : Number(x.day)
      if (taken.has(day)) p[`parts.${i}.day`] = 'Two parts cannot come on the same day.'
      taken.add(day)
    }
  })
  return p
}

export function check(v: IncomeValues): Problems {
  const p: Problems = {}
  if (!v.name.trim()) p.name = 'Enter a name.'
  if (!isAmount(v.amount)) p.amount = 'Enter an amount above zero, such as 1100.00.'
  if (!/^[A-Z]{3}$/.test(v.currency.trim())) p.currency = 'Use three capital letters.'
  if (v.split) Object.assign(p, checkParts(v))
  if (!v.split && v.kind === 'day_of_month' && !whole(v.day, 31)) p.day = 'Enter a day from 1 to 31.'
  if (!v.split && (v.kind === 'every_weeks' ? !whole(v.every, 52) : !whole(v.every, 12))) p.every = v.kind === 'every_weeks' ? 'Enter 1 to 52 weeks.' : 'Enter 1 to 12 months.'
  if (!isIsoDate(v.start_date) || v.unread.includes('start_date')) p.start_date = 'Enter the first day as YYYY-MM-DD.'
  if (v.unread.includes('end_date') || (v.end_date && !isIsoDate(v.end_date))) p.end_date = 'Enter the last day as YYYY-MM-DD, or leave it empty.'
  else if (v.end_date && v.end_date < v.start_date) p.end_date = 'The last time cannot be before the first.'
  return p
}

export const draftOf = (v: IncomeValues, payerKey: string | null): IncomeDraft => ({
  name: v.name.trim(),
  amount: { amount: v.amount.trim(), currency: v.currency.trim() },
  amount_kind: v.amount_kind,
  account_id: v.account_id || null,
  schedule: scheduleOf(v),
  start_date: v.start_date,
  end_date: v.end_date || null,
  payer_key: payerKey,
  starts_stretch: v.starts_stretch,
  notes: v.notes.trim() || null,
})

/** The terms a salary shares with a single income, and its parts instead of a schedule. */
export function splitDraftOf(v: IncomeValues, payerKey: string | null): SplitDraft {
  const { name, amount, amount_kind, account_id, start_date, end_date, payer_key, starts_stretch, notes } = draftOf(v, payerKey)
  return { name, amount, amount_kind, account_id, start_date, end_date, payer_key, starts_stretch, notes, parts: partsOf(v) }
}

/** The merge patch of what differs from the stored salary. The parts go as a whole list. */
export function splitPatchOf(i: IncomeSplit, v: IncomeValues): Partial<SplitDraft> {
  const next = splitDraftOf(v, i.payer_key)
  const p: Partial<SplitDraft> = {}
  for (const k of Object.keys(next) as (keyof SplitDraft)[]) {
    const same = k === 'parts' ? sameParts(v.parts, valuesOf(i).parts) && next.amount.currency === i.amount.currency : k === 'amount' ? compareAmounts(next.amount, i.amount) === 0 : next[k] === i[k]
    if (!same) Object.assign(p, { [k]: next[k] })
  }
  return p
}

/** The merge patch of what differs from the stored income. */
export function patchOf(i: ExpectedIncome, v: IncomeValues): Partial<IncomeDraft> {
  const next = draftOf(v, i.payer_key)
  const p: Record<string, unknown> = {}
  for (const k of Object.keys(next) as (keyof IncomeDraft)[]) {
    const same = k === 'schedule' ? (['kind', 'every', 'day', 'weekend'] as const).every((m) => next.schedule[m] === i.schedule[m] || (m === 'weekend' && next.schedule.kind === 'last_working_day' && i.schedule.kind === 'last_working_day')) : k === 'amount' ? compareAmounts(next.amount, i.amount) === 0 : next[k] === i[k]
    if (!same) p[k] = next[k]
  }
  return p as Partial<IncomeDraft>
}

/** The server's field names as the form's. */
export function fieldOf(field: string): keyof Problems | undefined {
  // A part is named by its place: parts.0.percent, or parts[0].percent.
  const part = /^parts[.[](\d+)\]?\.(\w+)/.exec(field)
  if (part) return `parts.${Number(part[1])}.${part[2] === 'schedule' ? (field.endsWith('.weekend') ? 'weekend' : 'day') : 'figure'}`
  const map: Record<string, keyof IncomeValues> = { 'amount.amount': 'amount', 'amount.currency': 'currency', schedule: 'kind', 'schedule.kind': 'kind', 'schedule.day': 'day', 'schedule.every': 'every', 'schedule.weekend': 'weekend' }
  return map[field] ?? (field in valuesOf() ? (field as keyof IncomeValues) : undefined)
}

// ---------- days ----------
/** Which of two amounts is larger, exactly and in whole digits: -1, 0 or 1; undefined for two currencies. Nothing calculated here is shown. */
export function compareAmounts(a: Money, b: Money): -1 | 0 | 1 | undefined {
  if (a.currency !== b.currency) return undefined
  const [x, y] = scaled(a.amount, b.amount)
  return x === y ? 0 : x < y ? -1 : 1
}
function scaled(a: string, b: string): [bigint, bigint] {
  const places = Math.max(...[a, b].map((s) => (s.split('.')[1] ?? '').length))
  const digits = (s: string) => BigInt(s.split('.')[0] + (s.split('.')[1] ?? '').padEnd(places, '0'))
  return [digits(a), digits(b)]
}

/** Whether an arrived day is further from what was expected than the person wants to pass over: 10 % for "about", any difference for "exact". */
export function differs(d: IncomeDay): 'less' | 'more' | null {
  if (d.state !== 'arrived') return null
  const side = compareAmounts(d.arrived, d.amount)
  if (!side) return null
  const [got, usual] = scaled(d.arrived.amount, d.amount.amount)
  const off = got < usual ? usual - got : got - usual
  if (d.amount_kind === 'about' && off * 10n <= usual) return null
  return side < 0 ? 'less' : 'more'
}

export const isPartial = (d: IncomeDay) => d.state !== 'arrived' && d.state !== 'skipped' && d.arrivals.some((a) => a.counts)

const RANK = (d: IncomeDay) => (d.questions.length > 0 ? 0 : d.state === 'late' ? 1 : d.state === 'not_checked' ? 2 : d.state === 'expected' ? 3 : d.state === 'arrived' ? 4 : 5)
/** The day of a month that says most about it: a question or a late one before one that went well. */
export const dayOfMonth = (days: IncomeDay[], ids: string[], month: string) => days.filter((d) => ids.includes(d.income_id) && d.expected_date.startsWith(month)).sort((a, b) => RANK(a) - RANK(b))[0]

export const monthName = (iso: string) => MONTH_NAMES[Number(iso.slice(5, 7)) - 1]!

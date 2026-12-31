import { formatCount, MONTH_NAMES } from '@/lib/format'
import { isZeroAmount } from '@/features/month/month'
import type { BalanceSnapshot } from '@/features/bank-data/types'
import type { IncomeDay } from '@/features/income/types'
import type { EstimateCurrency, EstimateIncome, EstimatePayment, Money, NotCounted, Stretch, StretchIncome } from './types'

const DAY = 86_400_000
/** Days since 1970 of a calendar date, for distances on the chart and between dates. */
export const dayNumber = (iso: string) => Math.round(Date.parse(iso + 'T00:00:00Z') / DAY)
export const dateOfDay = (n: number) => new Date(n * DAY).toISOString().slice(0, 10)
export const daysBetween = (a: string, b: string) => dayNumber(b) - dayNumber(a)

/** "15 Jan", and "15 Jan 2028" where the day is far enough from `from` that the month alone could be last year's or the next. */
export function shortDay(iso: string, from?: string): string {
  const text = Number(iso.slice(8)) + ' ' + MONTH_NAMES[Number(iso.slice(5, 7)) - 1]!.slice(0, 3)
  return from && Math.abs(daysBetween(from, iso)) > 330 ? text + ' ' + iso.slice(0, 4) : text
}

/** The first day of a range: "1" in "1 to 14 Jan", "29 Dec" in "29 Dec to 14 Jan". */
export const rangeStart = (from: string, to: string, asOf?: string) => (from.slice(0, 7) === to.slice(0, 7) && from !== to ? String(Number(from.slice(8))) : shortDay(from, asOf))

/** The last day of a month (YYYY-MM). */
export const monthEnd = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10)

/**
 * The month Home's estimate runs to the end of: this one, and in its last week the next, or there would be nothing left
 * to look ahead to.
 */
export const estimateMonth = (today: string) => dateOfDay(dayNumber(today) + 7).slice(0, 7)

/** An amount that goes out, with its sign. Text only: nothing is calculated. */
export const outgoing = (figure: string) => (isZeroAmount(figure) ? figure : figure.startsWith('-') ? figure.slice(1) : '-' + figure)

/** "Salary A", with its day when the payer has more than one in the window. */
export const salaryName = (s: Pick<StretchIncome, 'name' | 'name_with_date' | 'date'>, asOf: string) => (s.name_with_date ? s.name + ', ' + shortDay(s.date, asOf) : s.name)

const joined = (names: string[]) => names.join(', ').replace(/, ([^,]*)$/, ' and $1')

/** What a stretch is called: "From Salary A", or "Until Salary A" for the days before the first one. */
export function stretchName(starts: StretchIncome[], next: StretchIncome[] | undefined, to: string, asOf: string): string {
  if (starts.length > 0) return 'From ' + list(starts, asOf)
  return 'Until ' + (next && next.length > 0 ? list(next, asOf) : shortDay(to, asOf))
}
const list = (s: StretchIncome[], asOf: string) => (s.length === 1 ? salaryName(s[0]!, asOf) : joined(s.map((x) => salaryName({ ...x, name_with_date: false }, asOf))) + (s.some((x) => x.name_with_date) ? ', ' + shortDay(s[0]!.date, asOf) : ''))

/** The day the money of an income came: its first payment that counts. */
export const cameOn = (d: IncomeDay) => d.arrivals.find((a) => a.counts)?.date ?? d.expected_date

/** How far back a salary that came still names the days after it, as far as the server lists one that did not come. */
const NAMES_FOR = 62

/**
 * The salary that came last, up to a day: the one the days after it are paid from. Two that came on one day name them
 * together. It is named by the day it was expected on, as the payments that are paid from it are.
 */
export function lastArrived(days: IncomeDay[], starting: Set<string>, currency: string, upTo: string): StretchIncome[] {
  const came = days.filter((d) => d.state === 'arrived' && starting.has(d.income_id) && d.amount.currency === currency && cameOn(d) <= upTo && daysBetween(cameOn(d), upTo) <= NAMES_FOR)
  const last = came.map(cameOn).sort().at(-1)
  return came.filter((d) => cameOn(d) === last).map((d) => ({ income_id: d.income_id, name: d.name, scheduled_date: d.scheduled_date, date: d.expected_date, name_with_date: true }))
}

/**
 * What the days before the next salary are called. Once a salary has come they are its days: "From Salary A, 28 Dec",
 * with "until Salary B, 8 Jan" under it in place of the dates. Before that they are "Until Salary B".
 */
export function groupName(s: Pick<Stretch, 'starts_with' | 'to'>, next: StretchIncome[] | undefined, asOf: string, arrived: StretchIncome[] = []): { title: string; until: string | null } {
  if (arrived.length === 0) return { title: stretchName(s.starts_with, next, s.to, asOf), until: null }
  const one = arrived.every((a) => a.date === arrived[0]!.date)
  return {
    title: 'From ' + (one ? list(arrived, asOf) : arrived.map((a) => salaryName(a, asOf)).join(' and ')),
    until: 'until ' + (next?.length ? list(next.map((n) => ({ ...n, name_with_date: true })), asOf) : shortDay(s.to, asOf)),
  }
}

/** Whether an income that comes in these days has no exact amount. */
export const aboutIn = (c: EstimateCurrency, s: Pick<Stretch, 'from' | 'to'>) => c.incomes.some((i) => i.amount_kind === 'about' && i.counts_on !== null && i.counts_on >= s.from && i.counts_on <= s.to)

/** Why an income is not in the estimate, in words. */
export function notCountedText(i: Pick<EstimateIncome, 'not_counted' | 'checked_at'>): string {
  const since = i.checked_at?.slice(0, 10)
  const words: Record<NotCounted, string> = {
    late: 'Late, not counted',
    not_checked: since ? 'Not checked since ' + since : 'Not checked yet: the bank was never read',
    in_question: 'Not counted while a payment waits for your answer',
    no_account: 'Not counted: it names no account',
    account_not_counted: 'Not counted: its account is not in the balance',
    disconnected: 'Not counted: the bank is disconnected',
    no_balance: 'Not counted: its account has no balance',
  }
  return i.not_counted ? words[i.not_counted] : ''
}

/** An amount to show, or undefined for none, for zero and where the balance may not be seen. */
export const shown = (m: Money | null | undefined): Money | undefined => (m && !isZeroAmount(m.amount) ? m : undefined)

export const paymentsOf = (c: EstimateCurrency): EstimatePayment[] => c.stretches.flatMap((s) => s.items)
export const countedIncomes = (c: EstimateCurrency) => c.incomes.filter((i) => i.counts_on !== null)
export const leftOutIncomes = (c: EstimateCurrency) => c.incomes.filter((i) => i.not_counted !== null)
/** Whether a deferral or a fee of the window is in the figures. */
export const hasFee = (p: EstimatePayment) => !isZeroAmount(p.planned_fees.amount)

export const plural = (n: number, one: string, many = one + 's') => formatCount(n) + ' ' + (n === 1 ? one : many)

/** A day of the estimate in words: "today", or "13 Jan". */
export const dayOrToday = (iso: string, asOf: string) => (iso === asOf ? 'today' : shortDay(iso, asOf))

/** When today is lowest as it starts, before the income counted today: "before Salary A comes". Empty otherwise. */
export function lowestNow(c: EstimateCurrency, asOf: string): string {
  const s = c.standing
  // The end of today can be the lowest too. Only the start stands before today's income.
  if (!s || s.lowest.date !== asOf || s.lowest.amount.amount !== s.start.amount) return ''
  const names = [...new Set(countedIncomes(c).filter((i) => i.counts_on === asOf).map((i) => i.name))]
  return names.length === 0 ? '' : names.length === 1 ? 'before ' + names[0] + ' comes' : 'before what comes today'
}

/** How the lowest day stands to the money that comes next: "2 days before Salary A", or that it is below zero. */
export function lowestWords(c: EstimateCurrency, asOf: string): string {
  const low = c.standing?.lowest
  if (!low) return ''
  const now = lowestNow(c, asOf)
  if (low.amount.amount.startsWith('-') && !isZeroAmount(low.amount.amount)) return 'below zero ' + (now || (low.date === asOf ? 'today' : 'on ' + shortDay(low.date, asOf)))
  if (now) return now
  const next = countedIncomes(c)
    .filter((i) => i.counts_on! > low.date)
    .sort((a, b) => (a.counts_on! < b.counts_on! ? -1 : 1))[0]
  if (!next) return 'at the end of the day'
  const n = daysBetween(low.date, next.counts_on!)
  return (n === 1 ? 'the day' : plural(n, 'day')) + ' before ' + next.name
}

// ---------- geometry of the chart: numbers for drawing, never shown ----------
export type ChartPoint = [day: string, value: number]

/**
 * The balances the banks reported, one figure a day for the counted accounts together, from the first day each of them
 * has one. For drawing only: the figures beside the chart are the server's.
 */
export function historyPoints(series: BalanceSnapshot[][], currency: string, from: string, to: string): ChartPoint[] {
  const perAccount = series.map((s) => {
    const byDay = new Map<string, number>()
    for (const b of s) if (b.amount.currency === currency) byDay.set(b.reference_date ?? b.obtained_at.slice(0, 10), Number(b.amount.amount))
    return [...byDay].sort((a, b) => (a[0] < b[0] ? -1 : 1))
  })
  if (perAccount.length === 0 || perAccount.some((s) => s.length === 0)) return []
  const first = perAccount.map((s) => s[0]![0]).reduce((a, b) => (a > b ? a : b))
  const start = first > from ? first : from
  const days = [...new Set([start, ...perAccount.flatMap((s) => s.map(([d]) => d))])].filter((d) => d >= start && d <= to).sort()
  return days.map((d) => [d, perAccount.reduce((sum, s) => sum + s.filter(([x]) => x <= d).at(-1)![1], 0)])
}

export interface Scale {
  lo: number
  hi: number
  ticks: number[]
}
/** A scale with round steps that holds every value and zero. */
export function roundScale(values: number[]): Scale {
  const lo = Math.min(0, ...values)
  const hi = Math.max(0, ...values) * 1.06
  const raw = (hi - lo || 1) / 4
  const p = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw * 0.999)!
  const first = Math.floor(lo / step)
  const last = Math.max(first + 1, Math.ceil(hi / step - 1e-9))
  const ticks = Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step)
  return { lo: ticks[0]!, hi: ticks.at(-1)!, ticks }
}

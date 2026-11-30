// Pure helpers of the Home screen (spec v2 5): which figure comes from which server field, what the attention strip
// says, and the calendar text. Money is never parsed or combined here; counts and calendar dates are.
import type { FetchState } from '@/lib/freshness'
import { formatAmount } from '@/lib/format'
import type { MonthItem, MonthTotals, Money } from '@/features/month/types'
import type { FreshnessState, Outlook, OutlookCurrency } from '@/features/outlook/types'
import type { Attention } from '@/lib/attention'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const DAY = 86_400_000

const utc = (iso: string) => Date.parse(iso + 'T00:00:00Z')

/** "Wednesday 18 November 2026" from an ISO date (calendar text, no locale or zone involved). */
export function longDate(iso: string): string {
  const d = new Date(utc(iso))
  if (Number.isNaN(d.getTime())) return iso
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`
}

/** "22 Nov" from an ISO date. */
export function shortDay(iso: string): string {
  const d = new Date(utc(iso))
  if (Number.isNaN(d.getTime())) return iso
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]!.slice(0, 3)}`
}

/** "November" from YYYY-MM or YYYY-MM-DD. */
export function monthName(m: string): string {
  return MONTHS[Number(m.slice(5, 7)) - 1] ?? m
}

/** The last day of the month after the one `iso` falls in: the end of the "Next due" range. */
export function endOfNextMonth(iso: string): string {
  const y = Number(iso.slice(0, 4))
  const m = Number(iso.slice(5, 7)) // 1-12; Date.UTC(y, m + 1, 0) is the last day of month m + 1
  return new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10)
}

/** Whole calendar days from `from` to `to` (both ISO dates); undefined when either is missing or malformed. */
export function daysBetween(from: string | null | undefined, to: string | null | undefined): number | undefined {
  if (!from || !to) return undefined
  const a = utc(from)
  const b = utc(to)
  if (Number.isNaN(a) || Number.isNaN(b)) return undefined
  return Math.round((b - a) / DAY)
}

export const plural = (n: number, one: string, many = one + 's') => `${formatAmount(String(n))} ${n === 1 ? one : many}`

const money = (m: Money) => `${formatAmount(m.amount)} ${m.currency}`

// ---- bank data: the outlook's freshness states as the fetch clock of the primitives ----

const FETCH: Record<FreshnessState, FetchState> = {
  fresh: 'fresh',
  stale: 'stale',
  failed: 'failed',
  reconnect_required: 'reconnect',
  disconnected: 'disconnected',
  never_refreshed: 'never',
}
// Worst first: one account in a bad state makes the whole line say so.
const SEVERITY: FetchState[] = ['disconnected', 'reconnect', 'failed', 'stale', 'never', 'fresh']

export function worstFetch(states: FreshnessState[]): FetchState {
  const mapped = states.map((s) => FETCH[s])
  return SEVERITY.find((s) => mapped.includes(s)) ?? 'never'
}

/** One currency of the Balance tile: the outlook's own figure and the two clocks behind it. */
export interface BalanceLine {
  currency: string
  balance: Money
  accountCount: number
  fetch: FetchState
  /** The oldest counted balance's fetch instant (our clock). */
  fetchedAt?: string
  /** The oldest counted balance's bank date (the bank's clock). */
  bankDate?: string
  /** More than one account, and their bank dates differ: the date shown is the oldest of them. */
  oldest: boolean
}

/**
 * The balances Home shows, one per currency, each exactly the outlook's `currencies[].balance` (never a client sum).
 * The reporting currency comes first when it has a balance, then the server's order.
 */
export function balanceLines(o: Outlook, reporting: string | null | undefined): BalanceLine[] {
  const lines = o.currencies
    .filter((c): c is OutlookCurrency & { balance: Money } => c.balance !== null)
    .map((c) => {
      const accounts = o.accounts.filter((a) => a.counted && a.currency === c.currency)
      const dates = accounts
        .map((a) => a.balances.map((b) => b.reference_date).filter((d): d is string => !!d).sort()[0])
        .filter((d): d is string => !!d)
      return {
        currency: c.currency,
        balance: c.balance,
        accountCount: c.account_count,
        fetch: accounts.length ? worstFetch(accounts.map((a) => a.freshness.state)) : 'never',
        fetchedAt: c.oldest_balance_obtained_at ?? undefined,
        bankDate: c.balance_as_of ?? undefined,
        oldest: c.account_count > 1 && new Set(dates).size > 1,
      } satisfies BalanceLine
    })
  const i = reporting ? lines.findIndex((l) => l.currency === reporting) : -1
  return i > 0 ? [lines[i]!, ...lines.slice(0, i), ...lines.slice(i + 1)] : lines
}

/** The converted reference line (F10): only with more than one balance currency and a converted balance from the server. */
export function convertedNote(o: Outlook, lines: BalanceLine[]): { amount: Money; text: string } | null {
  const c = o.converted
  if (!c || !c.balance || lines.length < 2) return null
  const dates = c.included.map((i) => i.rate?.date).filter((d): d is string => !!d).sort()
  const parts = [
    `${lines.length === 2 ? 'both currencies' : `all ${lines.length} currencies`}, converted for reference at ${dates[0] ? dates[0] + ' rates' : 'the cached rates'}`,
  ]
  if (!c.complete && c.excluded.length) parts.push(`leaves out ${c.excluded.map((e) => e.currency).join(', ')} (no usable rate)`)
  const stale = lines.filter((l) => l.fetch !== 'fresh' && c.included.some((i) => i.currency === l.currency)).map((l) => l.currency)
  if (stale.length) parts.push(`includes the stale ${stale.join(' and ')} balance`)
  return { amount: c.balance, text: parts.join(' · ') }
}

// ---- the month's commitments (W5) ----

/**
 * The three figures at the head of "<Month> commitments" (F3). They come from three non-overlapping server fields:
 * Paid is the month summary's `totals.paid`, Upcoming the outlook's `upcoming` (not yet due) and Overdue the outlook's
 * `overdue` (every month). None of them is the summary's `outstanding` or the outlook's `still_due`, which overlap.
 */
export function commitmentFigures(totals: MonthTotals | undefined, cur: OutlookCurrency | undefined): { paid?: Money; upcoming?: Money; overdue?: Money } {
  return { paid: totals?.paid, upcoming: cur?.upcoming, overdue: cur?.overdue }
}

/** The currency the month card leads with: the reporting currency when it has commitments, otherwise the first the server lists. */
export function leadCurrency(reporting: string | null | undefined, outlook: Outlook | undefined, totals: MonthTotals[] | undefined): string | undefined {
  const have = [...(outlook?.currencies.map((c) => c.currency) ?? []), ...(totals?.map((t) => t.currency) ?? [])]
  if (reporting && have.includes(reporting)) return reporting
  return have[0]
}

const NOT_YET_DUE = new Set(['upcoming', 'due', 'partially_paid'])
export const isNotYetDue = (i: MonthItem) => NOT_YET_DUE.has(i.payment.status)

/** "Next due": the first three not-yet-due occurrences of the range, by due date. */
export function nextDue(range: MonthItem[] | undefined, n = 3): MonthItem[] {
  return (range ?? []).filter(isNotYetDue).sort((a, b) => a.due_date.localeCompare(b.due_date) || a.commitment_name.localeCompare(b.commitment_name)).slice(0, n)
}

/** The overdue rows Home can show: this month's overdue occurrences, then those carried in from earlier months. */
export function overdueRows(items: MonthItem[] | undefined, carried: MonthItem[] | undefined): MonthItem[] {
  const own = (items ?? []).filter((i) => i.payment.status === 'overdue')
  const earlier = (carried ?? []).filter((i) => i.payment.status === 'overdue')
  return [...earlier, ...own].sort((a, b) => a.due_date.localeCompare(b.due_date))
}

/**
 * Earlier months with overdue occurrences that have no row on Home (F1): "2 overdue from 2026-10". The counts are the
 * outlook's overdue_months, added across currencies (counts, never amounts).
 */
export function earlierOverdue(o: Outlook | undefined, month: string, shown: MonthItem[]): { month: string; count: number }[] {
  const byMonth = new Map<string, number>()
  for (const c of o?.currencies ?? []) {
    for (const m of c.overdue_months) {
      if (m.month >= month || m.count === 0 || shown.some((r) => r.month === m.month)) continue
      byMonth.set(m.month, (byMonth.get(m.month) ?? 0) + m.count)
    }
  }
  return [...byMonth].sort(([a], [b]) => a.localeCompare(b)).map(([m, count]) => ({ month: m, count }))
}

// ---- the attention strip (W0) ----

export type AttentionTone = 'error' | 'overdue' | 'upcoming' | 'stale' | 'neutral'
export type AttentionKind = 'needs-review' | 'overdue' | 'suggested' | 'reconnect' | 'stale-bank' | 'consent' | 'unmatched' | 'suggestions' | 'alert'
export interface AttentionChip {
  key: string
  kind: AttentionKind
  tone: AttentionTone
  text: string
  to: '/matches' | '/month' | '/connections' | '/transactions' | '/suggestions'
  search?: Record<string, string>
  /** An instant shown after the text as relative time ("North Bank: fetched 3 days ago"). */
  since?: string
}

/** A bank whose fetch is stale, from the outlook's accounts (one chip per bank). */
export interface StaleBank {
  name: string
  fetchedAt?: string
}

export function staleBanks(o: Outlook | undefined): StaleBank[] {
  const byConnection = new Map<string, StaleBank>()
  for (const a of o?.accounts ?? []) {
    if (a.freshness.state !== 'stale' || byConnection.has(a.connection_id)) continue
    byConnection.set(a.connection_id, { name: a.institution || 'A bank', fetchedAt: a.freshness.last_success_at ?? undefined })
  }
  return [...byConnection.values()]
}

const humanKind = (k: string) => k.replace(/[_-]+/g, ' ')

/**
 * The chips of the attention strip, most urgent first (spec v2 5.3 W0). A chip appears only when its member is not
 * null (the grant is held) and its count is above zero. needs_review (a confirmed match lost its bank transaction) comes
 * before suggested matches and is an error (F2); overdue is the outlook's figure per currency (F1).
 */
export function attentionChips(a: Attention | undefined, stale: StaleBank[] = []): AttentionChip[] {
  if (!a) return []
  const out: AttentionChip[] = []
  if (a.matches && a.matches.needs_review > 0) {
    const n = a.matches.needs_review
    out.push({ key: 'needs-review', kind: 'needs-review', tone: 'error', to: '/matches', text: `${plural(n, 'confirmed match', 'confirmed matches')} lost ${n === 1 ? 'its' : 'their'} bank transaction` })
  }
  for (const o of a.overdue ?? []) {
    if (o.count > 0) out.push({ key: 'overdue-' + o.currency, kind: 'overdue', tone: 'overdue', to: '/month', text: `${formatAmount(String(o.count))} overdue · ${money(o.amount)}` })
  }
  if (a.matches && a.matches.suggested > 0) {
    out.push({ key: 'suggested', kind: 'suggested', tone: 'upcoming', to: '/matches', text: `${plural(a.matches.suggested, 'payment match', 'payment matches')} to review` })
  }
  if (a.connections && a.connections.needs_action > 0) {
    const n = a.connections.needs_action
    out.push({ key: 'reconnect', kind: 'reconnect', tone: 'error', to: '/connections', text: `${plural(n, 'bank connection')} ${n === 1 ? 'needs' : 'need'} reconnecting` })
  }
  if (a.connections) {
    for (const b of stale) {
      out.push({ key: 'stale-' + b.name, kind: 'stale-bank', tone: 'stale', to: '/connections', text: b.fetchedAt ? `${b.name}: fetched` : `${b.name}: data is stale`, since: b.fetchedAt })
    }
  }
  if (a.connections && a.connections.consent_expiring > 0) {
    const n = a.connections.consent_expiring
    out.push({ key: 'consent', kind: 'consent', tone: 'stale', to: '/connections', text: `${plural(n, 'bank consent')} ${n === 1 ? 'ends' : 'end'} soon` })
  }
  if (a.unmatched_outgoing && a.unmatched_outgoing.count > 0) {
    const u = a.unmatched_outgoing
    out.push({
      key: 'unmatched', kind: 'unmatched', tone: 'neutral', to: '/transactions', search: { match: 'unmatched', from: u.since },
      text: `${plural(u.count, 'outgoing payment')} not matched, 30 days`,
    })
  }
  if (a.suggestions_pending !== null && a.suggestions_pending > 0) {
    out.push({ key: 'suggestions', kind: 'suggestions', tone: 'neutral', to: '/suggestions', text: `${plural(a.suggestions_pending, 'suggestion')} to review` })
  }
  for (const al of a.alerts_open ?? []) {
    if (al.count > 0) out.push({ key: 'alert-' + al.kind, kind: 'alert', tone: 'neutral', to: '/suggestions', text: `${plural(al.count, humanKind(al.kind) + ' alert')}` })
  }
  return out
}

// Pure helpers of the Home screen (spec v2 5): which figure comes from which server field, what the attention strip
// says, and the calendar text. Money is never parsed or combined here; counts and calendar dates are.
import type { FetchState } from '@/lib/freshness'
import { OFF_FETCH, type BankOff } from '@/features/banking/application-off'
import { diagnose, lastRefreshedAt, refreshRunning, shownFreshness } from '@/features/banking/diagnosis'
import type { BankConnection } from '@/features/banking/types'
import { formatAmount, formatCount } from '@/lib/format'
import type { MonthItem, MonthTotals, Money } from '@/features/month/types'
import type { AccountPurpose, FreshnessState, Outlook, OutlookCurrency } from '@/features/outlook/types'
import type { Attention } from '@/lib/attention'
import type { CashFlow, CashFlowCurrency, CashFlowFlow, CashFlowWeek, DateSpan } from '@/features/cash-flow/types'
import { isZeroAmount } from '@/features/month/month'
import { groupOf } from '@/features/month/month-model'
import { KIND } from '@/features/decisions/alert-card'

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

export const plural = (n: number, one: string, many = one + 's') => `${formatCount(n)} ${n === 1 ? one : many}`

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
export const SEVERITY: FetchState[] = ['disconnected', 'reconnect', 'failed', 'application_off', 'stale', 'never', 'bank_loading', 'bank_unreadable', 'fresh']

const worstOf = (states: FetchState[]): FetchState => SEVERITY.find((s) => states.includes(s)) ?? 'never'

export const fetchOf = (state: FreshnessState): FetchState => FETCH[state]

export function worstFetch(states: FreshnessState[]): FetchState {
  return worstOf(states.map((s) => FETCH[s]))
}

const NONE: BankOff = { behind: new Set() }

/**
 * The fetch clock of several of the outlook's accounts. The outlook reads the stored facts, so an account behind a
 * switched-off application (`bank.behind`, by connection) still looks fresh or stale there; it reads as application off.
 * While the connections are not known (`bank.unknown`), no account reads as fresh.
 */
export function accountsFetch(accounts: Outlook['accounts'], bank: BankOff = NONE): FetchState {
  return worstOf(
    accounts.map((a) => {
      if (bank.behind.has(a.connection_id)) return 'application_off'
      const state = FETCH[shownFreshness(a.freshness, a.freshness.last_error_kind, bank.of?.(a.connection_id))]
      return state === 'fresh' && bank.unknown ? OFF_FETCH[bank.unknown] : state
    }),
  )
}

/** One currency of the Balance tile: the outlook's own figure and the two clocks behind it. */
export interface BalanceLine {
  currency: string
  balance: Money
  accountCount: number
  fetch: FetchState
  /** The fetched data itself is not fresh, whatever `fetch` names. */
  behindData: boolean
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
export function balanceLines(o: Outlook, reporting: string | null | undefined, bank: BankOff = NONE): BalanceLine[] {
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
        fetch: accountsFetch(accounts, bank),
        behindData: accountsFetch(accounts) !== 'fresh',
        fetchedAt: c.oldest_balance_obtained_at ?? undefined,
        bankDate: c.balance_as_of ?? undefined,
        oldest: c.account_count > 1 && new Set(dates).size > 1,
      } satisfies BalanceLine
    })
  const i = reporting ? lines.findIndex((l) => l.currency === reporting) : -1
  return i > 0 ? [lines[i]!, ...lines.slice(0, i), ...lines.slice(i + 1)] : lines
}

/**
 * The converted reference line (F10): only with more than one balance currency and a reporting currency. What the figure
 * holds and leaves out is the server's `included` and `excluded`, of the currencies with a balance; a line that holds
 * only some of them names them. When none of those was converted with a rate there is no figure: it would only repeat the
 * reporting currency's own balance, so the line says what is missing (C-UI-CONV-1).
 */
export function convertedNote(o: Outlook, lines: BalanceLine[]): { amount: Money | null; text: string } | null {
  const c = o.converted
  if (!c || lines.length < 2) return null
  const inLines = (currency: string) => lines.some((l) => l.currency === currency)
  const held = c.included.filter((i) => inLines(i.currency))
  const left = c.excluded.filter((e) => inLines(e.currency))
  // Only a failed conversion may have had a rate to use, so it does not read as a missing one.
  const reasons = [
    ['no usable rate', left.filter((e) => e.reason !== 'conversion_failed')],
    ['could not be converted', left.filter((e) => e.reason === 'conversion_failed')],
  ] as const
  const missed = reasons.filter(([, es]) => es.length).map(([why, es]) => ({ why, names: joinNames(es.map((e) => e.currency)) }))
  if (!c.balance || !held.some((i) => i.rate)) {
    if (!missed.length) return null
    const why = missed.map((m) => (m.why === 'no usable rate' ? `${m.why} for ${m.names}` : `${m.names} ${m.why}`))
    return { amount: null, text: `No converted total in ${c.currency}: ${why.join('; ')}` }
  }
  const holds =
    held.length === lines.length
      ? lines.length === 2 ? 'both currencies' : `all ${lines.length} currencies`
      : `from ${joinNames(held.map((i) => i.currency))}${held.length === 1 ? ' only' : ''}`
  const dates = held.map((i) => i.rate?.date).filter((d): d is string => !!d).sort()
  const first = dates[0]!
  const last = dates[dates.length - 1]!
  const parts = [`${holds}, converted for reference at ${first === last ? `${first} rates` : `rates from ${first} to ${last}`}`]
  if (missed.length) parts.push(`leaves out ${joinNames(missed.map((m) => `${m.names} (${m.why})`))}`)
  const stale = lines.filter((l) => l.behindData && held.some((i) => i.currency === l.currency)).map((l) => l.currency)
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

/**
 * An occurrence the server counts as overdue (overdue_count): status overdue, or partly paid whose remainder is overdue
 * (its pill says Partly paid, overdue). The same rule as the Monthly view's Overdue group.
 */
export const isOverdueRow = (i: MonthItem) => groupOf(i) === 'overdue'

const NOT_YET_DUE = new Set(['upcoming', 'due', 'partially_paid'])
/**
 * Not yet due, by the Monthly view's rule (groupOf), so the same figure the server counts as upcoming_count: a partly paid
 * occurrence whose remainder is overdue is overdue, not upcoming, whatever its status says.
 */
export const isNotYetDue = (i: MonthItem) => NOT_YET_DUE.has(i.payment.status) && !isOverdueRow(i)

/** "Next due": the first three not-yet-due occurrences of the range, by due date. */
export function nextDue(range: MonthItem[] | undefined, n = 3): MonthItem[] {
  return (range ?? []).filter(isNotYetDue).sort((a, b) => a.due_date.localeCompare(b.due_date) || a.commitment_name.localeCompare(b.commitment_name)).slice(0, n)
}

/** The overdue rows Home can show: this month's overdue occurrences, then those carried in from earlier months. */
export function overdueRows(items: MonthItem[] | undefined, carried: MonthItem[] | undefined): MonthItem[] {
  const own = (items ?? []).filter(isOverdueRow)
  const earlier = (carried ?? []).filter(isOverdueRow)
  return [...earlier, ...own].sort((a, b) => a.due_date.localeCompare(b.due_date))
}

/**
 * The "since" of the Overdue figure. It names the day the oldest overdue occurrence fell due only when every overdue
 * occurrence of that month has a row on Home (then the earliest of those rows is that day). A month with a remainder
 * line has occurrences with no row, whose days Home does not show, so it names the month. `rows` and `remainders` are
 * the lead currency's and the month's remainder lines from earlierOverdue.
 */
export function overdueSince(month: string | undefined, rows: MonthItem[], remainders: OverdueRemainder[]): string | undefined {
  if (!month) return undefined
  if (remainders.some((r) => r.month === month)) return month
  return rows.filter((r) => r.month === month).map((r) => r.due_date).sort()[0] ?? month
}

/** "October 2026" from YYYY-MM or YYYY-MM-DD. */
export function monthYear(m: string): string {
  return `${monthName(m)} ${m.slice(0, 4)}`
}

/** One line per month for the overdue occurrences Home has no row for (F1). */
export interface OverdueRemainder {
  month: string
  /** Overdue occurrences of that month without a row on Home: the outlook's count minus the rows shown. */
  count: number
  /** Some of that month's overdue occurrences already have a row, so this is "N more". */
  more: boolean
  /**
   * The server's overdue amount per currency, only when it describes exactly these occurrences (no row of that month is
   * shown); otherwise empty, and the line shows the count and the link only (money is never subtracted on the client).
   */
  amounts: Money[]
}

/**
 * Overdue occurrences of this month and earlier ones that have no row on Home (F1). Per month and currency, the
 * outlook's overdue_months count minus the overdue rows shown for it, so no overdue occurrence ever vanishes from Home:
 * a month with three overdue and one row shown still gets "2 more overdue from October 2026". Counts are added across
 * currencies; amounts never are.
 */
export function earlierOverdue(o: Outlook | undefined, month: string, shown: MonthItem[]): OverdueRemainder[] {
  const byMonth = new Map<string, { count: number; more: boolean; amounts: Money[]; partial: boolean }>()
  for (const c of o?.currencies ?? []) {
    for (const m of c.overdue_months) {
      if (m.month > month || m.count <= 0) continue
      const rows = shown.filter((r) => r.month === m.month && r.amount.currency === c.currency && isOverdueRow(r)).length
      const left = m.count - rows
      const e = byMonth.get(m.month) ?? { count: 0, more: false, amounts: [], partial: false }
      e.more ||= rows > 0
      if (left > 0) {
        e.count += left
        if (rows === 0) e.amounts.push(m.amount)
        else e.partial = true
      }
      byMonth.set(m.month, e)
    }
  }
  return [...byMonth]
    .filter(([, e]) => e.count > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([m, e]) => ({ month: m, count: e.count, more: e.more, amounts: e.partial ? [] : e.amounts }))
}

// ---- the attention strip (W0) ----

export type AttentionTone = 'error' | 'overdue' | 'upcoming' | 'stale' | 'neutral'
export type AttentionKind = 'needs-review' | 'overdue' | 'suggested' | 'income' | 'reconnect' | 'stale-bank' | 'consent' | 'unmatched' | 'suggestions' | 'alert'
export interface AttentionChip {
  key: string
  kind: AttentionKind
  tone: AttentionTone
  text: string
  /** An amount shown after the text with the shared Money component ("4 overdue · 1 279.45 EUR"), grouped like every amount. */
  amount?: Money
  to: '/matches' | '/month' | '/connections' | '/transactions' | '/suggestions' | '/alerts' | '/commitments/income'
  search?: Record<string, string>
  /** An instant shown after the text as relative time ("North Bank: fetched 3 days ago"). */
  since?: string
}

/** A bank whose data is behind: stale, or renewed and not fetched since. */
export interface StaleBank {
  id: string
  name: string
  fetchedAt?: string
  /** Access was renewed and nothing was fetched since: figures from before the renewal, or none at all. */
  renewed?: 'not fetched since renewal' | 'not fetched yet'
}

/**
 * One chip per bank, read as every screen reads it: a renewed bank first (from its connection, so also one whose
 * accounts still carry the old failure), then a bank with a stale account in the outlook. A bank being refreshed (see
 * refreshRunning) has none. `connections` is undefined while they are not all known: then only the accounts' own facts speak.
 */
export function staleBanks(o: Outlook | undefined, connections?: BankConnection[]): StaleBank[] {
  const byConnection = new Map<string, StaleBank>()
  for (const c of connections ?? []) {
    if (c.status !== 'active' || refreshRunning(c) || diagnose(c).kind !== 'reconnected') continue
    byConnection.set(c.id, { id: c.id, name: c.institution.name || 'A bank', renewed: lastRefreshedAt(c) ? 'not fetched since renewal' : 'not fetched yet' })
  }
  for (const a of o?.accounts ?? []) {
    // An account the bank no longer reports is never fetched again: it says nothing about how current the bank is.
    if (a.not_counted_reason === 'no_longer_reported') continue
    const c = connections?.find((x) => x.id === a.connection_id)
    if ((c && refreshRunning(c)) || byConnection.has(a.connection_id)) continue
    // The connections have a newer fetch than the outlook on screen: its "stale" is out of date until it is read again.
    const newer = c?.accounts.find((x) => x.id === a.id)?.freshness.last_success_at
    if (newer && a.freshness.last_success_at && Date.parse(newer) > Date.parse(a.freshness.last_success_at)) continue
    if (shownFreshness(a.freshness, a.freshness.last_error_kind, c) !== 'stale') continue
    byConnection.set(a.connection_id, { id: a.connection_id, name: a.institution || 'A bank', fetchedAt: a.freshness.last_success_at ?? undefined })
  }
  return [...byConnection.values()]
}

const humanKind = (k: string) => k.replace(/[_-]+/g, ' ')

/**
 * The chips of the attention strip, most urgent first (spec v2 5.3 W0). A chip appears only when its member is not
 * null (the grant is held) and its count is above zero. needs_review (an open match, suggested or confirmed, whose bank transaction is gone) comes
 * before suggested matches and is an error (F2); overdue is the outlook's figure per currency (F1).
 */
export function attentionChips(a: Attention | undefined, stale: StaleBank[] = []): AttentionChip[] {
  if (!a) return []
  const out: AttentionChip[] = []
  if (a.matches && a.matches.needs_review > 0) {
    const n = a.matches.needs_review
    out.push({ key: 'needs-review', kind: 'needs-review', tone: 'error', to: '/matches', text: `${plural(n, 'payment match', 'payment matches')} lost ${n === 1 ? 'its' : 'their'} bank transaction` })
  }
  for (const o of a.overdue ?? []) {
    if (o.count > 0) out.push({ key: 'overdue-' + o.currency, kind: 'overdue', tone: 'overdue', to: '/month', text: `${formatCount(o.count)} overdue`, amount: o.amount })
  }
  if (a.matches && a.matches.suggested > 0) {
    out.push({ key: 'suggested', kind: 'suggested', tone: 'upcoming', to: '/matches', text: `${plural(a.matches.suggested, 'payment match', 'payment matches')} to review` })
  }
  if (a.income_questions) {
    out.push({ key: 'income', kind: 'income', tone: 'upcoming', to: '/commitments/income', text: `${plural(a.income_questions, 'expected income', 'expected incomes')} to match with a payment` })
  }
  if (a.connections && a.connections.needs_action > 0) {
    const n = a.connections.needs_action
    out.push({ key: 'reconnect', kind: 'reconnect', tone: 'error', to: '/connections', text: `${plural(n, 'bank connection')} ${n === 1 ? 'needs' : 'need'} reconnecting` })
  }
  if (a.connections) {
    for (const b of stale) {
      const text = b.renewed ? `${b.name}: ${b.renewed}` : b.fetchedAt ? `${b.name}: fetched` : `${b.name}: data is stale`
      out.push({ key: 'stale-' + b.id, kind: 'stale-bank', tone: 'stale', to: '/connections', text, since: b.fetchedAt })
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
    // The consent line above already says it: once on the page is enough.
    if (al.kind === 'consent_expiring' && out.some((c) => c.kind === 'consent')) continue
    if (al.count > 0) out.push({ key: 'alert-' + al.kind, kind: 'alert', tone: 'neutral', to: '/alerts', text: alertLine(al.kind, al.count) })
  }
  return out
}

/** "Budget nearly used: 2 alerts"; a kind this build has no title for keeps its words. */
const alertLine = (kind: string, count: number) => {
  const title = (KIND as Record<string, string>)[kind]
  return title ? `${title}: ${plural(count, 'alert')}` : plural(count, humanKind(kind) + ' alert')
}

const PURPOSE_LABEL: Record<AccountPurpose, string> = {
  day_to_day: 'Day to day', savings: 'Savings', emergency_fund: 'Emergency fund', credit_card: 'Credit card', loan: 'Loan', investment: 'Investment', other: 'Other',
}
const label = (p: AccountPurpose) => PURPOSE_LABEL[p] ?? p
const joinNames = (names: string[]) => (names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1])

/** The built-in purposes in display order (spec v2 4.1). */
export const PURPOSE_ORDER: AccountPurpose[] = ['day_to_day', 'savings', 'emergency_fund', 'credit_card', 'loan', 'investment', 'other']
const byOrder = (a: AccountPurpose, b: AccountPurpose) => PURPOSE_ORDER.indexOf(a) - PURPOSE_ORDER.indexOf(b)

/** The Balance foot from the server's counted purposes (ADR-0093): "Counts Day to day accounts". Null from a server that does not say. */
export function countedLine(o: Outlook): string | null {
  const p = o.balances.counted_purposes
  if (!p || p.length === 0) return null
  return `Counts ${joinNames(p.map(label))} accounts`
}

// The words for a purpose inside a sentence: "day-to-day accounts", "savings and emergency fund accounts", "cards".
const CAPTION_WORD: Record<AccountPurpose, string> = {
  day_to_day: 'day-to-day', savings: 'savings', emergency_fund: 'emergency fund', credit_card: 'card', loan: 'loan', investment: 'investment', other: 'other',
}
const PLAIN: Record<AccountPurpose, { text: string; plural: boolean }> = {
  day_to_day: { text: 'day-to-day accounts', plural: true },
  savings: { text: 'savings', plural: true },
  emergency_fund: { text: 'emergency fund', plural: false },
  credit_card: { text: 'cards', plural: true },
  loan: { text: 'loans', plural: true },
  investment: { text: 'investments', plural: true },
  other: { text: 'other accounts', plural: true },
}

/** The Balance tile's caption from the server's counted purposes: "day-to-day accounts". "counted accounts" from a server that does not say. */
export function balanceCaption(o: Outlook | undefined): string {
  const p = [...(o?.balances.counted_purposes ?? [])].sort(byOrder)
  if (p.length === 0) return 'counted accounts'
  return joinNames(p.map((x) => CAPTION_WORD[x] ?? x)) + ' accounts'
}

/**
 * The Outlook card's balance row from the same counted purposes (spec v2 5.3 W6): "Balance, day-to-day". The figure is
 * the counted balance, never the bank total, so the row never says "Bank balance".
 */
export function balanceRowLabel(o: Outlook | undefined): string {
  const p = [...(o?.balances.counted_purposes ?? [])].sort(byOrder)
  if (p.length === 0) return 'Balance, counted accounts'
  return 'Balance, ' + joinNames(p.map((x) => CAPTION_WORD[x] ?? x))
}

/** The purposes the outlook reports but does not count: accounts not counted for their purpose or as owed, and uncounted by_purpose groups. */
export function uncountedPurposes(o: Outlook): { purposes: AccountPurpose[]; any: boolean } {
  const found = new Set<AccountPurpose>()
  for (const a of o.accounts) if ((a.not_counted_reason === 'purpose_not_counted' || a.not_counted_reason === 'owed') && a.purpose) found.add(a.purpose)
  for (const c of o.currencies) for (const g of c.by_purpose ?? []) if (!g.counts_toward_balance) found.add(g.purpose)
  const any = found.size > 0 || o.accounts.some((a) => a.not_counted_reason === 'purpose_not_counted' || a.not_counted_reason === 'owed')
  return { purposes: [...found].sort(byOrder), any }
}

/**
 * The Balance foot (spec v2 5.3 W1): the purposes left out of it, by name, from the server's account purposes and
 * by_purpose groups ("Savings, emergency fund and cards are not counted."). Null when nothing is left out.
 */
export function uncountedLine(o: Outlook): string | null {
  const { purposes, any } = uncountedPurposes(o)
  if (!any) return null
  if (purposes.length === 0) return 'Some accounts are not counted.'
  const words = purposes.map((p) => PLAIN[p] ?? { text: p, plural: true })
  const text = joinNames(words.map((w) => w.text))
  const verb = words.length === 1 && !words[0]!.plural ? 'is' : 'are'
  return text.charAt(0).toUpperCase() + text.slice(1) + ` ${verb} not counted.`
}

// ---- disconnected banks (ADR-0112) ----

/**
 * The accounts the server left out of its totals because their bank is disconnected, of the purposes `of` accepts (all
 * without it). The server's reason decides, never the connection status: a bank whose application is switched off reads
 * as disconnected and still counts.
 */
export function disconnectedAccounts(o: Outlook | undefined, of?: (p: AccountPurpose) => boolean): Outlook['accounts'] {
  return (o?.accounts ?? []).filter((a) => a.not_counted_reason === 'disconnected' && (!of || of(a.purpose ?? 'day_to_day')))
}

export const isSavings = (p: AccountPurpose) => p === 'savings' || p === 'emergency_fund'
export const isOwedPurpose = (p: AccountPurpose) => p === 'credit_card' || p === 'loan'
/** The purposes that count in Balance, as the server says. */
export const countsInBalance = (o: Outlook | undefined) => (p: AccountPurpose) => !!o?.balances.counted_purposes?.includes(p)

/**
 * The accounts a total misses because their connected bank reported none of its accounts (C-UI-BANK-5): every account
 * of the connection is no longer reported, the bank is not disconnected, and the account has a balance that would have
 * counted. Only on the whole outlook: a slice may not hold all of a bank's accounts. A bank that still reports one
 * account is left alone, as a closed account looks the same.
 */
function noAccountsReported(o: Outlook | undefined, of?: (p: AccountPurpose) => boolean): Outlook['accounts'] {
  if (!o || o.slice) return []
  const others = new Set(o.accounts.filter((a) => a.not_counted_reason !== 'no_longer_reported' || a.freshness.state === 'disconnected').map((a) => a.connection_id))
  return o.accounts.filter((a) => !others.has(a.connection_id) && a.balances.length > 0 && (!of || of(a.purpose ?? 'day_to_day')))
}

/** "Main and Bills (North Bank)": each bank is named once, after its accounts. */
function namedByBank(accounts: Outlook['accounts']): string {
  const banks = new Map<string, string[]>()
  for (const a of accounts) banks.set(a.institution, [...(banks.get(a.institution) ?? []), a.name || 'Unnamed account'])
  const groups = [...banks].map(([bank, names]) => `${joinNames(names)} (${bank})`)
  // With several accounts at one bank the list inside a group has its own "and", so groups are then kept apart by ";".
  return [...banks.values()].some((names) => names.length > 1) ? groups.join('; ') : joinNames(groups)
}

/**
 * What a total leaves out, one sentence per reason: "Not in Balance, bank disconnected: Main and Bills (North Bank)."
 * then "…, bank reported no accounts: …". The warning about owed amounts is said once. Null when nothing is left out.
 */
export function leftOutNote(o: Outlook | undefined, lead: string, of?: (p: AccountPurpose) => boolean): string | null {
  const sentences = [
    { why: 'bank disconnected', accounts: disconnectedAccounts(o, of) },
    { why: 'bank reported no accounts', accounts: noAccountsReported(o, of) },
  ]
    .filter((s) => s.accounts.length > 0)
    .map((s, i) => `${i === 0 ? lead : lead.replace(`${MAY_OWE_MORE} `, '')}, ${s.why}: ${namedByBank(s.accounts)}.`)
  return sentences.join(' ') || null
}

/** For a card that already lists the accounts, each marked: how many of them its total leaves out. */
export function disconnectedCount(o: Outlook | undefined, of: (p: AccountPurpose) => boolean, owed: boolean): string | null {
  const n = disconnectedAccounts(o, of).length
  if (n === 0) return null
  return (owed ? `${MAY_OWE_MORE} ` : '') + `${n === 1 ? '1 account is' : `${n} accounts are`} not in this total: bank disconnected.`
}

/** What a total with nothing to show says while Ledger holds accounts for it. */
export interface EmptyTotal {
  title: 'No balance counted' | 'No usable balance yet'
  text: string
}

/**
 * The Balance tile's rule for every empty total: an account with a balance is one that does not count here, otherwise
 * Ledger has none it can use yet. The words claim nothing about what the bank reported: it may have reported a balance of
 * a type Ledger does not read and then stopped reporting the account. Null when no account of the purposes `of` accepts
 * exists (all without it): only then may a tile say "No account …". `kind` names them in the sentence and ends with a
 * space.
 */
export function emptyTotal(o: Outlook, of?: (p: AccountPurpose) => boolean, kind = ''): EmptyTotal | null {
  const mine = o.accounts.filter((a) => !of || of(a.purpose ?? 'day_to_day'))
  if (mine.length === 0) return null
  return mine.some((a) => a.balances.length > 0 || a.not_counted_reason === 'unsupported_balance_type')
    ? { title: 'No balance counted', text: `None of your ${kind}accounts with a balance counts here.` }
    : { title: 'No usable balance yet', text: `Ledger has no balance it can use for any ${kind}account yet.` }
}

export const NOT_IN_BALANCE = 'Not in Balance'
/** Said for owed amounts: leaving a debt out makes the picture look better than it is. */
const MAY_OWE_MORE = 'You may owe more than shown.'
export const NOT_IN_OWED = `${MAY_OWE_MORE} Not in the owed total`

// ---- account purposes (W2 Savings, W7 Accounts by purpose) ----

const ROW_LABEL: Record<AccountPurpose, string> = {
  day_to_day: 'Day-to-day', savings: 'Savings', emergency_fund: 'Emergency fund', credit_card: 'Owed on cards', loan: 'Owed on loans', investment: 'Investment', other: 'Other',
}

/** One purpose with balances, as the server grouped it (by_purpose): never a client sum. */
export interface PurposeRow {
  purpose: AccountPurpose
  /** "Owed on cards" for credit cards and "Owed on loans" for loans. */
  label: string
  counts: boolean
  owed: boolean
  /** The accounts of the purpose's groups, at most the distinct accounts with that purpose (multi-currency accounts). */
  accountCount: number
  /** One server total per currency, the reporting currency first. Owed totals keep the bank's sign. */
  totals: Money[]
  fetch: FetchState
  /** The oldest bank date and fetch instant among the purpose's groups. */
  bankDate?: string
  fetchedAt?: string
  /** Accounts of the purpose whose bank gave no type (counted as day-to-day, C-UI-B8B) or whose type is not read yet. */
  noType: number
  notRead: number
}

// The server's reasons that leave a balance in its by_purpose group: counted, or uncounted only for what it is.
const IN_A_GROUP: Outlook['accounts'][number]['not_counted_reason'][] = [null, 'purpose_not_counted', 'owed']

/** Whether a balance of this account is in a total: Balance, or its purpose's. */
export function inATotal(a: Outlook['accounts'][number] | undefined): boolean {
  return !!a && IN_A_GROUP.includes(a.not_counted_reason)
}

const oldestOf = (xs: (string | null | undefined)[]) => xs.filter((x): x is string => !!x).sort()[0]

/**
 * The purposes that have balances, in display order, from the outlook's `currencies[].by_purpose` (ADR-0093). The
 * totals are the server's own, per currency; purposes without a group (no account, or no usable balance) are left out.
 */
export function purposeRows(o: Outlook | undefined, reporting?: string | null, bank: BankOff = NONE): PurposeRow[] {
  if (!o) return []
  const currencies = [...o.currencies].sort((a, b) => (a.currency === reporting ? -1 : b.currency === reporting ? 1 : 0))
  const rows = new Map<AccountPurpose, PurposeRow & { dates: string[]; instants: string[] }>()
  for (const c of currencies) {
    for (const g of c.by_purpose ?? []) {
      const r = rows.get(g.purpose) ?? {
        purpose: g.purpose, label: ROW_LABEL[g.purpose] ?? g.purpose, counts: g.counts_toward_balance, owed: g.owed, accountCount: 0, totals: [], fetch: 'never' as FetchState,
        noType: 0, notRead: 0, dates: [], instants: [],
      }
      r.accountCount += g.account_count
      r.totals.push(g.total)
      r.dates.push(g.balance_as_of)
      r.instants.push(g.oldest_balance_obtained_at)
      rows.set(g.purpose, r)
    }
  }
  return [...rows.values()]
    .sort((a, b) => byOrder(a.purpose, b.purpose))
    .map(({ dates, instants, ...r }) => {
      // Only the accounts in the group: one left out of the totals (a disconnected bank, ADR-0112) neither marks nor
      // describes them.
      const grouped = o.accounts.filter((a) => a.purpose === r.purpose && IN_A_GROUP.includes(a.not_counted_reason))
      const accounts = grouped.filter((a) => a.balances.length > 0)
      return {
        ...r,
        // The groups' counts add up only while each account has one currency; an account reporting several is in several
        // groups, so never more than the distinct accounts of the purpose (when the outlook lists them).
        accountCount: accounts.length > 0 ? Math.min(r.accountCount, accounts.length) : r.accountCount,
        fetch: accountsFetch(accounts, bank),
        bankDate: oldestOf(dates),
        fetchedAt: oldestOf(instants),
        noType: grouped.filter((a) => a.purpose_source === 'provider' && a.provider_account_type === null).length,
        notRead: grouped.filter((a) => a.purpose_source === 'not_read').length,
      }
    })
}

/** The rows of the Savings tile (savings, then emergency fund) and its owed foot (cards, then loans). */
export function savingsParts(rows: PurposeRow[]): { saved: PurposeRow[]; owed: PurposeRow[] } {
  return { saved: rows.filter((r) => r.purpose === 'savings' || r.purpose === 'emergency_fund'), owed: rows.filter((r) => r.owed) }
}

/** The oldest dates and the worst fetch over several purpose rows, for one freshness line. */
export function rowsFreshness(rows: PurposeRow[]): { fetch: FetchState; bankDate?: string; fetchedAt?: string } {
  return {
    fetch: SEVERITY.find((s) => rows.some((r) => r.fetch === s)) ?? 'never',
    bankDate: oldestOf(rows.map((r) => r.bankDate)),
    fetchedAt: oldestOf(rows.map((r) => r.fetchedAt)),
  }
}

// ---- money in and money out (W3, W4) ----

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayOf = (iso: string) => Number(iso.slice(8, 10))
const shortMonth = (iso: string) => SHORT_MONTHS[Number(iso.slice(5, 7)) - 1] ?? iso.slice(0, 7)

/**
 * The server's comparison span as words (C-UI-PL Q3), with an en dash: "1–18 Oct" for a month so far, "1 Oct" for one
 * day, the month's name ("October") for a completed month.
 */
export function spanLabel(span: DateSpan, partial: boolean): string {
  if (!partial) return monthName(span.from)
  const from = dayOf(span.from)
  const to = dayOf(span.to)
  if (span.from.slice(0, 7) !== span.to.slice(0, 7)) return `${from} ${shortMonth(span.from)}–${to} ${shortMonth(span.to)}`
  return (from === to ? String(from) : `${from}–${to}`) + ' ' + shortMonth(span.from)
}

/**
 * What the comparison is against, in words (design review of S1b, item 4): "Same days last month (1–18 Oct)", "Same day
 * last month (1 Nov)", or "Previous month (September)" for a completed month.
 */
export function compareLabel(span: DateSpan, partial: boolean): string {
  const p = compareParts(span, partial)
  return `${p.words} (${p.span})`
}

/** compareLabel in its two parts, so a tile can keep the span on one line. */
export function compareParts(span: DateSpan, partial: boolean): { words: string; span: string } {
  const words = !partial ? 'Previous month' : span.from === span.to ? 'Same day last month' : 'Same days last month'
  return { words, span: spanLabel(span, partial) }
}

/** One week of a tile's bars: the server's week and its amount for this direction, as sent. */
export interface FlowWeek {
  from: string
  to: string
  /** "2–8 Nov", "1 Nov": the week's days as the server cut them. */
  label: string
  /** How many days the server's week covers (1 to 7): the first and last week of a span may be short. */
  days: number
  /** The days of its Monday-start week before its first day (0 Monday to 6 Sunday): where a short first week sits. */
  offset: number
  amount: Money
}

/** One currency of a Money in or Money out tile: both amounts exactly as the server sent them. */
export interface FlowLine {
  currency: string
  amount: Money
  previous: Money
  /** The period's weeks (`weekly`, ADR-0094) and compare_to's (`previous_weekly`), in date order, amounts as sent. */
  weeks: FlowWeek[]
  previousWeeks: FlowWeek[]
  /**
   * The currency's coverage.history_starts_after_compare_start: accounts with no transactions before the comparison
   * span starts, so the previous figure may be incomplete. Zero when the comparison is whole.
   */
  incomplete: number
}

export interface FlowNote {
  key: string
  text: string
  /** Links to the transactions a note is about (this direction's side of each possible own-transfer pair). */
  links?: { id: string; label: string }[]
  /** A link to the list of the payments the note is about. */
  see?: { label: string; search: { transfer: 'left_out' | 'possible'; from: string; to: string } }
}

/**
 * Everything a Money in or Money out tile shows, picked from `GET /cash-flow` fields and never computed: no sum,
 * difference or percentage of money. The comparison is the server's previous_* figure with the compare_to span
 * as its label. Counts of transactions and accounts are the only numbers worked out here.
 */
export interface FlowTileProps {
  kind: 'in' | 'out'
  /** "all accounts · Nov so far" for the current month, "all accounts · November" for a completed one. */
  caption: string
  /** "Same days last month (1–18 Oct)". */
  compareLabel: string
  /** compareLabel in two parts, so the span never breaks: "Same days last month" and "1–18 Oct". */
  compareWords: string
  compareSpan: string
  /** The comparison span's first day ("1 Oct"), for the incomplete-history caveat. */
  compareFrom: string
  /** The two rows of weekly bars' names: the period's month and the comparison's ("Nov", "Oct"). */
  barLabels: [string, string]
  /** The period in words for the weekly table ("Nov so far", "October"). */
  periodLabel: string
  /** The reporting currency (or the first the server lists); null when the server lists no currency. */
  lead: FlowLine | null
  others: FlowLine[]
  notes: FlowNote[]
}

const isoDayUtc = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)))

/** The calendar days of a week's dates, for the bar's width and place only: no amount is involved. */
export function weekDays(span: DateSpan): { days: number; offset: number } {
  const days = Math.round((isoDayUtc(span.to) - isoDayUtc(span.from)) / 86_400_000) + 1
  return { days, offset: (new Date(isoDayUtc(span.from)).getUTCDay() + 6) % 7 }
}

/** A server week as one bar: its own dates and this direction's amount, the very Money object the server sent. */
const week = (w: CashFlowWeek, kind: 'in' | 'out'): FlowWeek => ({
  from: w.from,
  to: w.to,
  label: spanLabel(w, true),
  ...weekDays(w),
  amount: kind === 'in' ? w.money_in : w.money_out,
})

const pick = (c: CashFlowCurrency, kind: 'in' | 'out'): FlowLine => ({
  currency: c.currency,
  amount: kind === 'in' ? c.money_in : c.money_out,
  previous: kind === 'in' ? c.previous_money_in : c.previous_money_out,
  // Only the server's weeks: nothing is summed, split or filled in here (ADR-0094). A server without the series gives none.
  weeks: (c.weekly ?? []).map((w) => week(w, kind)),
  previousWeeks: (c.previous_weekly ?? []).map((w) => week(w, kind)),
  incomplete: c.coverage.history_starts_after_compare_start,
})

/** This direction's server amount of a transfer group (own_transfers_excluded, possible_own_transfers). */
const side = (f: CashFlowFlow, kind: 'in' | 'out') => (kind === 'in' ? f.money_in : f.money_out)

const MAX_PAIR_LINKS = 3

/**
 * The caveat for a comparison whose history is incomplete (coverage.history_starts_after_compare_start above zero: the
 * accounts' earliest imported transaction is after the span's first day, or they have none): "May be incomplete:
 * 4 accounts' history starts after 1 Nov". Null when the comparison is whole.
 */
export function incompleteNote(line: FlowLine, compareFrom: string, short = false): string | null {
  if (line.incomplete <= 0) return null
  const n = line.incomplete
  // Under a lead comparison that already says why, a further currency's line only says how many of its accounts.
  if (short) return `May be incomplete (${plural(n, 'account')})`
  return `May be incomplete: ${plural(n, 'account')}${n === 1 ? "'s" : "'"} history starts after ${compareFrom}`
}

/**
 * Each tile notes its own direction (design review of S1b, item 3): the marked own transfers left out of it and the
 * possible own transfers still counted in it, each as the server's per-direction amount (own_transfers_excluded.money_in
 * or money_out, possible_own_transfers.money_in or money_out), per currency and never added across currencies.
 */
export function flowTileProps(cf: CashFlow, kind: 'in' | 'out', reporting?: string | null): FlowTileProps {
  const all = [...cf.currencies].sort((a, b) => (a.currency === reporting ? -1 : b.currency === reporting ? 1 : 0))
  const lines = all.map((c) => pick(c, kind))
  const notes: FlowNote[] = []
  const amounts = (ms: Money[]) => ms.map(money).join(', ')
  const several = cf.currencies.length > 1
  // A coverage count per currency (ADR-0088 §5), never the maximum across them: "1 EUR account and 1 GBP account".
  const perCurrency = (f: (c: CashFlowCurrency) => number) => {
    const parts = all.filter((c) => f(c) > 0).map((c) => ({ n: f(c), text: plural(f(c), several ? c.currency + ' account' : 'account') }))
    return parts.length ? { text: joinNames(parts.map((p) => p.text)), one: parts.length === 1 && parts[0]!.n === 1 } : null
  }
  // /cash-flow counts pending transactions per currency, not per direction, so the note names no direction and sits on
  // both tiles. It names each currency with its own count (C-UI-S1B-2): "1 pending EUR transaction not counted".
  const pending = all.filter((c) => c.excluded.pending > 0).map((c) => plural(c.excluded.pending, `pending ${c.currency} transaction`))
  notes.push({ key: 'booked', text: pending.length > 0 ? `${joinNames(pending)} not counted` : 'Booked only' })
  const dates = { from: cf.period.from, to: cf.period.to }
  const left = all.filter((c) => !isZeroAmount(side(c.own_transfers_excluded, kind).amount))
  if (left.length > 0) {
    // Whose word it was, from the server's own amounts: nothing is added or subtracted here.
    const by = (c: CashFlowCurrency) => (c.own_transfers_excluded.by_assistant ? side(c.own_transfers_excluded.by_assistant, kind) : null)
    const text = left.map((c) => {
      const total = side(c.own_transfers_excluded, kind)
      const ai = by(c)
      const who = !ai || isZeroAmount(ai.amount) ? 'by you' : ai.amount === total.amount ? 'by the assistant' : `(${money(ai)} of it by the assistant)`
      return `${money(total)} ${who}`
    })
    notes.push({ key: 'left-out', text: `Own transfers left out: ${text.join(', ')}`, see: { label: 'See them', search: { transfer: 'left_out', ...dates } } })
  }
  // ADR-0088 §6: what may still be an own transfer is said on both tiles, per direction, with each possible pair linked
  // to its side here. The server lists every pair with either side in the period, but adds a side to money_in or
  // money_out only when that side is in the period: a tile links only the pairs whose own side is dated within
  // cf.period (ISO dates compare as strings), so a transfer sent on 30 Nov and received on 1 Dec is in December's
  // Money in and not in its Money out.
  const inPeriod = (date: string) => cf.period.from <= date && date <= cf.period.to
  const unsure = all.filter((c) => !isZeroAmount(side(c.possible_own_transfers, kind).amount))
  if (unsure.length > 0) {
    const pairs = unsure.flatMap((c) => c.possible_own_transfers.pairs.filter((p) => inPeriod((kind === 'in' ? p.in : p.out).date)))
    notes.push({
      key: 'possible',
      text: `Still counted, may be own transfers: ${amounts(unsure.map((c) => side(c.possible_own_transfers, kind)))}`,
      links: pairs.slice(0, MAX_PAIR_LINKS).map((p) => {
        const s = kind === 'in' ? p.in : p.out
        return { id: s.transaction_id, label: `Check the ${money(p.amount)} transfer, ${shortDay(s.date)}` }
      }),
      ...(pairs.length === 0 ? { see: { label: 'Check them', search: { transfer: 'possible' as const, ...dates } } } : {}),
    })
  }
  const history = perCurrency((c) => c.coverage.history_starts_after_month_start)
  if (history) notes.push({ key: 'history', text: `${history.text} ${history.one ? 'has' : 'have'} no history before ${shortDay(cf.period.from).replace(' ', String.fromCharCode(0xa0))}: ${history.one ? 'its' : 'their'} part may be missing` })
  const stale = perCurrency((c) => c.coverage.stale_accounts)
  if (stale) notes.push({ key: 'stale', text: `Includes ${stale.text} whose bank data is not current` })
  return {
    kind,
    // No-break spaces keep "Nov so far" on one line in a narrow tile.
    caption: 'all accounts · ' + (cf.partial_month ? `${shortMonth(cf.period.from)}\u00a0so\u00a0far` : monthName(cf.period.from)),
    compareLabel: compareLabel(cf.compare_to, cf.partial_month),
    compareWords: compareParts(cf.compare_to, cf.partial_month).words,
    compareSpan: compareParts(cf.compare_to, cf.partial_month).span,
    compareFrom: shortDay(cf.compare_to.from).replace(' ', String.fromCharCode(0xa0)),
    barLabels: [shortMonth(cf.period.from), shortMonth(cf.compare_to.from)],
    periodLabel: cf.partial_month ? shortMonth(cf.period.from) + ' so far' : monthName(cf.period.from),
    lead: lines[0] ?? null,
    others: lines.slice(1),
    notes,
  }
}

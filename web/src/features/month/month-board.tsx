import { Fragment, useId, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { DropdownMenu, Popover } from 'radix-ui'
import { CalendarX2, ChevronRight, Ellipsis, Info, Sparkles } from 'lucide-react'
import { MenuContent } from '@/components/menu-content'
import { MenuRoot, PopoverContent, PopoverRoot } from '@/components/menu-roots'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Card, IconBox, Section, cardLinkClass } from '@/components/card'
import { StatTile } from '@/components/stat-tile'
import { StatusPill } from '@/components/chips'
import { PendingAtBank } from '@/components/pending-at-bank'
import { StatusBadge } from '@/components/status-badge'
import { Money } from '@/components/money'
import { SegmentedControl } from '@/components/segmented-control'
import { Caveat, CAVEAT } from '@/components/caveat'
import { DisconnectedState, EmptyState, FailedState, LoadingState } from '@/components/state-panels'
import { Amount, DateText } from '@/components/formatted'
import { namedAmount } from '@/lib/format'
import { isNetworkError } from '@/lib/connection'
import { ProvenanceChips, PurgedEvidenceNote, isManual, provenanceOf } from './provenance'
import { ageLabel, canPlanLater, isZeroAmount, monthLabel } from './month'
import { offersPriceChange } from '@/features/commitments/price'
import { carriedText, dateBlock, filterCounts, FILTERS, groupedRows, groupOf, monthNameOf, monthRows, paidOf, salaryGroups, tileCurrency, overriddenShort, type Filter, type MonthRow, type SalaryGroup } from './month-model'
import type { Money as MoneyT, MonthItem, MonthSummary, MonthTotals } from './types'
import type { DueDateItem } from '@/features/commitments/due-dates'
import type { PaymentMatch } from '@/features/matches/types'
import { kindIcon } from '@/features/commitments/kind-icon'
import { About, EstimateChip } from '@/features/estimate/chips'
import { useArrived, useEstimate } from '@/features/estimate/api'
import { dateOfDay, dayNumber, groupName, monthEnd, paymentsOf, plural, shortDay } from '@/features/estimate/model'
import { StretchDays } from '@/features/estimate/stretch-days'
import type { EstimatePayment, MonthIncome, StretchIncome } from '@/features/estimate/types'
import { MonthFigure, MonthFigures, MonthIncomeCard, MonthIncomeList, MonthOpenLine } from '@/features/income/month-income'

/** The page's one offline sentence: every action that is off while offline points to it (aria-describedby). */
export const OFFLINE_NOTE_ID = 'record-offline-note'

/**
 * How old the page's data may get before the view calls it stale. A placeholder:
 * the freshness thresholds are an unresolved product decision.
 */
export const STALE_AFTER_MS = 5 * 60 * 1000

/** What a row's button or ⋯ menu asks the page to open (a Sheet beside the row) or do. */
export type RowAction = 'record' | 'plan' | 'mark-paid' | 'undo-override' | 'organise' | 'details' | 'choose' | 'price'

export interface MonthBoardProps {
  month: string
  /** The query state: pending (first load), error or success. A failed refetch keeps the last data. */
  status: 'pending' | 'error' | 'success'
  data?: MonthSummary
  error?: Error | null
  isFetching: boolean
  /** When the page last read the data (ms since epoch). */
  dataUpdatedAt: number
  now: number
  onRetry: () => void
  /** A row's action; trigger is the button the person used, where focus returns when the Sheet closes. */
  onAction: (action: RowAction, item: MonthItem, trigger: HTMLElement | null) => void
  /** The reporting currency (GET /me): the tiles show it when the month has it. */
  reporting?: string | null
  /**
   * Whether the session may change commitments (commitments:write): the empty state then offers "New commitment", and
   * only then do rows offer Record payment, Plan, Mark paid… and Undo override (the server refuses them otherwise).
   * Unset counts as allowed only where no grants are known (component tests); the page always passes it.
   */
  canWriteCommitments?: boolean
  /** Whether the session may also list bank transactions (connections:read): the ⋯ menu then offers "Choose the payment…". */
  canChoosePayment?: boolean
  /** Whether the session may read organisation (organisation:read): the ⋯ menu then offers Organise. */
  canOrganise?: boolean
  /** True while the browser reports no network: nothing can be saved then, so every action is off. */
  offline?: boolean
  /** Suggestions waiting for review, by occurrence: their rows point to /matches (undefined when they could not load). */
  waiting?: ReadonlyMap<string, PaymentMatch[]>
  /** The overdue due dates a change of schedule left over, by occurrence. */
  leftOver?: ReadonlyMap<string, DueDateItem>
  /** Narrows the listed occurrences (a bucket filter). The totals above always cover the whole month. */
  visible?: (item: MonthItem) => boolean
  /** Says what the filter is hiding, shown above the list. */
  filterNote?: (shown: number, total: number) => ReactNode
  filter: Filter
  onFilter: (f: Filter) => void
}

type GroupBy = 'salary' | 'status'

export function MonthBoard(p: MonthBoardProps) {
  const label = monthLabel(p.month)
  const [by, setBy] = useState<GroupBy>('salary')
  if (p.status === 'pending') return <LoadingState label={label} />
  if (!p.data) {
    return isNetworkError(p.error) ? (
      <DisconnectedState onRetry={p.onRetry}>No month has loaded yet, so there is nothing to show.</DisconnectedState>
    ) : (
      <FailedState title="Could not load this month" error={p.error} onRetry={p.onRetry}>
        Another month may still load.
      </FailedState>
    )
  }
  const data = p.data
  const carried = data.carried_in ?? []
  const empty = data.items.length === 0 && carried.length === 0
  // Without a recorded income the month reads as it always did. A slice of the commitments has no estimate, so it is
  // listed by status only.
  const income = data.income && (data.income.days.length > 0 || data.income.currencies.some((c) => c.stretches.some((s) => s.starts_with.length > 0))) ? data.income : null
  const slice = !!data.filter || !!p.visible
  const rows = monthRows(data.items, carried, p.visible)
  return (
    <div className="space-y-4">
      <Freshness {...p} data={data} />
      {income && (
        <>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <CommitmentTotals data={data} reporting={p.reporting} />
            <MonthIncomeCard income={income} lead={tileCurrency(p.reporting, data.totals) ?? p.reporting ?? undefined} />
          </div>
          <MonthIncomeList income={income} month={p.month} />
        </>
      )}
      {empty ? (
        <EmptyState id="month-empty" level={2} title={'No commitments fall due in ' + label}>
          Nothing is scheduled for this month. A commitment shows here once its schedule has a due date in it; use the month buttons to look at another month.
          {p.canWriteCommitments && (
            <p className="mt-2">
              <Link to="/commitments/new" className="font-medium text-foreground underline">
                New commitment
              </Link>
            </p>
          )}
        </EmptyState>
      ) : (
        <>
          {!income && <Totals data={data} reporting={p.reporting} />}
          {p.filterNote?.(rows.length, data.items.length + carried.length)}
          <Occurrences {...p} rows={rows} income={slice ? null : income} asOf={data.as_of} by={by} onBy={setBy} />
          {income && !slice && by === 'salary' ? <Caveat estimate /> : <Caveat />}
        </>
      )}
    </div>
  )
}

/**
 * Shown only when what is on screen may be out of date or cannot change: offline, a failed refresh, a stale fetch or
 * a refresh in flight. The normal case is said once, in the page description ("Statuses as of …"). Offline is already
 * said by the shell (its banner and pill), so the strip adds only what is off on this page, in one line. Stale or
 * failed data does not turn saving off: only offline does (C-UI-STALE-SAVE-1, ADR-0095).
 */
function Freshness(p: MonthBoardProps & { data: MonthSummary }) {
  const age = ageLabel(p.dataUpdatedAt, p.now)
  const failedRefresh = p.status === 'error'
  const stale = !failedRefresh && p.now - p.dataUpdatedAt > STALE_AFTER_MS
  if (!p.offline && !failedRefresh && !stale && !p.isFetching) return null
  return (
    <section aria-label="Data freshness" className="space-y-1 rounded-card border border-border bg-surface px-4 py-3 text-small shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        {p.offline ? (
          <p id={OFFLINE_NOTE_ID} data-testid="month-offline-note">
            Refresh, Record, Plan and Mark paid are off until you're back online.
          </p>
        ) : failedRefresh ? (
          <StatusBadge status="error" label="Refresh failed" />
        ) : stale ? (
          <StatusBadge status="stale" label={'Stale, updated ' + age} />
        ) : null}
        {p.isFetching && <span role="status">Refreshing…</span>}
      </div>
      {failedRefresh && (
        <p role="alert">
          The latest refresh failed ({p.error?.message ?? 'request failed'}). You are looking at the last data received, updated {age}; it may be out of date.
        </p>
      )}
    </section>
  )
}

const hasAmount = (m: MoneyT | undefined) => !!m && !isZeroAmount(m.amount)

/**
 * The four tiles for one currency (the reporting one when the month has it) and a line per currency with the split
 * bar and what is planned. Every figure is the server's (totals.due, paid, outstanding, overdue, carried_in, planned);
 * currencies are never added together.
 */
function Totals({ data, reporting }: { data: MonthSummary; reporting?: string | null }) {
  const cur = tileCurrency(reporting, data.totals)
  const t = data.totals.find((x) => x.currency === cur)
  if (!t) return null
  const n = t.occurrence_count
  return (
    <section aria-labelledby="month-totals" className="@container space-y-4">
      <h2 id="month-totals" className="sr-only">
        Recorded commitments, {t.currency}
      </h2>
      {/* Two by two on a phone, four across where the section has 42rem (from lg at 100 % text); fewer when large text leaves
          less, one column when two would not fit (10rem). Four narrow tiles would squeeze their figures out of reading. */}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(10rem,100%),1fr))] gap-3 @min-[42rem]:grid-cols-4 lg:gap-4">
        <StatTile
          level={3}
          tone="neutral"
          label="Scheduled this month"
          value={<span data-testid="tile-due"><Money amount={t.due.amount} currency={t.due.currency} size="tile" /></span>}
          sub={n + ' ' + (n === 1 ? 'commitment' : 'commitments') + ' in ' + t.currency}
        />
        <StatTile
          level={3}
          dot
          tone="paid"
          label="Paid"
          value={<span data-testid="tile-paid"><Money amount={t.paid.amount} currency={t.paid.currency} size="tile" /></span>}
          sub={
            <>
              {paidOf(data.items, t)}
              {t.paid_pending && hasAmount(t.paid_pending) && (
                <span data-testid="paid-pending">
                  , <Money amount={t.paid_pending.amount} currency={t.paid_pending.currency} size="inline" fit code={false} /> pending at the bank
                </span>
              )}
            </>
          }
        />
        <StatTile
          level={3}
          dot
          tone="upcoming"
          label="Still due"
          value={<span data-testid="tile-outstanding"><Money amount={t.outstanding.amount} currency={t.outstanding.currency} size="tile" /></span>}
          sub={
            <span data-testid="still-due-overdue">
              {/* Carried-in rows are not in this month's overdue: name the month, so an Overdue group of carried-in rows below never contradicts it. */}
              {hasAmount(t.overdue) ? (
                <>
                  includes <Money amount={t.overdue.amount} currency={t.overdue.currency} size="inline" fit code={false} /> overdue
                </>
              ) : (
                'nothing overdue from ' + monthNameOf(data.month)
              )}
            </span>
          }
        />
        <StatTile
          level={3}
          dot
          tone="overdue"
          label="Carried in"
          value={
            t.carried_in ? (
              <span data-testid="tile-carried-in"><Money amount={t.carried_in.amount} currency={t.carried_in.currency} size="tile" /></span>
            ) : (
              <span className="text-tile-sm font-semibold text-muted-foreground lg:text-tile">—</span>
            )
          }
          sub={t.carried_in ? carriedText(data.carried_in, t.currency) : 'Not reported by the server'}
        />
      </div>
      <Card className="divide-y divide-border px-4 py-1 sm:px-5" data-testid="currency-lines">
        {[t, ...data.totals.filter((x) => x !== t)].map((x) => (
          <CurrencyLine key={x.currency} t={x} lead={x === t} />
        ))}
      </Card>
    </section>
  )
}

/** The same totals as one card, where the month's income stands beside them. */
function CommitmentTotals({ data, reporting }: { data: MonthSummary; reporting?: string | null }) {
  const cur = tileCurrency(reporting, data.totals)
  const t = data.totals.find((x) => x.currency === cur)
  const action = (
    <Link to="/commitments" className={cardLinkClass}>
      All commitments
      <ChevronRight aria-hidden className="size-3.5" />
    </Link>
  )
  if (!t)
    return (
      <Section title="Commitments" action={action}>
        <p className="text-small text-muted-foreground">Nothing is due in {monthNameOf(data.month)}.</p>
      </Section>
    )
  // The day the oldest overdue one was due, of the month's own rows.
  const since = data.items.filter((i) => i.amount.currency === t.currency && groupOf(i) === 'overdue').map((i) => i.due_date).sort()[0]
  const planned = !!t.planned && [t.deferred_out, t.carried_in, t.adjustments].some(hasAmount)
  return (
    <Section title="Commitments" action={action}>
      <MonthFigures>
        <MonthFigure label="Scheduled" m={t.due} sub={t.occurrence_count + ' in ' + monthNameOf(data.month)} testId="tile-due" />
        <MonthFigure label="Paid" dot="bg-status-paid" m={t.paid} sub={paidOf(data.items, t)} testId="tile-paid" />
        {t.upcoming && <MonthFigure label="Upcoming" dot="bg-chart-1" m={t.upcoming} sub={(t.upcoming_count ?? 0) + ' not due yet'} testId="tile-upcoming" />}
        <MonthFigure label="Overdue" dot="bg-status-overdue" m={t.overdue} sub={since ? 'since ' + shortDay(since, data.as_of) : 'nothing'} testId="tile-overdue" />
      </MonthFigures>
      <SplitBar t={t} className="mt-4" />
      <MonthOpenLine label="Still due" m={t.outstanding} testId="tile-outstanding" />
      {planned && (
        <div className="mt-2 flex text-small">
          <PlannedLine t={t} />
        </div>
      )}
      <Extras t={t} />
      {data.totals.length > 1 && (
        <div className="mt-3 divide-y divide-border border-t border-border" data-testid="currency-lines">
          {data.totals
            .filter((x) => x !== t)
            .map((x) => (
              <CurrencyLine key={x.currency} t={x} lead={false} />
            ))}
        </div>
      )}
      <Caveat className="mt-3" />
    </Section>
  )
}

/** One currency: its split bar (paid, overdue, upcoming) or, for another currency, the same figures in words, and what is planned this month. */
// A phrase of the currency line ("34.00 GBP upcoming") moves to the next line whole, and wraps inside only when it is
// longer than a whole line (a phone at 200 % text): the page never scrolls sideways for it.
const GROUP = 'inline-block max-w-full'

function CurrencyLine({ t, lead }: { t: MonthTotals; lead: boolean }) {
  // Inline Money without the code: the line starts with its currency.
  const money = (m: MoneyT) => <Money amount={m.amount} currency={m.currency} size="inline" fit code={false} />
  const nothingPaidOrOverdue = !hasAmount(t.paid) && !hasAmount(t.overdue)
  return (
    <div data-testid={'currency-' + t.currency} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 py-3 text-small">
      <span className="w-10 shrink-0 font-semibold">{t.currency}</span>
      {lead ? (
        <SplitBar t={t} className="min-w-0 flex-1 basis-40" />
      ) : t.upcoming && nothingPaidOrOverdue ? (
        <span className="min-w-0 flex-1 basis-48 text-muted-foreground">
          <span className={GROUP}>
            <Money amount={t.upcoming.amount} currency={t.upcoming.currency} size="inline" fit /> upcoming
          </span>
          {' · '}
          <span className={GROUP}>nothing paid yet</span>
        </span>
      ) : (
        <span className="min-w-0 flex-1 basis-48 text-muted-foreground">
          {/* The separators sit outside the no-wrap parts, so the line can break between them. */}
          <span className={GROUP}>{money(t.due)} scheduled</span>
          {' · '}
          <span className={GROUP}>{money(t.paid)} paid</span>
          {' · '}
          {/* Upcoming excludes overdue (ADR-0096), so overdue is named before it, not as part of it. */}
          {t.upcoming ? (
            <>
              {hasAmount(t.overdue) && (
                <>
                  <span className={GROUP}>{money(t.overdue)} overdue</span>
                  {' · '}
                </>
              )}
              <span className={GROUP}>{money(t.upcoming)} upcoming</span>
            </>
          ) : (
            <>
              <span className={GROUP}>{money(t.outstanding)} still due</span>
              {hasAmount(t.overdue) && (
                <>
                  {' · '}
                  <span className={GROUP}>includes {money(t.overdue)} overdue</span>
                </>
              )}
            </>
          )}
        </span>
      )}
      {t.planned && <PlannedLine t={t} />}
      <Extras t={t} />
    </div>
  )
}

/** What is planned to be paid this month, and what moved it away from what is still due. */
function PlannedLine({ t }: { t: MonthTotals }) {
  const money = (m: MoneyT) => <Money amount={m.amount} currency={m.currency} size="inline" fit code={false} />
  return (
    <span className="flex min-w-0 basis-full items-start gap-2 text-muted-foreground sm:basis-auto">
      <span data-testid={'plan-figures-' + t.currency} className="min-w-0">
        Planned this month{' '}
        <strong data-testid={'planned-' + t.currency} className="font-semibold text-foreground">
          <Money amount={t.planned!.amount} currency={t.planned!.currency} size="inline" fit />
        </strong>
        {t.deferred_out && (
          <>
            {' · '}
            <span className={GROUP}>deferred out {money(t.deferred_out)}</span>
          </>
        )}
        {hasAmount(t.carried_in) && (
          <>
            {' · '}
            <span className={GROUP}>carried in {money(t.carried_in!)}</span>
          </>
        )}
        {hasAmount(t.adjustments) && (
          <>
            {' · '}
            <span className={GROUP}>fees {money(t.adjustments!)}</span>
          </>
        )}
      </span>
      <PlannedHelp t={t} />
    </span>
  )
}

/** What the figures of a currency hold that is not obvious: payments above the amounts due, or in another currency. */
function Extras({ t }: { t: MonthTotals }) {
  if (!hasAmount(t.overpaid) && t.unconverted_evidence_count === 0) return null
  return (
    <p className="basis-full text-label text-muted-foreground">
      {hasAmount(t.overpaid) && (
        <>
          Includes <Money amount={t.overpaid.amount} currency={t.overpaid.currency} size="inline" fit /> paid above the amounts due.{' '}
        </>
      )}
      {t.unconverted_evidence_count > 0 && (
        <>
          {t.unconverted_evidence_count} {t.unconverted_evidence_count === 1 ? 'occurrence has' : 'occurrences have'} payments in another currency, which are not counted here.
        </>
      )}
    </p>
  )
}

/**
 * Paid, overdue, then upcoming, as one bar (the server's upcoming; an older server without it gets paid, then still due
 * with its overdue part). The widths are geometry only (Number is used for nothing else); the image's name and the tiles
 * carry the server's figures as text, so nothing depends on seeing the bar.
 */
function SplitBar({ t, className }: { t: MonthTotals; className?: string }) {
  const w = (a: string) => Math.max(0, Math.abs(Number(a)) || 0)
  const paid = w(t.paid.amount)
  const overdue = w(t.overdue.amount)
  const name =
    t.currency +
    ': paid ' +
    namedAmount(t.paid.amount) +
    (t.upcoming
      ? (hasAmount(t.overdue) ? ', overdue ' + namedAmount(t.overdue.amount) : '') + ', upcoming ' + namedAmount(t.upcoming.amount)
      : ', still due ' + namedAmount(t.outstanding.amount) + (hasAmount(t.overdue) ? ', of which ' + namedAmount(t.overdue.amount) + ' overdue' : ''))
  if (t.upcoming) {
    const upcoming = w(t.upcoming.amount)
    return (
      <div role="img" aria-label={name} className={cn('flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-chart-track', className)}>
        {paid > 0 && <span className="bg-status-paid" style={{ flexGrow: paid, flexBasis: 0, minWidth: 2 }} />}
        {overdue > 0 && <span className="bg-status-overdue" style={{ flexGrow: overdue, flexBasis: 0, minWidth: 2 }} />}
        {upcoming > 0 && <span className="bg-chart-1" style={{ flexGrow: upcoming, flexBasis: 0, minWidth: 2 }} />}
      </div>
    )
  }
  const due = w(t.outstanding.amount)
  const overdueShare = due > 0 ? Math.min(100, (overdue / due) * 100) : 0
  return (
    <div role="img" aria-label={name} className={cn('flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-chart-track', className)}>
      {paid > 0 && <span className="bg-status-paid" style={{ flexGrow: paid, flexBasis: 0, minWidth: 2 }} />}
      {due > 0 && (
        <span className="flex gap-0.5 overflow-hidden" style={{ flexGrow: due, flexBasis: 0, minWidth: 2 }}>
          {overdueShare > 0 && <span className="shrink-0 bg-status-overdue" style={{ width: overdueShare + '%', minWidth: 2 }} />}
          {overdueShare < 100 && <span className="min-w-0.5 flex-1 bg-chart-1" />}
        </span>
      )}
    </div>
  )
}

/** The ⓘ beside "Planned this month": the formula and each part by name, from the server's fields. */
function PlannedHelp({ t }: { t: MonthTotals }) {
  const parts: [string, MoneyT | undefined][] = [
    ['Still due', t.outstanding],
    ['Deferred to a later month (still owed here, planned later)', t.deferred_out],
    ['Carried in from earlier months (owed since then, planned this month)', t.carried_in],
    ['Fees and charges still planned', t.adjustments],
  ]
  return (
    <PopoverRoot>
      <Popover.Trigger
        aria-label={'How Planned this month is worked out, ' + t.currency}
        className="-my-1 grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:size-6"
      >
        <Info aria-hidden className="size-3.5" />
      </Popover.Trigger>
      <Popover.Portal>
        <PopoverContent align="end" className="w-80 space-y-2 text-small text-foreground">
          <p className="font-semibold">Planned this month, {t.currency}</p>
          <p className="text-muted-foreground">Planned this month = still due − deferred to a later month + carried in + fees still planned. A plan changes when an amount is planned, not whether it is owed.</p>
          <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1">
            {parts
              .filter(([, m]) => m)
              .map(([label, m]) => (
                <div key={label} className="contents">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="text-right">
                    <Amount amount={m!.amount} currency={m!.currency} />
                  </dd>
                </div>
              ))}
          </dl>
          <p className="text-label text-muted-foreground">Each currency is totalled on its own; amounts in different currencies are never added together or converted. {CAVEAT}</p>
        </PopoverContent>
      </Popover.Portal>
    </PopoverRoot>
  )
}

function Occurrences(p: MonthBoardProps & { rows: MonthRow[]; income: MonthIncome | null; asOf: string; by: GroupBy; onBy: (by: GroupBy) => void }) {
  const counts = filterCounts(p.rows)
  const groups = groupedRows(p.rows, p.filter)
  const salaries = p.income && p.by === 'salary' ? salaryGroups(p.income, p.rows, p.filter, tileCurrency(p.reporting, p.data?.totals ?? [])) : null
  const current = FILTERS.find((f) => f.filter === p.filter)!
  return (
    <section aria-labelledby="month-occurrences" className="space-y-3">
      <h2 id="month-occurrences" className="sr-only">
        Occurrences
      </h2>
      <div className={cn(p.income && 'flex flex-wrap items-center justify-between gap-3')}>
      {/* One row: it scrolls sideways on a phone (pills never shrink or wrap), with a fade at the edge; wraps from sm. */}
      <div
        role="group"
        aria-label="Show occurrences"
        data-testid="status-filters"
        className="flex max-w-full min-w-0 gap-2 max-sm:overflow-x-auto max-sm:pr-6 max-sm:[mask-image:linear-gradient(to_right,#000_calc(100%-1.5rem),transparent)] max-sm:[scrollbar-width:none] sm:flex-wrap"
      >
        {FILTERS.map((f) => {
          const on = f.filter === p.filter
          return (
            <button
              key={f.filter}
              type="button"
              aria-pressed={on}
              onClick={() => p.onFilter(f.filter)}
              className={cn(
                'inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-small font-semibold whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:h-9',
                on ? 'border-transparent bg-primary text-primary-foreground' : 'border-border bg-surface text-foreground hover:bg-muted',
              )}
            >
              {f.label} <span className="tabular-nums">{counts[f.filter]}</span>
            </button>
          )
        })}
      </div>
      {p.income && (
        <SegmentedControl
          label="Group by"
          segments={[
            { key: 'salary', label: 'By salary' },
            { key: 'status', label: 'By status' },
          ]}
          value={p.by}
          onChange={p.onBy}
        />
      )}
      </div>
      {salaries && salaries.length > 0 ? (
        <SalaryCards {...p} groups={salaries} several={(p.income?.currencies.length ?? 0) > 1} />
      ) : (
      <Card className="overflow-hidden py-2">
        {groups.length === 0 ? (
          <p className="px-4 py-6 text-small text-muted-foreground sm:px-5">
            {p.rows.length === 0 ? 'No occurrences are shown with this filter.' : 'Nothing is ' + current.label.toLowerCase() + ' this month.'}
          </p>
        ) : (
          groups.map((g) => <GroupList key={g.group} {...p} label={g.label} rows={g.rows} />)
        )}
      </Card>
      )}
    </section>
  )
}

/**
 * The stretches of the month. The days before its first salary belong to the one that came before them, and a stretch can
 * count payments of another month: neither is in the month's own answer, so both are read beside it.
 */
function SalaryCards({ groups, ...p }: MonthBoardProps & { groups: SalaryGroup[]; several: boolean; asOf: string }) {
  const arrived = useArrived(p.asOf)
  const listed = new Set([...(p.data?.items ?? []), ...(p.data?.carried_in ?? [])].map((i) => i.id))
  const elsewhere = (g: SalaryGroup) => (g.stretch?.after_payments ? g.stretch.occurrence_ids.filter((id) => !listed.has(id)) : [])
  const estimate = useEstimate(monthEnd(p.month), undefined, groups.some((g) => elsewhere(g).length > 0))
  const payments = new Map(estimate.data?.currencies.flatMap(paymentsOf).map((x) => [x.occurrence_id, x]))
  const before = (g: SalaryGroup) => {
    const s = g.stretch
    if (!s || !g.currency || (s.past ? s.starts_with.length > 0 : s.from > p.asOf)) return []
    return arrived(g.currency, s.past ? dateOfDay(dayNumber(s.from) - 1) : p.asOf)
  }
  return (
    <div data-testid="month-salaries" className="grid grid-cols-1 gap-4">
      {groups.map((g) => (
        <SalaryCard key={g.key} {...p} g={g} arrived={before(g)} others={elsewhere(g).map((id) => payments.get(id))} />
      ))}
    </div>
  )
}

/** The payments of other months that a stretch counts, named: its figure would not agree with its list without them. */
function OtherMonths({ list, asOf }: { list: (EstimatePayment | undefined)[]; asOf: string }) {
  const known = list.filter((x) => x !== undefined)
  return (
    <p data-testid="other-months" className="border-t border-border px-4 py-3 text-small text-muted-foreground sm:px-5">
      Also counted here, from another month:{' '}
      {known.length === list.length && list.length <= 3
        ? known.map((x, n) => (
            <Fragment key={x.occurrence_id}>
              {n > 0 && '; '}
              {x.name}, due {shortDay(x.due_date, asOf)}
              {x.state === 'overdue' && ', overdue'}, <Amount amount={x.amount.amount} currency={x.amount.currency} />
            </Fragment>
          ))
        : plural(list.length, 'payment')}
      .{' '}
      <Link to="/outlook" className="font-medium text-link underline">
        See the Outlook
      </Link>
    </p>
  )
}

/**
 * One stretch from salary to salary with the month's rows in it. A stretch still open says where the estimate stands
 * after its payments; a past one only what came in and what was paid.
 */
function SalaryCard({ g, several, asOf, arrived, others, ...p }: MonthBoardProps & { g: SalaryGroup; several: boolean; asOf: string; arrived: StretchIncome[]; others: (EstimatePayment | undefined)[] }) {
  const id = useId()
  const s = g.stretch
  const name = s && groupName(s, g.next?.starts_with, asOf, arrived)
  return (
    <Card className="overflow-hidden" data-testid="salary-group">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 bg-muted px-4 py-3 sm:px-5">
        <div className="min-w-0 flex-1 basis-52">
          <h3 id={id} className="text-heading font-semibold [overflow-wrap:anywhere]">
            {name ? name.title + (several ? ', ' + g.currency : '') : 'Outside these days'}
          </h3>
          <p className="text-xs text-muted-foreground tabular-nums">
            {name?.until ? (
              name.until
            ) : s ? (
              <StretchDays from={s.from} to={s.to} asOf={asOf} />
            ) : (
              'Planned for a later month, cancelled, or due before the commitment was recorded'
            )}
          </p>
        </div>
        {s?.after_payments ? (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-small">
            <span className="text-muted-foreground">After its payments</span>
            <span>
              {s.about && <About />}
              <Money amount={s.after_payments.amount} currency={s.after_payments.currency} size="row" />
            </span>
            <EstimateChip />
          </p>
        ) : s?.past ? (
          <p className="text-small text-muted-foreground">
            Came in <Money amount={s.income.amount} currency={s.income.currency} size="inline" fit className="font-semibold text-foreground" /> · paid <Money amount={s.payments.amount} currency={s.payments.currency} size="inline" fit className="font-semibold text-foreground" />
          </p>
        ) : null}
      </div>
      {g.rows.length === 0 ? (
        <p className="border-t border-border px-4 py-3 text-small text-muted-foreground sm:px-5">No commitment falls due in it.</p>
      ) : (
        <ul aria-labelledby={id} className="divide-y divide-border border-t border-border">
          {g.rows.map((r) => (
            <OccurrenceRow key={(r.carried ? 'c-' : '') + r.item.id} row={r} {...p} />
          ))}
        </ul>
      )}
      {others.length > 0 && <OtherMonths list={others} asOf={asOf} />}
    </Card>
  )
}

function GroupList(p: MonthBoardProps & { label: string; rows: MonthRow[] }) {
  const id = useId()
  return (
    <div className="pt-2">
      <h3 id={id} className="px-4 pt-2 pb-1 text-label font-semibold tracking-wider text-muted-foreground uppercase sm:px-5">
        {p.label}
        <span aria-hidden> · </span>
        <span className="sr-only">, </span>
        {p.rows.length}
      </h3>
      <ul aria-labelledby={id} className="divide-y divide-border">
        {p.rows.map((r) => (
          <OccurrenceRow key={(r.carried ? 'c-' : '') + r.item.id} row={r} {...p} />
        ))}
      </ul>
    </div>
  )
}

const settledStatus = (i: MonthItem) => i.payment.status === 'paid' || i.payment.status === 'cancelled'

/**
 * A fact on a row's sub-line: its words (for the title) and how it renders (ISO dates as <time>, money as Money, never
 * broken). A key fact (dates, money, what is overdue) is never cut: the sub-line wraps instead. Only the free text (the
 * reason you gave, the bank's description) truncates. `phone` 'sr-only' hides a fact visually below sm where the date
 * block already says it; `at` keeps a fact to phones (below sm) or to wider screens, where the two say the same thing
 * in a different length.
 */
type Fact = { text: string; node: ReactNode; free?: boolean; tone?: 'overdue'; phone?: 'sr-only'; at?: 'phone' | 'wide' }
const fact = (text: string, more: Partial<Fact> = {}): Fact => ({ text, node: text, ...more })
const dated = (before: string, iso: string, more: Partial<Fact> = {}): Fact => ({
  text: before + iso,
  node: (
    <>
      {before}
      <DateText value={iso} />
    </>
  ),
  ...more,
})
const moneyFact = (before: string, m: MoneyT, after: string, more: Partial<Fact> = {}): Fact => ({
  text: before + namedAmount(m.amount) + ' ' + m.currency + after,
  node: (
    <>
      {before}
      <Money amount={m.amount} currency={m.currency} size="inline" fit />
      {after}
    </>
  ),
  ...more,
})

/** The bank's own description of the evidence a paid row is dated by (null when redacted, purged or not a bank match). */
function paidDescription(i: MonthItem): string | null {
  const id = i.paid?.evidence_id
  const bank = id ? i.evidence?.find((x) => x.id === id)?.bank : undefined
  // Shown only when the server sent the text: not withheld (no banking:read) and not purged (ADR-0082).
  if (!bank || bank.bank_text_redacted || bank.purged_at) return null
  return bank.description ?? null
}

/** The facts after the date on a row's sub-line, shortest form; the Details sheet says each in full. */
function subFacts(i: MonthItem, carried: boolean): Fact[] {
  const p = i.payment
  const facts: Fact[] = []
  // A paid row says when and how it was paid (ADR-0096); the date block keeps the due date.
  const paid = p.status === 'paid' && i.paid && !i.paid.by_override ? i.paid : undefined
  if (carried) {
    facts.push(fact('Carried in from ' + monthNameOf(i.month)))
  } else if (p.timing === 'not_recorded') {
    facts.push(fact('Due before this commitment was created'), fact('not counted in totals'))
  } else if (paid) {
    facts.push(dated(paid.kind === 'bank_transaction' ? 'Paid ' : 'Recorded ', paid.date))
  } else {
    // The date block says the due date; on a phone the words are for screen readers only.
    facts.push(dated('Due ', i.due_date, { phone: 'sr-only' }))
  }
  if (i.deferral) facts.push(dated('planned for ', i.deferral.planned_date))
  if (i.deferral?.missed) facts.push(fact('plan date passed'))
  if (p.status === 'partially_paid') {
    // On a phone one fact says it: "1 118.45 EUR overdue" (or outstanding); wider screens say both parts.
    facts.push(moneyFact('', p.outstanding_amount, p.timing === 'overdue' ? ' overdue' : ' outstanding', { at: 'phone', tone: p.timing === 'overdue' ? 'overdue' : undefined }))
    facts.push(moneyFact('outstanding ', p.outstanding_amount, '', { at: 'wide' }))
    if (p.timing === 'overdue') facts.push(fact('remainder overdue', { tone: 'overdue', at: 'wide' }))
    if (p.timing === 'due') facts.push(fact('remainder due today'))
  }
  if (p.timing === 'overdue') {
    if (p.grace_until) facts.push(dated(p.within_grace ? 'grace until ' : 'grace ended ', p.grace_until))
    else if (p.leeway === 'unknown') facts.push(fact('grace unknown'))
    else if (p.leeway === 'none') facts.push(fact('no grace'))
    else if (p.leeway === 'deadline') facts.push(fact('grace deadline does not cover it'))
  }
  if (p.status === 'paid' && !isZeroAmount(p.shortfall_amount.amount)) facts.push(moneyFact('', p.shortfall_amount, ' short, within tolerance'))
  if (!isZeroAmount(p.overpaid_amount.amount)) facts.push(moneyFact('', p.overpaid_amount, ' paid above the amount due'))
  if (p.unconverted_currencies.length > 0) facts.push(fact(p.unconverted_currencies.join(', ') + ' payments not counted'))
  if (p.override?.applied) facts.push(fact('marked ' + p.override.status + ': ' + p.override.reason, { free: true }))
  const description = paid?.kind === 'bank_transaction' ? paidDescription(i) : null
  if (description) facts.push(fact(description, { free: true }))
  return facts
}

/**
 * A row's sub-line. The key facts and the provenance chip are never clamped away (they wrap); the free text after
 * them is the only part that truncates, on one line.
 */
function SubLine({ facts, children, srDue }: { facts: Fact[]; children?: ReactNode; srDue?: string }) {
  const key = facts.filter((f) => !f.free)
  const free = facts.filter((f) => f.free)
  const onPhone = (f: Fact) => f.at !== 'wide' && f.phone !== 'sr-only'
  const onWide = (f: Fact) => f.at !== 'phone'
  // A separator shows where its fact and some fact before it both show.
  const sepClass = (n: number) =>
    cn(!(onPhone(key[n]!) && key.slice(0, n).some(onPhone)) && 'max-sm:hidden', !(onWide(key[n]!) && key.slice(0, n).some(onWide)) && 'sm:hidden')
  return (
    <div
      className="flex flex-wrap items-center gap-x-1 text-label leading-4 text-muted-foreground lg:text-small lg:leading-6"
      title={facts
        .filter((f) => f.at !== 'phone')
        .map((f) => f.text)
        .join(' · ')}
    >
      <p data-testid="row-key-facts">
        {srDue && <span className="sr-only">{srDue}</span>}
        {key.map((f, n) => (
          <Fragment key={n}>
            {n > 0 && <span className={sepClass(n) || undefined}>{' · '}</span>}
            <span
              className={cn(
                f.phone === 'sr-only' && 'max-sm:sr-only',
                f.at === 'phone' && 'sm:hidden',
                f.at === 'wide' && 'max-sm:hidden',
                f.tone === 'overdue' && 'font-medium text-status-overdue',
              )}
            >
              {f.node}
            </span>
          </Fragment>
        ))}
        {children}
      </p>
      {free.length > 0 && (
        <p data-testid="row-free-text" className="min-w-16 flex-1 basis-16 truncate">
          {free.map((f, n) => (
            <Fragment key={n}>
              {n > 0 && ' · '}
              {f.node}
            </Fragment>
          ))}
        </p>
      )}
    </div>
  )
}


const MENU_ITEM = 'flex min-h-11 cursor-default items-center rounded-lg px-3 outline-none select-none data-[disabled]:opacity-50 data-[highlighted]:bg-muted lg:min-h-9'

function OccurrenceRow({ row, ...p }: MonthBoardProps & { row: MonthRow }) {
  const i = row.item
  const pay = i.payment
  const name = i.commitment_name || i.commitment_id
  const settled = settledStatus(i)
  const group = groupOf(i)
  const provenance = provenanceOf(i)
  const { day, month } = dateBlock(i.due_date)
  const suggestions = settled ? undefined : p.waiting?.get(i.id)
  const menuId = 'occurrence-menu-' + (row.carried ? 'c-' : '') + i.id
  // Saving actions need commitments:write (payments.go); a read-only session is not offered them at all.
  const canWrite = p.canWriteCommitments ?? true
  const canRecord = canWrite && !settled
  const canChoose = canRecord && !!p.canChoosePayment
  const canPlan = canWrite && canPlanLater(i)
  const canMarkPaid = canWrite && !settled && pay.evidence_count > 0 && !pay.override?.applied
  const canUndoOverride = canWrite && !!pay.override
  const canPrice = canWrite && offersPriceChange(i)
  const saving = canRecord || canPlan || canMarkPaid || canUndoOverride || canPrice
  const facts = subFacts(i, row.carried)
  const trigger = () => document.getElementById(menuId)
  const due = name + ', due ' + i.due_date
  // View matches opens the view that holds this row's matches: its suggestions while any wait, else the confirmed ones.
  const matchesSearch = !suggestions?.length && pay.bank_evidence_count > 0 ? { occurrence: i.id, view: 'confirmed' as const } : { occurrence: i.id }
  return (
    <li
      data-testid="occurrence-row"
      data-occurrence={i.id}
      data-carried={row.carried ? '' : undefined}
      data-group={group}
      className={cn('@container relative px-4 sm:px-5', isManual(provenance) && 'border-l-2 border-dashed border-l-manual pl-[calc(1rem-2px)] sm:pl-[calc(1.25rem-2px)]')}
    >
      {/* The date block, the icon and the ⋯ keep their own columns; only the middle wraps (the amount moves under the name when it does not fit).
          From lg a row has the wide layout (the icon, Record payment beside it) only while it has 30rem: with large text the same window
          leaves it less, and it takes the phone's layout, with Record payment in the ⋯ menu. */}
      <div className="flex min-h-14 items-center gap-x-3 py-2 @max-[12rem]:flex-wrap lg:@min-[30rem]:gap-x-4 lg:py-2.5">
        <div aria-hidden className="w-9 shrink-0 text-center leading-tight">
          <div className="text-base font-semibold tabular-nums">{day}</div>
          <div className="text-label font-medium tracking-wide text-muted-foreground uppercase">{month}</div>
        </div>
        {/* One icon per row: the overdue tint says overdue; the triangle is the status pill's. */}
        <IconBox icon={kindIcon(i.commitment_kind)} size="md" className={cn('hidden lg:@min-[30rem]:grid', group === 'overdue' ? 'bg-status-overdue-bg text-status-overdue' : 'bg-muted text-muted-foreground')} />
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 @max-[12rem]:order-last @max-[12rem]:basis-full lg:@min-[30rem]:gap-x-4 lg:@min-[48rem]:flex-nowrap">
          <div className="min-w-0 flex-1 basis-24">
            <Link
              to="/commitments/$id"
              params={{ id: i.commitment_id }}
              className="block truncate lg:@max-[48rem]:overflow-visible lg:@max-[48rem]:whitespace-normal lg:@max-[48rem]:break-words rounded-sm text-small font-semibold @max-[12rem]:break-words @max-[12rem]:whitespace-normal max-[359px]:line-clamp-2 max-[359px]:whitespace-normal max-[359px]:break-words hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:text-base"
            >
              {name}
            </Link>
            <SubLine facts={facts} srDue={row.carried || pay.timing === 'not_recorded' || (pay.status === 'paid' && i.paid && !i.paid.by_override) ? 'Due ' + i.due_date + '. ' : undefined}>
              {provenance && (
                <>
                  {' '}
                  <ProvenanceChips kind={provenance} compact />
                </>
              )}
              {(pay.purged_evidence_count ?? 0) > 0 && pay.evidence_purged_at && (
                <span className="max-sm:hidden">
                  {' '}
                  <PurgedEvidenceNote at={pay.evidence_purged_at} />
                </span>
              )}
            </SubLine>
          </div>
          {/* A part payment stacks at every width: what is paid as the figure, "of" the amount muted under it. */}
          <div className="ml-auto flex max-w-full shrink-0 flex-col items-end gap-1 max-lg:max-w-[min(7rem,100%)] lg:@max-[30rem]:max-w-[min(7rem,100%)] lg:@min-[48rem]:flex-row-reverse lg:@min-[48rem]:items-center lg:@min-[48rem]:gap-4">
            <span className="max-w-full text-right lg:@min-[48rem]:w-36" data-testid="row-amount">
              {pay.status === 'partially_paid' || overriddenShort(i) ? (
                <span className="flex flex-col items-end">
                  <Money amount={pay.paid_amount.amount} currency={pay.paid_amount.currency} size="row" fit alignEnd wrapCode className="text-small leading-5 lg:text-base lg:leading-6" />{' '}
                  <span data-testid="row-amount-of" className="text-label leading-4 text-muted-foreground lg:text-small lg:leading-5 lg:whitespace-nowrap">
                    of <Money amount={i.amount.amount} currency={i.amount.currency} size="inline" fit code={false} />
                  </span>
                </span>
              ) : (
                <Money amount={i.amount.amount} currency={i.amount.currency} size="row" fit alignEnd wrapCode className="text-small lg:text-base" />
              )}
            </span>
            <span className="flex max-w-full flex-col items-end gap-0.5">
              <StatusPill status={pay.status} timing={pay.timing} size="xs" className="max-lg:h-auto max-lg:py-0 max-lg:rounded-md max-lg:leading-[1.18] max-lg:whitespace-normal max-lg:justify-end max-lg:text-right lg:@max-[30rem]:h-auto lg:@max-[30rem]:justify-end lg:@max-[30rem]:rounded-md lg:@max-[30rem]:py-0 lg:@max-[30rem]:text-right lg:@max-[30rem]:leading-[1.18] lg:@max-[30rem]:whitespace-normal lg:@min-[30rem]:h-6 lg:@min-[30rem]:px-2" />
              {(pay.pending_evidence_count ?? 0) > 0 && <PendingAtBank short className="text-right max-lg:leading-[1.18]" />}
            </span>
          </div>
        </div>
        {/* Record payment sits on the name's first line, not centred on a tall row (1440 px at 200 % text). The 2 rem button over
            the 1.5 rem line is nudged up 0.25 rem ((1.5 rem - 2 rem) / 2), which centres it on the first line of a tall row at 200 % text. */}
        <div className="hidden shrink-0 justify-end lg:@min-[30rem]:flex lg:@min-[48rem]:w-36 lg:self-start lg:-mt-1">
          {canRecord && (
            <Button
              variant={group === 'overdue' ? 'outline' : 'ghost'}
              size="sm"
              className={group === 'overdue' ? undefined : 'text-link'}
              onClick={(e) => p.onAction('record', i, e.currentTarget)}
              disabled={p.offline}
              aria-describedby={p.offline ? OFFLINE_NOTE_ID : undefined}
              aria-label={'Record payment for ' + due}
            >
              {group === 'overdue' ? 'Record payment' : 'Record'}
            </Button>
          )}
        </div>
        <MenuRoot>
          <DropdownMenu.Trigger
            id={menuId}
            aria-label={'Actions for ' + due}
            className="-mr-2 grid size-11 shrink-0 place-items-center rounded-lg @max-[12rem]:ml-auto text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:size-8"
          >
            <Ellipsis aria-hidden className="size-4" />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <MenuContent>
              {canRecord && (
                <DropdownMenu.Item className={MENU_ITEM} disabled={p.offline} onSelect={() => p.onAction('record', i, trigger())}>
                  Record payment
                </DropdownMenu.Item>
              )}
              {canChoose && (
                <DropdownMenu.Item className={MENU_ITEM} disabled={p.offline} onSelect={() => p.onAction('choose', i, trigger())}>
                  Choose the payment…
                </DropdownMenu.Item>
              )}
              {canPlan && (
                <DropdownMenu.Item className={MENU_ITEM} disabled={p.offline && !i.deferral} onSelect={() => p.onAction('plan', i, trigger())}>
                  {i.deferral ? 'Manage plan' : 'Plan a later date'}
                </DropdownMenu.Item>
              )}
              {canMarkPaid && (
                <DropdownMenu.Item className={MENU_ITEM} disabled={p.offline} onSelect={() => p.onAction('mark-paid', i, trigger())}>
                  Mark paid…
                </DropdownMenu.Item>
              )}
              {canPrice && (
                <DropdownMenu.Item className={MENU_ITEM} disabled={p.offline} onSelect={() => p.onAction('price', i, trigger())}>
                  The price changed…
                </DropdownMenu.Item>
              )}
              {canUndoOverride && (
                <DropdownMenu.Item className={MENU_ITEM} disabled={p.offline} onSelect={() => p.onAction('undo-override', i, trigger())}>
                  Undo override
                </DropdownMenu.Item>
              )}
              {saving && <DropdownMenu.Separator className="mx-1 my-1 h-px bg-border" />}
              <DropdownMenu.Item className={MENU_ITEM} asChild>
                <Link to="/matches" search={matchesSearch}>
                  View matches
                </Link>
              </DropdownMenu.Item>
              {p.canOrganise && (
                <DropdownMenu.Item className={MENU_ITEM} onSelect={() => p.onAction('organise', i, trigger())}>
                  Organise
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Item className={MENU_ITEM} onSelect={() => p.onAction('details', i, trigger())}>
                Details
              </DropdownMenu.Item>
            </MenuContent>
          </DropdownMenu.Portal>
        </MenuRoot>
      </div>
      {i.commitment_amount && <PriceLine item={i} now={i.commitment_amount} canWrite={canWrite} offline={p.offline} onOpen={(el) => p.onAction('price', i, el)} />}
      {suggestions && suggestions.length > 0 && <SuggestionPointer item={i} suggestions={suggestions} />}
      {p.leftOver?.get(i.id) && <LeftOverPointer item={i} left={p.leftOver.get(i.id)!} canWrite={canWrite} />}
    </li>
  )
}

/**
 * A bank transaction may pay this (spec v2 6.4): a dashed blue sub-row that leads to the review of that occurrence's
 * suggestions on /matches. It never confirms anything: a similar description or amount is a hint, not proof.
 */
export function SuggestionPointer({ item, suggestions }: { item: MonthItem; suggestions: PaymentMatch[] }) {
  const one = suggestions.length === 1 ? suggestions[0] : undefined
  const tx = one?.transaction
  return (
    <div className="pb-2.5 lg:@min-[30rem]:pl-[6.5rem]">
      <Link
        to="/matches"
        search={{ occurrence: item.id }}
        data-testid="suggestion-waiting"
        className="flex min-h-11 items-center gap-2 rounded-xl border border-dashed border-status-upcoming px-3 py-1.5 @max-[12rem]:px-2 text-label text-status-upcoming hover:bg-status-upcoming-bg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:min-h-8 lg:text-small"
      >
        {/* A row narrower than 12rem (a phone at 200 % text) gives the words the whole pointer: the icons are decoration. */}
        <Sparkles aria-hidden className="size-3.5 shrink-0 @max-[12rem]:hidden" />
        <span className="min-w-0 flex-1">
          {one ? (
            <>
              A bank transaction may pay this{tx?.description ? ': ' + tx.description : ''}
              {tx ? (
                <>
                  , <Amount amount={tx.amount.amount} currency={tx.amount.currency} />
                </>
              ) : null}
              . Review it before recording by hand.
            </>
          ) : (
            <>{suggestions.length} bank transactions may pay this. Review them before recording by hand.</>
          )}
        </span>
        <ChevronRight aria-hidden className="size-4 shrink-0 @max-[12rem]:hidden" />
      </Link>
    </div>
  )
}

/**
 * The commitment has another amount than this date still expects (ADR-0129, C-PRICE-4). Nothing changes by itself: the
 * button asks.
 */
function PriceLine({ item, now, canWrite, offline, onOpen }: { item: MonthItem; now: MoneyT; canWrite: boolean; offline?: boolean; onOpen: (trigger: HTMLElement) => void }) {
  const words = (
    <span className="min-w-0 flex-1">
      Now <Amount amount={now.amount} currency={now.currency} />; this date still expects <Amount amount={item.amount.amount} currency={item.amount.currency} />.
    </span>
  )
  const box = 'flex min-h-11 w-full items-center gap-2 rounded-xl border border-dashed border-border-control px-3 py-1.5 text-left @max-[12rem]:px-2 text-label text-muted-foreground lg:min-h-8 lg:text-small'
  return (
    <div className="pb-2.5 lg:@min-[30rem]:pl-[6.5rem]">
      {canWrite ? (
        <button
          type="button"
          data-testid="price-line"
          disabled={offline}
          onClick={(e) => onOpen(e.currentTarget)}
          className={cn(box, 'flex-wrap hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:hover:bg-transparent')}
        >
          {words}
          <span className="font-medium text-link">Change…</span>
        </button>
      ) : (
        <p data-testid="price-line" className={box}>
          {words}
        </p>
      )}
    </div>
  )
}

/**
 * An overdue due date that a change of schedule left over: where it can be removed (C-SCHED-4). The commitment's page does
 * it, as it names every such date and asks first.
 */
function LeftOverPointer({ item, left, canWrite }: { item: MonthItem; left: DueDateItem; canWrite: boolean }) {
  return (
    <div className="pb-2.5 lg:@min-[30rem]:pl-[6.5rem]">
      <Link
        to="/commitments/$id"
        params={{ id: item.commitment_id }}
        hash="due-dates"
        data-testid="left-over-pointer"
        className="flex min-h-11 items-center gap-2 rounded-xl border border-dashed border-status-overdue px-3 py-1.5 @max-[12rem]:px-2 text-label text-status-overdue hover:bg-status-overdue-bg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:min-h-8 lg:text-small"
      >
        <CalendarX2 aria-hidden className="size-3.5 shrink-0 @max-[12rem]:hidden" />
        <span className="min-w-0 flex-1">
          {left.left_over ? (
            'No longer in the schedule of this commitment. ' + (canWrite ? 'Not owed any more? Remove it on its page.' : 'Its page says more.')
          ) : (
            <>
              Not in the new schedule, which applies from <DateText value={left.left_over_from!} />. It can be removed from then.
            </>
          )}
        </span>
        <ChevronRight aria-hidden className="size-4 shrink-0 @max-[12rem]:hidden" />
      </Link>
    </div>
  )
}

/** The whole story of one occurrence, for the Details sheet: each fact the row's sub-line shortens, in full. */
export function OccurrenceFacts({ item: i, carriedInto }: { item: MonthItem; carriedInto?: string }) {
  const p = i.payment
  return (
    <div className="space-y-2 text-small">
      <p className="flex flex-wrap items-center gap-2">
        <StatusPill status={p.status} timing={p.timing} />
        {(p.pending_evidence_count ?? 0) > 0 && <PendingAtBank />}
        {i.deferral && <StatusBadge timing={null} status="deferred" label={'Planned for ' + i.deferral.planned_date} />}
        {provenanceOf(i) && <ProvenanceChips kind={provenanceOf(i)!} />}
        {(p.purged_evidence_count ?? 0) > 0 && p.evidence_purged_at && <PurgedEvidenceNote at={p.evidence_purged_at} />}
      </p>
      <p>
        Original due date <DateText value={i.due_date} />
        {carriedInto ? <>, in {monthLabel(i.month)}; carried into {monthLabel(carriedInto)}</> : null}. Amount <Amount amount={i.amount.amount} currency={i.amount.currency} />.
      </p>
      {p.override?.applied && (
        <>
          {/* What the payments show, then your change over it (ADR-0095 9): the override never hides the records behind it. */}
          <div data-testid="details-payments" className="space-y-1">
            <p className="font-semibold">What the payments show</p>
            <p className="flex flex-wrap items-center gap-2">
              <span>
                <Amount amount={p.paid_amount.amount} currency={p.paid_amount.currency} /> of <Amount amount={i.amount.amount} currency={i.amount.currency} /> paid
                {p.evidence_count === 0 ? ', no payment recorded' : ''}.
              </span>
              {p.bank_evidence_count > 0 && <ProvenanceChips kind="bank" />}
              {p.manual_evidence_count > 0 && <ProvenanceChips kind="manual" />}
            </p>
            {p.derived_status !== p.status && (
              <p className="flex flex-wrap items-center gap-2 text-muted-foreground">
                By the payments alone: <StatusPill status={p.derived_status} timing={p.timing} size="xs" />
              </p>
            )}
          </div>
          <div data-testid="details-override" className="space-y-1">
            <p className="flex flex-wrap items-center gap-2 font-semibold">
              Your change <ProvenanceChips kind="override" />
            </p>
            <p>
              Marked {p.override.status} by you: {p.override.reason}
            </p>
          </div>
        </>
      )}
      {p.timing === 'overdue' && p.grace_until && (
        <p>
          {p.within_grace ? (
            <>Overdue since the original due date; within documented grace until <DateText value={p.grace_until} />.</>
          ) : (
            <>Overdue; documented grace ended <DateText value={p.grace_until} />.</>
          )}
        </p>
      )}
      {p.timing === 'overdue' && !p.grace_until && p.leeway === 'unknown' && (
        <p data-testid="leeway-unknown">Overdue since the original due date. You recorded that you do not know whether any grace period applies; it is not assumed to be none.</p>
      )}
      {p.timing === 'overdue' && !p.grace_until && p.leeway === 'none' && <p data-testid="leeway-none">Overdue since the original due date. You recorded that no grace period applies.</p>}
      {p.timing === 'overdue' && !p.grace_until && p.leeway === 'deadline' && (
        <p data-testid="leeway-deadline-uncovered">Overdue since the original due date. The grace deadline you recorded does not cover this occurrence, so no grace is assumed.</p>
      )}
      {p.timing === 'not_recorded' && <p className="text-muted-foreground">Due before this commitment was created: not counted in the overdue or outstanding totals. You can still record a payment.</p>}
      {p.status === 'paid' && !isZeroAmount(p.shortfall_amount.amount) && (
        <p>
          Paid within the commitment's tolerance; <Amount amount={p.shortfall_amount.amount} currency={p.shortfall_amount.currency} /> short.
        </p>
      )}
      {(p.pending_evidence_count ?? 0) > 0 && p.pending_amount && (
        <p data-testid="details-pending">
          <Amount amount={p.pending_amount.amount} currency={p.pending_amount.currency} /> of it is still pending at the bank. It counts as paid; if the bank books another amount or drops it, Ledger asks you again.
        </p>
      )}
      {(p.purged_while_pending_count ?? 0) > 0 && <p className="text-muted-foreground">The bank had not booked a payment of this when its data was deleted here, so whether it did is not known.</p>}
      {p.status === 'partially_paid' && (
        <p>
          Paid <Amount amount={p.paid_amount.amount} currency={p.paid_amount.currency} />; outstanding <Amount amount={p.outstanding_amount.amount} currency={p.outstanding_amount.currency} />.
          {p.timing === 'overdue' ? ' The remainder is overdue.' : p.timing === 'due' ? ' The remainder is due today.' : ''}
        </p>
      )}
      {!isZeroAmount(p.overpaid_amount.amount) && (
        <p>
          Paid <Amount amount={p.overpaid_amount.amount} currency={p.overpaid_amount.currency} /> more than the amount due.
        </p>
      )}
      {p.unconverted_currencies.length > 0 && <p className="text-muted-foreground">Payments in {p.unconverted_currencies.join(', ')} are recorded but not counted: they are never converted.</p>}
    </div>
  )
}

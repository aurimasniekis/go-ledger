import { Fragment, useId, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { DropdownMenu, Popover } from 'radix-ui'
import { ChevronRight, Ellipsis, Info, Repeat, Sparkles, TriangleAlert } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Card, IconBox } from '@/components/card'
import { StatTile } from '@/components/stat-tile'
import { StatusPill } from '@/components/chips'
import { StatusBadge } from '@/components/status-badge'
import { Money } from '@/components/money'
import { Caveat, CAVEAT } from '@/components/caveat'
import { DisconnectedState, EmptyState, FailedState, LoadingState } from '@/components/state-panels'
import { Amount, DateText } from '@/components/formatted'
import { formatAmount } from '@/lib/format'
import { isNetworkError } from '@/lib/connection'
import { ProvenanceChips, PurgedEvidenceNote, isManual, provenanceOf } from './provenance'
import { ageLabel, isZeroAmount, monthLabel } from './month'
import { carriedText, dateBlock, filterCounts, FILTERS, groupedRows, groupOf, monthNameOf, monthRows, paidOf, tileCurrency, type Filter, type MonthRow } from './month-model'
import type { Money as MoneyT, MonthItem, MonthSummary, MonthTotals } from './types'
import type { PaymentMatch } from '@/features/matches/types'

export const OFFLINE_NOTE_ID = 'record-offline-note'
export const REFRESH_OFFLINE_ID = 'refresh-offline-note'

/**
 * How old fetched data may get before the view calls it stale. A placeholder:
 * the freshness thresholds are an unresolved product decision.
 */
export const STALE_AFTER_MS = 5 * 60 * 1000

/** What a row's button or ⋯ menu asks the page to open (a Sheet beside the row) or do. */
export type RowAction = 'record' | 'plan' | 'mark-paid' | 'undo-override' | 'organise' | 'details'

export interface MonthBoardProps {
  month: string
  /** The query state: pending (first load), error or success. A failed refetch keeps the last data. */
  status: 'pending' | 'error' | 'success'
  data?: MonthSummary
  error?: Error | null
  isFetching: boolean
  /** When the data was fetched (ms since epoch). */
  dataUpdatedAt: number
  now: number
  onRetry: () => void
  /** A row's action; trigger is the button the person used, where focus returns when the Sheet closes. */
  onAction: (action: RowAction, item: MonthItem, trigger: HTMLElement | null) => void
  /** The reporting currency (GET /me): the tiles show it when the month has it. */
  reporting?: string | null
  /** Whether the session may create commitments (commitments:write): the empty state then offers "New commitment". */
  canWriteCommitments?: boolean
  /** Whether the session may read organisation (organisation:read): the ⋯ menu then offers Organise. */
  canOrganise?: boolean
  /** True while the browser reports no network: nothing can be saved then, so every action is off. */
  offline?: boolean
  /** Suggestions waiting for review, by occurrence: their rows point to /matches (undefined when they could not load). */
  waiting?: ReadonlyMap<string, PaymentMatch[]>
  /** Narrows the listed occurrences (a bucket filter). The totals above always cover the whole month. */
  visible?: (item: MonthItem) => boolean
  /** Says what the filter is hiding, shown above the list. */
  filterNote?: (shown: number, total: number) => ReactNode
  filter: Filter
  onFilter: (f: Filter) => void
}

export function MonthBoard(p: MonthBoardProps) {
  const label = monthLabel(p.month)
  if (p.status === 'pending') return <LoadingState label={label} />
  if (!p.data) {
    return isNetworkError(p.error) ? (
      <DisconnectedState onRetry={p.onRetry}>No month has loaded yet, so there is nothing to show. Nothing was changed.</DisconnectedState>
    ) : (
      <FailedState title="Could not load this month" error={p.error} onRetry={p.onRetry}>
        Another month may still load.
      </FailedState>
    )
  }
  const data = p.data
  const carried = data.carried_in ?? []
  const empty = data.items.length === 0 && carried.length === 0
  const rows = monthRows(data.items, carried, p.visible)
  return (
    <div className="space-y-4">
      <Freshness {...p} data={data} />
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
          <Totals data={data} reporting={p.reporting} />
          {p.filterNote?.(rows.length, data.items.length + carried.length)}
          <Occurrences {...p} rows={rows} />
          <Caveat />
        </>
      )}
    </div>
  )
}

/**
 * Shown only when what is on screen may be out of date or cannot change: offline, a failed refresh, a stale fetch or
 * a refresh in flight. The normal case is said once, in the page description ("Statuses as of …").
 */
function Freshness(p: MonthBoardProps & { data: MonthSummary }) {
  const fetchedAge = ageLabel(p.dataUpdatedAt, p.now)
  const failedRefresh = p.status === 'error'
  const stale = !failedRefresh && p.now - p.dataUpdatedAt > STALE_AFTER_MS
  if (!p.offline && !failedRefresh && !stale && !p.isFetching) return null
  return (
    <section aria-label="Data freshness" className="space-y-1 rounded-card border border-border bg-surface px-4 py-3 text-small shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        {p.offline ? (
          <StatusBadge status="disconnected" label="Offline" />
        ) : failedRefresh ? (
          <StatusBadge status="error" label="Refresh failed" />
        ) : stale ? (
          <StatusBadge status="stale" label={'Stale, fetched ' + fetchedAge} />
        ) : null}
        {p.isFetching && <span role="status">Refreshing…</span>}
      </div>
      {failedRefresh && (
        <p role="alert">
          The latest refresh failed ({p.error?.message ?? 'request failed'}). You are looking at the last data received, fetched {fetchedAge}; it may be out of date.
        </p>
      )}
      {p.offline && (
        <>
          <p id={REFRESH_OFFLINE_ID} className="text-muted-foreground">
            You are offline: the data shown is what was last fetched, and Refresh is off.
          </p>
          <p id={OFFLINE_NOTE_ID} className="text-muted-foreground">
            Recording a payment, planning and marking paid are unavailable while you are offline: they could not be saved. They come back with the connection.
          </p>
        </>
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
    <section aria-labelledby="month-totals" className="space-y-4">
      <h2 id="month-totals" className="sr-only">
        Recorded commitments, {t.currency}
      </h2>
      {/* Two by two on a phone, four across from lg; one column when the text is large enough that two would not fit (10rem). */}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(10rem,100%),1fr))] gap-3 lg:grid-cols-4 lg:gap-4">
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
          sub={paidOf(data.items, t)}
        />
        <StatTile
          level={3}
          dot
          tone="upcoming"
          label="Still due"
          value={<span data-testid="tile-outstanding"><Money amount={t.outstanding.amount} currency={t.outstanding.currency} size="tile" /></span>}
          sub={
            <span data-testid="still-due-overdue">
              {hasAmount(t.overdue) ? 'includes ' + formatAmount(t.overdue.amount) + ' overdue' : 'nothing overdue'}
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

/** One currency: its split bar (paid, then still due with its overdue part) and what is planned this month. */
function CurrencyLine({ t, lead }: { t: MonthTotals; lead: boolean }) {
  const money = (m: MoneyT) => formatAmount(m.amount)
  return (
    <div data-testid={'currency-' + t.currency} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 py-3 text-small">
      <span className="w-10 shrink-0 font-semibold">{t.currency}</span>
      {lead ? (
        <SplitBar t={t} className="min-w-0 flex-1 basis-40" />
      ) : (
        <span className="min-w-0 flex-1 basis-48 text-muted-foreground">
          <span className="whitespace-nowrap">{money(t.due)} {t.currency} scheduled</span> · <span className="whitespace-nowrap">{money(t.paid)} paid</span> ·{' '}
          <span className="whitespace-nowrap">{money(t.outstanding)} still due</span>
          {hasAmount(t.overdue) && (
            <>
              , <span className="whitespace-nowrap">includes {money(t.overdue)} overdue</span>
            </>
          )}
        </span>
      )}
      {t.planned && (
        <span className="flex min-w-0 basis-full items-start gap-2 text-muted-foreground sm:basis-auto">
          <span data-testid={'plan-figures-' + t.currency} className="min-w-0">
            Planned this month{' '}
            <strong data-testid={'planned-' + t.currency} className="font-semibold whitespace-nowrap text-foreground">
              {money(t.planned)} {t.planned.currency}
            </strong>
            {/* The separators sit outside the no-wrap parts, so the line can break between them. */}
            {t.deferred_out && (
              <>
                {' · '}
                <span className="whitespace-nowrap">deferred out {money(t.deferred_out)}</span>
              </>
            )}
            {hasAmount(t.carried_in) && (
              <>
                {' · '}
                <span className="whitespace-nowrap">carried in {money(t.carried_in!)}</span>
              </>
            )}
            {hasAmount(t.adjustments) && (
              <>
                {' · '}
                <span className="whitespace-nowrap">fees {money(t.adjustments!)}</span>
              </>
            )}
          </span>
          <PlannedHelp t={t} />
        </span>
      )}
      {(hasAmount(t.overpaid) || t.unconverted_evidence_count > 0) && (
        <p className="basis-full text-label text-muted-foreground">
          {hasAmount(t.overpaid) && <>Includes {money(t.overpaid)} {t.currency} paid above the amounts due. </>}
          {t.unconverted_evidence_count > 0 && (
            <>
              {t.unconverted_evidence_count} {t.unconverted_evidence_count === 1 ? 'occurrence has' : 'occurrences have'} payments in another currency, which are not counted here.
            </>
          )}
        </p>
      )}
    </div>
  )
}

/**
 * Paid, then still due (its overdue part first), as one bar. The widths are geometry only (Number is used for nothing
 * else); the image's name and the tiles carry the server's figures as text, so nothing depends on seeing the bar.
 */
function SplitBar({ t, className }: { t: MonthTotals; className?: string }) {
  const w = (a: string) => Math.max(0, Math.abs(Number(a)) || 0)
  const paid = w(t.paid.amount)
  const due = w(t.outstanding.amount)
  const overdueShare = due > 0 ? Math.min(100, (w(t.overdue.amount) / due) * 100) : 0
  const name = t.currency + ': paid ' + formatAmount(t.paid.amount) + ', still due ' + formatAmount(t.outstanding.amount) + (hasAmount(t.overdue) ? ', of which ' + formatAmount(t.overdue.amount) + ' overdue' : '')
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
    <Popover.Root>
      <Popover.Trigger
        aria-label={'How Planned this month is worked out, ' + t.currency}
        className="-my-1 grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:size-6"
      >
        <Info aria-hidden className="size-3.5" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          className="z-50 w-80 max-w-[calc(100vw-24px)] space-y-2 rounded-xl border border-border bg-surface-raised p-4 text-small text-foreground shadow-card"
        >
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
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

function Occurrences(p: MonthBoardProps & { rows: MonthRow[] }) {
  const counts = filterCounts(p.rows)
  const groups = groupedRows(p.rows, p.filter)
  const current = FILTERS.find((f) => f.filter === p.filter)!
  return (
    <section aria-labelledby="month-occurrences" className="space-y-3">
      <h2 id="month-occurrences" className="sr-only">
        Occurrences
      </h2>
      <div role="group" aria-label="Show occurrences" data-testid="status-filters" className="flex flex-wrap gap-2">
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
      <Card className="overflow-hidden py-2">
        {groups.length === 0 ? (
          <p className="px-4 py-6 text-small text-muted-foreground sm:px-5">
            {p.rows.length === 0 ? 'No occurrences are shown with this filter.' : 'Nothing is ' + current.label.toLowerCase() + ' this month.'}
          </p>
        ) : (
          groups.map((g) => <GroupList key={g.group} {...p} label={g.label} rows={g.rows} />)
        )}
      </Card>
    </section>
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

/** A fact on a row's sub-line: its words (for the title) and how it renders (ISO dates as <time>, never broken). */
type Fact = { text: string; node: ReactNode }
const fact = (text: string): Fact => ({ text, node: text })
const dated = (before: string, iso: string): Fact => ({
  text: before + iso,
  node: (
    <>
      {before}
      <DateText value={iso} />
    </>
  ),
})

/** The facts after the date on a row's sub-line, shortest form; the Details sheet says each in full. */
function subFacts(i: MonthItem, carried: boolean): Fact[] {
  const p = i.payment
  const facts: Fact[] = []
  if (carried) {
    facts.push(fact('Carried in from ' + monthNameOf(i.month)))
  } else if (p.timing === 'not_recorded') {
    facts.push(fact('Due before this commitment was created'), fact('not counted in totals'))
  } else {
    facts.push(dated('Due ', i.due_date))
  }
  if (i.deferral) facts.push(dated('planned for ', i.deferral.planned_date))
  if (i.deferral?.missed) facts.push(fact('plan date passed'))
  if (p.status === 'partially_paid') {
    facts.push(fact('outstanding ' + formatAmount(p.outstanding_amount.amount) + ' ' + p.outstanding_amount.currency))
    if (p.timing === 'overdue') facts.push(fact('remainder overdue'))
    if (p.timing === 'due') facts.push(fact('remainder due today'))
  }
  if (p.timing === 'overdue') {
    if (p.grace_until) facts.push(dated(p.within_grace ? 'grace until ' : 'grace ended ', p.grace_until))
    else if (p.leeway === 'unknown') facts.push(fact('grace unknown'))
    else if (p.leeway === 'none') facts.push(fact('no grace'))
    else if (p.leeway === 'deadline') facts.push(fact('grace deadline does not cover it'))
  }
  if (p.status === 'paid' && !isZeroAmount(p.shortfall_amount.amount)) facts.push(fact(formatAmount(p.shortfall_amount.amount) + ' short, within tolerance'))
  if (!isZeroAmount(p.overpaid_amount.amount)) facts.push(fact(formatAmount(p.overpaid_amount.amount) + ' paid above the amount due'))
  if (p.unconverted_currencies.length > 0) facts.push(fact(p.unconverted_currencies.join(', ') + ' payments not counted'))
  if (p.override?.applied) facts.push(fact('marked ' + p.override.status + ': ' + p.override.reason))
  return facts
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
  const canPlan = !!i.deferral || (!settled && !isZeroAmount(pay.outstanding_amount.amount))
  const canMarkPaid = !settled && pay.evidence_count > 0 && !pay.override?.applied
  const facts = subFacts(i, row.carried)
  const trigger = () => document.getElementById(menuId)
  const due = name + ', due ' + i.due_date
  return (
    <li
      data-testid="occurrence-row"
      data-occurrence={i.id}
      data-carried={row.carried ? '' : undefined}
      data-group={group}
      className={cn('relative px-4 sm:px-5', isManual(provenance) && 'border-l-2 border-dashed border-l-manual pl-[14px] sm:pl-[18px]')}
    >
      {/* Wraps only when the text is very large (200 %): the amount column then moves under the name instead of off screen. */}
      <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 py-2 lg:flex-nowrap lg:gap-x-4 lg:py-2.5">
        <div aria-hidden className="w-9 shrink-0 text-center leading-tight">
          <div className="text-base font-semibold tabular-nums">{day}</div>
          <div className="text-label font-medium tracking-wide text-muted-foreground uppercase">{month}</div>
        </div>
        <IconBox
          icon={group === 'overdue' ? TriangleAlert : Repeat}
          size="md"
          className={cn('max-lg:hidden', group === 'overdue' ? 'bg-status-overdue-bg text-status-overdue' : 'bg-muted text-muted-foreground')}
        />
        <div className="min-w-0 flex-1 basis-12">
          <Link
            to="/commitments/$id"
            params={{ id: i.commitment_id }}
            className="block truncate rounded-sm text-small font-semibold max-[359px]:line-clamp-2 max-[359px]:whitespace-normal max-[359px]:break-words hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:text-base"
          >
            {name}
          </Link>
          {/* One line from sm; up to two on a phone, so the row stays within 72 px (S3) and still says the plan or the reason. */}
          <p className="line-clamp-2 text-label leading-4 text-muted-foreground lg:line-clamp-1 lg:text-small lg:leading-6" title={facts.map((f) => f.text).join(' · ')}>
            {(row.carried || pay.timing === 'not_recorded') && <span className="sr-only">Due {i.due_date}. </span>}
            {facts.map((f, n) => (
              <Fragment key={n}>
                {n > 0 && ' · '}
                {f.node}
              </Fragment>
            ))}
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
          </p>
        </div>
        <div className="ml-auto flex shrink-0 flex-col items-end gap-1 lg:flex-row-reverse lg:items-center lg:gap-4">
          <span className="text-right lg:w-36">
            {pay.status === 'partially_paid' ? (
              <span className="text-small font-semibold whitespace-nowrap tabular-nums lg:text-base">
                {formatAmount(pay.paid_amount.amount)} of <Money amount={i.amount.amount} currency={i.amount.currency} size="row" />
              </span>
            ) : (
              <Money amount={i.amount.amount} currency={i.amount.currency} size="row" className="text-small lg:text-base" />
            )}
          </span>
          <StatusPill status={pay.status} size="xs" className="lg:h-6 lg:px-2" />
        </div>
        <div className="hidden w-36 shrink-0 justify-end lg:flex">
          {!settled && (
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
        <DropdownMenu.Root>
          <DropdownMenu.Trigger
            id={menuId}
            aria-label={'Actions for ' + due}
            className="-mr-2 grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:size-8"
          >
            <Ellipsis aria-hidden className="size-4" />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="end" sideOffset={4} collisionPadding={8} className="z-50 min-w-52 rounded-xl border border-border bg-surface-raised p-1 text-small shadow-card">
              {!settled && (
                <DropdownMenu.Item className={MENU_ITEM} disabled={p.offline} onSelect={() => p.onAction('record', i, trigger())}>
                  Record payment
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
              {pay.override && (
                <DropdownMenu.Item className={MENU_ITEM} disabled={p.offline} onSelect={() => p.onAction('undo-override', i, trigger())}>
                  Undo override
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Item className={MENU_ITEM} asChild>
                <Link to="/matches" search={{ occurrence: i.id }}>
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
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
      {suggestions && suggestions.length > 0 && <SuggestionPointer item={i} suggestions={suggestions} />}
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
    <div className="pb-2.5 lg:pl-[6.5rem]">
      <Link
        to="/matches"
        search={{ occurrence: item.id }}
        data-testid="suggestion-waiting"
        className="flex min-h-11 items-center gap-2 rounded-xl border border-dashed border-status-upcoming px-3 py-1.5 text-label text-status-upcoming hover:bg-status-upcoming-bg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:min-h-8 lg:text-small"
      >
        <Sparkles aria-hidden className="size-3.5 shrink-0" />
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
        <ChevronRight aria-hidden className="size-4 shrink-0" />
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
        <StatusPill status={p.status} />
        {i.deferral && <StatusBadge status="deferred" label={'Planned for ' + i.deferral.planned_date} />}
        {provenanceOf(i) && <ProvenanceChips kind={provenanceOf(i)!} />}
        {(p.purged_evidence_count ?? 0) > 0 && p.evidence_purged_at && <PurgedEvidenceNote at={p.evidence_purged_at} />}
      </p>
      <p>
        Original due date <DateText value={i.due_date} />
        {carriedInto ? <>, in {monthLabel(i.month)}; carried into {monthLabel(carriedInto)}</> : null}. Amount <Amount amount={i.amount.amount} currency={i.amount.currency} />.
      </p>
      {p.override?.applied && (
        <p>
          Marked {p.override.status} by you: {p.override.reason}
        </p>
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

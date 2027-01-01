import { useState, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { DropdownMenu } from 'radix-ui'
import { ArrowDown, ArrowUp, Ellipsis, ListChecks, Plus } from 'lucide-react'
import { MenuContent } from '@/components/menu-content'
import { MenuRoot } from '@/components/menu-roots'
import { Button } from '@/components/ui/button'
import { Card, IconBox } from '@/components/card'
import { Chip, StatusPill } from '@/components/chips'
import { PendingAtBank } from '@/components/pending-at-bank'
import { DateText } from '@/components/formatted'
import { Money } from '@/components/money'
import { PageHeader } from '@/components/page-header'
import { Proposals } from './proposals'
import { QueryState } from '@/components/query-state'
import { SheetContent } from '@/components/sheet'
import { GuardedSheet } from '@/components/sheet-guard'
import { SideScroll } from '@/components/side-scroll'
import { EmptyState, LoadingState } from '@/components/state-panels'
import { useSaysMeUnread } from '@/components/me-unread'
import { holds, useMe } from '@/lib/auth'
import { DESKTOP, useMediaQuery } from '@/lib/media'
import { usePagedList } from '@/lib/paged'
import { cn } from '@/lib/utils'
import { useMonthSummary } from '@/features/month/api'
import type { MonthItem } from '@/features/month/types'
import { useLoadAll } from '@/features/organisation/api'
import { ORGANISE_LOSES, OrganisePanel } from '@/features/organisation/organise-panel'
import { useOrgFilters } from '@/features/organisation/org-filters'
import { CommitmentsSwitch } from '@/features/income/income-switch'
import { describeSchedule } from './form-model'
import { kindIcon } from './kind-icon'
import { DEFAULT_SORT, dueShown, isEnded, isUnpaid, nextDueBy, notStarted, showCounts, shown, SHOWS, sortCommitments, thisMonthBy, type Show, type Sort, type SortKey } from './list-model'
import { kindLabel, type ListedCommitment, type NextDue } from './types'

type Row = Pick<ListedCommitment, 'id' | 'name' | 'kind'> & Partial<Pick<ListedCommitment, 'amount' | 'schedule' | 'start_date' | 'end_date' | 'next_due'>>

/** What a row shows beside the definition: the occurrence facts the server generated (never a date computed here). */
interface Facts {
  today?: string
  /** Each listed commitment's next_due, as GET /commitments returned it (C-UI-S8-1). */
  next: Map<string, NextDue>
  month: Map<string, MonthItem>
  /** Whether this month's statuses have an answer yet; a row says "…" until they have, and "—" when the read failed. */
  monthState: 'pending' | 'error' | 'ok'
}

const MENU_ITEM = 'flex min-h-11 cursor-default items-center rounded-lg px-3 outline-none select-none data-[disabled]:opacity-50 data-[highlighted]:bg-muted lg:min-h-9'
const TH = 'px-3 py-2.5 text-label font-semibold tracking-wider text-muted-foreground uppercase'

/**
 * /commitments (spec v2 6.7, ADR-0102): every recorded commitment in one card. Desktop: a table with the name and kind
 * icon, kind, schedule sentence, next due, this month's status, amount and a ⋯ menu. Phone: the same as a feed. The
 * Active / Ended / All pills split exactly the list GET /commitments returned, by the server's reporting today, so their
 * counts add up to it. A commitment is the person's definition; payments and bank matches live on the monthly view.
 */
export function CommitmentsPage({ show = 'active' }: { show?: Show }) {
  const navigate = useNavigate()
  const desktop = useMediaQuery(DESKTOP)
  const orgFilters = useOrgFilters('commitments')
  const q = usePagedList<Row>(['commitments', 'organise'], '/api/v1/commitments', orgFilters.params)
  useLoadAll(q)
  const me = useMe()
  const grants = me.data?.grants
  const canWrite = holds(grants, 'commitments:write')
  const canOrganise = holds(grants, 'organisation:read')
  const today = me.data?.reporting?.today
  const summary = useMonthSummary(today?.slice(0, 7) ?? '', {}, !!today)
  const [organise, setOrganise] = useState<{ id: string; name: string; trigger: HTMLElement | null } | null>(null)
  const [sort, setSort] = useState<Sort>(DEFAULT_SORT)

  // GET /me answered without a reporting today (or failed): the split cannot be made, so every commitment is listed.
  // isFetched and not isError: asking again keeps that answer until the next one, instead of going back to loading.
  const noToday = !today && me.isFetched
  // The note about the reporting date says it, with its own Try again.
  useSaysMeUnread(noToday && !me.data && !!q.data)
  const facts: Facts = {
    today,
    next: nextDueBy(q.data),
    month: thisMonthBy(summary.data?.items),
    monthState: summary.data ? 'ok' : summary.isError || noToday ? 'error' : 'pending',
  }
  const all = q.data ?? []
  // This month's statuses, once known: an ended commitment that still owes is listed in Active too (C-UI-S8-3).
  const month = facts.monthState === 'ok' ? facts.month : undefined
  // Counts only once every page is in (a count of a part would not equal GET /commitments), once the server's reporting
  // today is known (C-UI-S8-2: without it nothing can be called ended, and "Ended 0" would state a guess as a fact) and
  // once this month's statuses have an answer (Active counts the ended ones that still owe, C-UI-S8-3).
  const complete = q.data !== undefined && !q.hasNextPage
  const counts = complete && today && facts.monthState !== 'pending' ? showCounts(all, today, month) : undefined
  // A failed list read (the first page, or a later one) shows its error and Try again; the counts then never come, so the
  // pills stop saying they are loading.
  const listFailed = q.data === undefined ? q.isError : q.isFetchNextPageError
  const endedCount = today ? all.filter((c) => isEnded(c, today)).length : 0
  const setShow = (s: Show) => void navigate({ to: '/commitments', search: s === 'active' ? {} : { show: s }, replace: true })
  const openOrganise = (r: Row, trigger: HTMLElement | null) => setOrganise({ id: r.id, name: r.name, trigger })

  return (
    <section aria-labelledby="commitments-title">
      <PageHeader
        titleId="commitments-title"
        title="Commitments"
        description="Recurring obligations you recorded. Their due dates come from each schedule; payments and bank matches are on the monthly view."
        actions={
          canWrite || holds(grants, 'income:read') ? (
            <>
              {holds(grants, 'income:read') && <CommitmentsSwitch on="out" />}
              {canWrite && (
                <Button asChild>
                  <Link to="/commitments/new">
                    <Plus aria-hidden className="size-4" />
                    New commitment
                  </Link>
                </Button>
              )}
            </>
          ) : undefined
        }
      />
      <div className="space-y-3">
        <Proposals grants={me.data?.grants ?? []} />
        <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
          <ShowPills show={noToday ? 'all' : show} counts={counts} busy={!counts && !noToday && !listFailed} onShow={setShow} />
          {orgFilters.control && <div className="min-w-0 lg:ml-auto">{orgFilters.control}</div>}
        </div>
        {counts && counts.endedOwing > 0 && (
          <p id="commitments-count-note" data-testid="commitments-count-note" className="text-small text-muted-foreground">
            Active includes {counts.endedOwing} ended {counts.endedOwing === 1 ? 'commitment that still owes' : 'commitments that still owe'} this month; Ended counts{' '}
            {counts.endedOwing === 1 ? 'it' : 'them'} too.
          </p>
        )}
        {orgFilters.active && (
          <p role="status" data-testid="commitments-filter-note" className="text-small text-muted-foreground">
            Showing only commitments with {orgFilters.describe}.
          </p>
        )}
        {noToday && q.data && (
          <p role="alert" data-testid="commitments-no-today" className="text-small">
            Could not load the server's reporting date, so Active and Ended cannot be told apart: every commitment is listed.
            {!me.data && (
              <>
                {' '}
                <Button type="button" variant="outline" size="sm" onClick={() => void me.refetch()}>
                  Try again
                </Button>
              </>
            )}
          </p>
        )}
        {facts.monthState === 'error' && q.data && (
          <p role="alert" data-testid="commitments-facts-failed" className="text-small">
            Could not load this month's statuses, so that column shows “—”. The commitments themselves are as the server holds them.
            {facts.monthState === 'error' && !noToday && show === 'active' && endedCount > 0 && ' Ended commitments that may still owe this month are listed only under Ended.'}
          </p>
        )}
        <QueryState query={q} label="commitments">
          {(items) => {
            // The split and the order wait for the reporting today and for this month's statuses (C-UI-S8-2, C-UI-S8-3).
            if (items.length > 0 && ((!today && !noToday) || facts.monthState === 'pending')) return <LoadingState label="the commitments' status" />
            const rows = sortCommitments(noToday ? items : shown(items, show, today, month), sort, facts.next, today, month)
            if (items.length === 0) {
              return (
                <EmptyState
                  id="commitments-empty"
                  level={2}
                  title={orgFilters.active ? 'No commitment matches the filter' : 'No commitments yet'}
                  action={
                    !orgFilters.active && canWrite ? (
                      <Button asChild>
                        <Link to="/commitments/new">New commitment</Link>
                      </Button>
                    ) : undefined
                  }
                >
                  {orgFilters.active
                    ? 'Choose another category or label, or clear the filter.'
                    : canWrite
                      ? 'Create your first commitment to see its due dates on the monthly view.'
                      : 'Commitments you record appear here.'}
                </EmptyState>
              )
            }
            return (
              <>
                {rows.length === 0 ? (
                  <EmptyState id="commitments-none-shown" level={2} icon={ListChecks} title={show === 'ended' ? 'No ended commitments' : 'No active commitments'}>
                    {show === 'ended' ? 'A commitment ends after the last day it applies. ' : 'Every commitment here has ended. '}
                    <button type="button" className="text-link underline underline-offset-4" onClick={() => setShow('all')}>
                      Show all {items.length}
                    </button>
                    .
                  </EmptyState>
                ) : desktop ? (
                  <CommitmentTable rows={rows} facts={facts} show={noToday ? 'all' : show} sort={sort} onSort={setSort} canOrganise={canOrganise} canWrite={canWrite} onOrganise={openOrganise} />
                ) : (
                  <CommitmentFeed rows={rows} facts={facts} canOrganise={canOrganise} canWrite={canWrite} onOrganise={openOrganise} />
                )}
                {q.hasNextPage && (
                  <p role="status" className="text-small text-muted-foreground">
                    {q.isFetchNextPageError ? 'Could not load every commitment; the counts wait until they are all in.' : 'Loading the rest of the commitments…'}
                  </p>
                )}
                {q.isFetchNextPageError && (
                  <Button variant="outline" onClick={() => void q.fetchNextPage()}>
                    Try again
                  </Button>
                )}
              </>
            )
          }}
        </QueryState>
      </div>
      <GuardedSheet open={organise !== null} onClose={() => setOrganise(null)} losing={ORGANISE_LOSES}>
        {organise && (
          <SheetContent
            title={'Organise ' + organise.name}
            description="Category, labels and buckets are your own grouping. They never change amounts or due dates."
            focusInstead={() => {
              if (organise.trigger?.isConnected) {
                organise.trigger.focus()
                return true
              }
              return false
            }}
          >
            <OrganisePanel objectType="commitment" objectId={organise.id} subject={organise.name} canWrite={holds(grants, 'organisation:write')} />
          </SheetContent>
        )}
      </GuardedSheet>
    </section>
  )
}

/** Active / Ended / All with counts (spec v2 6.7); one row that scrolls sideways on a phone, never shrinking. */
function ShowPills({ show, counts, busy, onShow }: { show: Show; counts?: Record<Show, number> & { endedOwing: number }; busy: boolean; onShow: (s: Show) => void }) {
  return (
    <div
      role="group"
      aria-label="Show commitments"
      aria-busy={busy || undefined}
      data-testid="commitment-pills"
      className="flex min-w-0 gap-2 max-sm:-mx-4 max-sm:overflow-x-auto max-sm:px-4 max-sm:[scrollbar-width:none] sm:flex-wrap"
    >
      {SHOWS.map((s) => {
        const on = s.key === show
        return (
          <button
            key={s.key}
            type="button"
            aria-pressed={on}
            aria-describedby={s.key === 'active' && counts && counts.endedOwing > 0 ? 'commitments-count-note' : undefined}
            data-pill={s.key}
            onClick={() => onShow(s.key)}
            className={cn(
              'inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-small font-semibold whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:h-9',
              on ? 'border-transparent bg-primary text-primary-foreground' : 'border-border bg-surface text-foreground hover:bg-muted',
            )}
          >
            {s.label}
            {counts ? (
              <>
                {' '}
                <span className="tabular-nums" data-count>
                  {counts[s.key]}
                </span>
              </>
            ) : (
              // Loading: a placeholder, never a number (C-UI-S8-2).
              busy && <span aria-hidden data-count-pending className="inline-block h-2.5 w-4 animate-pulse rounded-full bg-current opacity-25 motion-reduce:animate-none" />
            )}
          </button>
        )
      })}
    </div>
  )
}

interface ListProps {
  rows: Row[]
  facts: Facts
  canOrganise: boolean
  canWrite: boolean
  onOrganise: (r: Row, trigger: HTMLElement | null) => void
}

const Dash = ({ label }: { label: string }) => (
  <span className="text-muted-foreground">
    <span aria-hidden>—</span>
    <span className="sr-only">{label}</span>
  </span>
)

/** The row's due date (`dueShown`): this month's occurrence when it is past due or an ended commitment still owes it. */
function shownDue(r: Row, facts: Facts) {
  return dueShown(r, facts.today, facts.next, facts.monthState === 'ok' ? facts.month : undefined)
}

/**
 * The date column: an occurrence past due this month shows its own due date (C-UI-S8-3), never the next future one;
 * otherwise the server's next_due (C-UI-S8-1): the next occurrence still owed, due today or later, however far ahead.
 */
function NextDue({ r, facts }: { r: Row; facts: Facts }) {
  const d = shownDue(r, facts)
  if (d?.pastDue) {
    return (
      <span className="whitespace-nowrap text-status-overdue" data-past-due>
        <span className="sr-only">Overdue, due </span>
        <DateText value={d.item.due_date} />
      </span>
    )
  }
  if (isEnded(r, facts.today)) {
    if (d) return <Day value={d.item.due_date} />
    if (facts.monthState === 'pending') return <span className="text-muted-foreground">…</span>
    return <Dash label={facts.monthState === 'error' ? 'Not loaded' : 'None, it has ended'} />
  }
  if (d) return <Day value={d.item.due_date} />
  return <span className="text-muted-foreground">Nothing more due</span>
}

/** A date that never breaks at its hyphens. */
const Day = ({ value }: { value: string }) => (
  <span className="whitespace-nowrap">
    <DateText value={value} />
  </span>
)

/**
 * This month's status, from the month summary, and "Starts" or "Ended" from the definition's own dates. An ended
 * commitment whose occurrence this month is still owed shows that occurrence's pill, with "Ended <date>" under it: an
 * unpaid obligation is never hidden behind "Ended" (C-UI-S8-2). "Ended <date>" alone means nothing is owed this month.
 */
function MonthStatus({ r, facts, size = 'sm', align = 'start' }: { r: Row; facts: Facts; size?: 'xs' | 'sm'; align?: 'start' | 'end' }) {
  // The feed's chips may wrap inside (a phone at 200 % text) instead of running past the row; at 100 % they are 20 px tall.
  // In the table (a card narrower than 40rem, 200 % text) the chip may wrap, so the table's columns fit the card.
  // The status pill wraps too (a partly paid "Partly paid, overdue" in a narrow column), with its icon kept beside the words.
  const pill = size === 'xs' ? 'h-auto min-h-5 rounded-[0.625rem] px-1.5 whitespace-normal' : '@max-[40rem]:h-auto @max-[40rem]:whitespace-normal'
  const chip = size === 'xs' ? pill + ' flex-wrap' : pill
  const ended = isEnded(r, facts.today)
  const m = facts.month.get(r.id)
  let main: ReactNode
  if (facts.monthState === 'pending') main = <span className="text-muted-foreground">…</span>
  else if (facts.monthState === 'error') main = <Dash label="Not loaded" />
  else if (ended && !isUnpaid(m)) {
    return (
      <Chip className={chip}>
        Ended <DateText value={r.end_date!} />
      </Chip>
    )
  } else if (m) {
    main = <StatusPill status={m.payment.status} timing={m.payment.timing} size={size} className={pill} />
    if ((m.payment.pending_evidence_count ?? 0) > 0)
      main = (
        <span className={cn('flex min-w-0 flex-col gap-0.5', align === 'end' ? 'items-end' : 'items-start')}>
          {main}
          <PendingAtBank />
        </span>
      )
  }
  else if (notStarted(r, facts.today)) {
    main = (
      <Chip className={chip}>
        Starts <DateText value={r.start_date!} />
      </Chip>
    )
  } else main = <Chip className={chip}>None this month</Chip>
  if (!ended) return main
  return (
    <span className={cn('flex min-w-0 flex-col gap-0.5', align === 'end' ? 'items-end' : 'items-start')}>
      {main}
      <span className="text-label whitespace-nowrap text-muted-foreground" data-testid="ended-secondary">
        Ended <DateText value={r.end_date!} />
      </span>
    </span>
  )
}

function RowMenu({ r, canOrganise, canWrite, onOrganise }: { r: Row } & Pick<ListProps, 'canOrganise' | 'canWrite' | 'onOrganise'>) {
  const id = 'commitment-menu-' + r.id
  return (
    <MenuRoot>
      <DropdownMenu.Trigger
        id={id}
        aria-label={'Actions for ' + r.name}
        // In a feed row narrower than 17rem (a phone at 200 % text) the target keeps its 44 px (it holds an icon only), so
        // the name beside it keeps its words whole.
        className="grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:size-8 @max-[17rem]:size-[44px]"
      >
        <Ellipsis aria-hidden className="size-4" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <MenuContent>
          <DropdownMenu.Item className={MENU_ITEM} asChild>
            <Link to="/commitments/$id" params={{ id: r.id }}>
              {canWrite ? 'Edit' : 'View'}
            </Link>
          </DropdownMenu.Item>
          <DropdownMenu.Item className={MENU_ITEM} asChild>
            <Link to="/month">Monthly view</Link>
          </DropdownMenu.Item>
          {canOrganise && (
            <DropdownMenu.Item className={MENU_ITEM} onSelect={() => onOrganise(r, document.getElementById(id))}>
              Organise
            </DropdownMenu.Item>
          )}
        </MenuContent>
      </DropdownMenu.Portal>
    </MenuRoot>
  )
}

function NameLink({ r, wrap = false, className }: { r: Row; wrap?: boolean; className?: string }) {
  return (
    <Link
      to="/commitments/$id"
      params={{ id: r.id }}
      className={cn(
        'block rounded-sm font-semibold hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        // Wrapped names break between words; a word longer than the line still breaks rather than overflow. Below 17rem
        // (a phone at 200 % text) the whole name shows, unclamped.
        wrap ? 'line-clamp-2 break-words @max-[17rem]/row:line-clamp-none' : 'truncate',
        className,
      )}
    >
      {r.name}
    </Link>
  )
}

const SORT_WORDS: Record<SortKey, Record<Sort['dir'], string>> = {
  next: { asc: 'overdue first, then by next due date, soonest first', desc: 'overdue first, then by next due date, latest first' },
  name: { asc: 'by name, A to Z', desc: 'by name, Z to A' },
}

/** A sortable column header (spec v2 2.4 DataTable): the button sorts, `aria-sort` says how the column is sorted now. */
function SortHeader({ k, label, sort, onSort, className }: { k: SortKey; label: string; sort: Sort; onSort: (s: Sort) => void; className?: string }) {
  const on = sort.key === k
  const Arrow = sort.dir === 'asc' ? ArrowUp : ArrowDown
  return (
    <th scope="col" aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined} className={className}>
      <button
        type="button"
        data-sort={k}
        onClick={() => onSort({ key: k, dir: on && sort.dir === 'asc' ? 'desc' : 'asc' })}
        className={cn(
          '-mx-1 inline-flex items-center gap-1 rounded-sm px-1 tracking-wider uppercase hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
          on && 'text-foreground',
        )}
      >
        {label}
        {on ? <Arrow aria-hidden className="size-3.5" /> : <span aria-hidden className="size-3.5" />}
      </button>
    </th>
  )
}

/**
 * The desktop table (spec v2 6.7), 52 px rows, ordered by next due unless a header says otherwise. Columns follow the
 * card's own width (container queries): below 60rem the kind and below 56rem the schedule move under the name, so the
 * name keeps its room at 1024 px.
 */
function CommitmentTable({ rows, facts, show, sort, onSort, ...menu }: ListProps & { show: Show; sort: Sort; onSort: (s: Sort) => void }) {
  return (
    <div className="@container">
      <Card className="overflow-hidden">
        <SideScroll label="Commitments" cue="Scroll sideways for every column" className="focus-visible:-outline-offset-2" cueClassName="px-4 pb-2">
          <table className="w-full @min-[40rem]:table-fixed text-left text-small" data-testid="commitments-table">
            <caption className="sr-only">
              Commitments, {SHOWS.find((s) => s.key === show)!.label.toLowerCase()}, {SORT_WORDS[sort.key][sort.dir]}
            </caption>
            <thead className="border-b border-border">
              <tr>
                <SortHeader k="name" label="Name" sort={sort} onSort={onSort} className={cn(TH, 'pl-4')} />
                <th scope="col" className={cn(TH, 'hidden w-36 @min-[60rem]:table-cell')}>
                  Kind
                </th>
                <th scope="col" className={cn(TH, 'hidden w-52 @min-[56rem]:table-cell')}>
                  Schedule
                </th>
                <SortHeader k="next" label="Next due" sort={sort} onSort={onSort} className={cn(TH, '@min-[40rem]:w-44')} />
                <th scope="col" className={cn(TH, '@min-[40rem]:w-44')}>
                  This month
                </th>
                <th scope="col" className={cn(TH, '@min-[40rem]:w-36 text-right')}>
                  Amount
                </th>
                <th scope="col" className="@min-[40rem]:w-14 pr-4">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((r) => (
                <tr key={r.id} data-commitment={r.id} className="h-13 align-middle hover:bg-muted/40">
                  <td className="py-2 pr-3 pl-4 @max-[40rem]:min-w-[11.5rem]">
                    <span className="flex min-w-0 items-center gap-3">
                      <IconBox icon={kindIcon(r.kind)} className="bg-muted text-muted-foreground" />
                      <span className="min-w-0">
                        <NameLink r={r} className="@max-[40rem]:break-words @max-[40rem]:whitespace-normal" />
                        <SubFacts r={r} />
                      </span>
                    </span>
                  </td>
                  <td className="hidden truncate px-3 py-2 text-muted-foreground @min-[60rem]:table-cell">{kindLabel(r.kind)}</td>
                  <td className="hidden px-3 py-2 text-muted-foreground @min-[56rem]:table-cell">{r.schedule ? describeSchedule(r.schedule) : '—'}</td>
                  <td className="px-3 py-2">
                    <NextDue r={r} facts={facts} />
                  </td>
                  <td className="px-3 py-2">
                    <span className="flex min-w-0">
                      <MonthStatus r={r} facts={facts} />
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right">{r.amount ? <Money amount={r.amount.amount} currency={r.amount.currency} /> : '—'}</td>
                  <td className="py-2 pr-4 pl-1 text-right">
                    <span className="flex justify-end">
                      <RowMenu r={r} {...menu} />
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </SideScroll>
      </Card>
    </div>
  )
}

/** The kind and schedule under the name, shown only where their own columns are hidden (container width). */
function SubFacts({ r }: { r: Row }) {
  const parts: { text: ReactNode; className: string }[] = [{ text: kindLabel(r.kind), className: '@min-[60rem]:hidden' }]
  if (r.schedule) parts.push({ text: describeSchedule(r.schedule), className: '@min-[56rem]:hidden' })
  return (
    <span className="block truncate text-label text-muted-foreground @max-[40rem]:break-words @max-[40rem]:whitespace-normal @min-[60rem]:hidden">
      {parts.map((p, i) => (
        <span key={i} className={p.className}>
          {i > 0 && <span aria-hidden> · </span>}
          {p.text}
        </span>
      ))}
    </span>
  )
}

/**
 * The phone feed (spec v2 2.4 DataTable below lg). Each row is its own container: the first line holds the name and the
 * amount, the second the schedule and next due (each on its own line) and this month's pill; the ⋯ sits at the end of
 * the first line. Both lines wrap rather than squeeze: when the text cannot keep about 6-7rem beside the amount or the
 * pill (at 200 % text, or a very narrow screen), the amount or pill moves under it, so no name ever collapses and no
 * text runs under the figures. The kind icon shows only where the row is at least 20rem wide.
 */
function CommitmentFeed({ rows, facts, ...menu }: ListProps) {
  return (
    <Card className="overflow-hidden py-1">
      <ul aria-label="Commitments" className="divide-y divide-border" data-testid="commitments-feed">
        {rows.map((r) => {
          const ended = isEnded(r, facts.today)
          const due = shownDue(r, facts)
          // "Due" for an occurrence this month that is past due or that an ended commitment still owes; "Next" otherwise.
          const prefix = due && (due.pastDue || ended) ? 'Due ' : due ? 'Next ' : ''
          return (
            <li key={r.id} data-commitment={r.id} className="@container/row">
              <div className="flex items-start gap-3 py-2.5 pr-2 pl-4">
                <IconBox icon={kindIcon(r.kind)} className="mt-0.5 hidden bg-muted text-muted-foreground @min-[20rem]:grid" />
                <div className="min-w-0 flex-1">
                  {/* In a row under 14rem (large text on a phone) the menu stays beside the name, and the amount has the whole
                      line under them, the menu's room too. */}
                  <div className="flex items-center gap-1 @max-[14rem]/row:grid @max-[14rem]/row:grid-cols-[minmax(0,1fr)_auto]">
                    {/* The room beside the menu, which the amount fits (Money, `fit`). */}
                    <div className="@container flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 @max-[14rem]/row:contents">
                      <NameLink r={r} wrap className="min-w-0 flex-[1_1_6rem] text-small" />
                      {r.amount && (
                        <span className="ml-auto max-w-full shrink-0 text-right @max-[14rem]/row:@container @max-[14rem]/row:col-span-2 @max-[14rem]/row:row-start-2 @max-[14rem]/row:ml-0 @max-[14rem]/row:text-left" data-part="amount">
                          <Money amount={r.amount.amount} currency={r.amount.currency} className="text-small" fit />
                        </span>
                      )}
                    </div>
                    <span className="-my-2.5 flex shrink-0 @max-[14rem]/row:col-start-2 @max-[14rem]/row:row-start-1">
                      <RowMenu r={r} {...menu} />
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-start gap-x-3 gap-y-1 @min-[20rem]:pr-12">
                    <div className="min-w-0 flex-[1_1_7rem] text-label text-muted-foreground" data-part="meta">
                      <p>{r.schedule ? describeSchedule(r.schedule) : kindLabel(r.kind)}</p>
                      {(!ended || due) && (
                        <p>
                          {prefix}
                          <NextDue r={r} facts={facts} />
                        </p>
                      )}
                    </div>
                    <span className="ml-auto flex max-w-full min-w-0 justify-end" data-part="status">
                      <MonthStatus r={r} facts={facts} size="xs" align="end" />
                    </span>
                  </div>
                </div>
              </div>
            </li>
          )
        })}
      </ul>
    </Card>
  )
}

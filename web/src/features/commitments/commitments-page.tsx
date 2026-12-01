import { useState, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { DropdownMenu } from 'radix-ui'
import { Ellipsis, ListChecks, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, IconBox } from '@/components/card'
import { Chip, StatusPill } from '@/components/chips'
import { DateText } from '@/components/formatted'
import { Money } from '@/components/money'
import { PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { Sheet, SheetContent } from '@/components/sheet'
import { EmptyState } from '@/components/state-panels'
import { holds, useMe } from '@/lib/auth'
import { DESKTOP, useMediaQuery } from '@/lib/media'
import { usePagedList } from '@/lib/paged'
import { cn } from '@/lib/utils'
import { useMonthSummary } from '@/features/month/api'
import type { MonthItem } from '@/features/month/types'
import { endOfNextMonth } from '@/features/home/home-model'
import { useLoadAll } from '@/features/organisation/api'
import { OrganisePanel } from '@/features/organisation/organise-panel'
import { useOrgFilters } from '@/features/organisation/org-filters'
import { useAllDueRange } from './api'
import { describeSchedule } from './form-model'
import { kindIcon } from './kind-icon'
import { isEnded, nextDueBy, notStarted, showCounts, shown, SHOWS, thisMonthBy, type Show } from './list-model'
import { kindLabel, type Commitment } from './types'

type Row = Pick<Commitment, 'id' | 'name' | 'kind'> & Partial<Pick<Commitment, 'amount' | 'schedule' | 'start_date' | 'end_date'>>

/** What a row shows beside the definition: the occurrence facts the server generated (never a date computed here). */
interface Facts {
  today?: string
  /** The end of the "Next due" range (Home's window: today to the end of next month). */
  through?: string
  next: Map<string, MonthItem>
  month: Map<string, MonthItem>
  /** Whether each read has an answer yet; a row says "…" until it has, and "—" when it failed. */
  nextState: 'pending' | 'error' | 'ok'
  monthState: 'pending' | 'error' | 'ok'
}

const MENU_ITEM = 'flex min-h-11 cursor-default items-center rounded-lg px-3 outline-none select-none data-[disabled]:opacity-50 data-[highlighted]:bg-muted lg:min-h-9'
const TH = 'px-3 py-2.5 text-label font-semibold tracking-wider text-muted-foreground uppercase'

/**
 * /commitments (spec v2 6.7, ADR-0100): every recorded commitment in one card. Desktop: a table with the name and kind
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
  const through = today ? endOfNextMonth(today) : undefined
  const summary = useMonthSummary(today?.slice(0, 7) ?? '', {}, !!today)
  const range = useAllDueRange(today, through)
  const [organise, setOrganise] = useState<{ id: string; name: string; trigger: HTMLElement | null } | null>(null)

  const facts: Facts = {
    today,
    through,
    next: nextDueBy(range.data),
    month: thisMonthBy(summary.data?.items),
    nextState: range.data ? 'ok' : range.isError || (me.data && !today) ? 'error' : 'pending',
    monthState: summary.data ? 'ok' : summary.isError || (me.data && !today) ? 'error' : 'pending',
  }
  const all = q.data ?? []
  // Counts only once every page is in: a count of a part would not equal GET /commitments.
  const complete = q.data !== undefined && !q.hasNextPage
  const counts = complete ? showCounts(all, today) : undefined
  const setShow = (s: Show) => void navigate({ to: '/commitments', search: s === 'active' ? {} : { show: s }, replace: true })
  const openOrganise = (r: Row, trigger: HTMLElement | null) => setOrganise({ id: r.id, name: r.name, trigger })

  return (
    <section aria-labelledby="commitments-title">
      <PageHeader
        titleId="commitments-title"
        title="Commitments"
        description="Recurring obligations you recorded. Their due dates come from each schedule; payments and bank matches are on the monthly view."
        actions={
          canWrite ? (
            <Button asChild>
              <Link to="/commitments/new">
                <Plus aria-hidden className="size-4" />
                New commitment
              </Link>
            </Button>
          ) : undefined
        }
      />
      <div className="space-y-3">
        <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
          <ShowPills show={show} counts={counts} onShow={setShow} />
          {orgFilters.control && <div className="min-w-0 lg:ml-auto">{orgFilters.control}</div>}
        </div>
        {orgFilters.active && (
          <p role="status" data-testid="commitments-filter-note" className="text-small text-muted-foreground">
            Showing only commitments with {orgFilters.describe}.
          </p>
        )}
        {(facts.monthState === 'error' || facts.nextState === 'error') && q.data && (
          <p role="alert" data-testid="commitments-facts-failed" className="text-small">
            Could not load {facts.monthState === 'error' && facts.nextState === 'error' ? "this month's statuses or the next due dates" : facts.monthState === 'error' ? "this month's statuses" : 'the next due dates'}, so those columns show “—”. The commitments themselves are as the server holds them.
          </p>
        )}
        <QueryState query={q} label="commitments">
          {(items) => {
            const rows = shown(items, show, today)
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
                  <CommitmentTable rows={rows} facts={facts} show={show} canOrganise={canOrganise} canWrite={canWrite} onOrganise={openOrganise} />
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
      <Sheet open={organise !== null} onOpenChange={(o) => !o && setOrganise(null)}>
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
      </Sheet>
    </section>
  )
}

/** Active / Ended / All with counts (spec v2 6.7); one row that scrolls sideways on a phone, never shrinking. */
function ShowPills({ show, counts, onShow }: { show: Show; counts?: Record<Show, number>; onShow: (s: Show) => void }) {
  return (
    <div
      role="group"
      aria-label="Show commitments"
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
            data-pill={s.key}
            onClick={() => onShow(s.key)}
            className={cn(
              'inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-small font-semibold whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:h-9',
              on ? 'border-transparent bg-primary text-primary-foreground' : 'border-border bg-surface text-foreground hover:bg-muted',
            )}
          >
            {s.label}
            {counts && (
              <>
                {' '}
                <span className="tabular-nums" data-count>
                  {counts[s.key]}
                </span>
              </>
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

/** The next due date: the server's next occurrence that is not yet due or due today, in Home's window. */
function NextDue({ r, facts }: { r: Row; facts: Facts }) {
  if (isEnded(r, facts.today)) return <Dash label="None, it has ended" />
  if (facts.nextState === 'pending') return <span className="text-muted-foreground">…</span>
  if (facts.nextState === 'error') return <Dash label="Not loaded" />
  const n = facts.next.get(r.id)
  if (n) return <DateText value={n.due_date} />
  return (
    <span className="text-muted-foreground">
      Not before{' '}
      <span className="whitespace-nowrap">
        <DateText value={facts.through!} />
      </span>
    </span>
  )
}

/** This month's status, from the month summary; "Ended" or "Starts" from the definition's own dates. */
function MonthStatus({ r, facts, size = 'sm' }: { r: Row; facts: Facts; size?: 'xs' | 'sm' }) {
  if (isEnded(r, facts.today)) {
    return (
      <Chip className={size === 'xs' ? 'h-5 px-1.5' : undefined}>
        Ended <DateText value={r.end_date!} />
      </Chip>
    )
  }
  if (facts.monthState === 'pending') return <span className="text-muted-foreground">…</span>
  if (facts.monthState === 'error') return <Dash label="Not loaded" />
  const m = facts.month.get(r.id)
  if (m) return <StatusPill status={m.payment.status} size={size} />
  if (notStarted(r, facts.today)) {
    return (
      <Chip className={size === 'xs' ? 'h-5 px-1.5' : undefined}>
        Starts <DateText value={r.start_date!} />
      </Chip>
    )
  }
  return <Chip className={size === 'xs' ? 'h-5 px-1.5' : undefined}>None this month</Chip>
}

function RowMenu({ r, canOrganise, canWrite, onOrganise }: { r: Row } & Pick<ListProps, 'canOrganise' | 'canWrite' | 'onOrganise'>) {
  const id = 'commitment-menu-' + r.id
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        id={id}
        aria-label={'Actions for ' + r.name}
        className="grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:size-8"
      >
        <Ellipsis aria-hidden className="size-4" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} collisionPadding={8} className="z-50 min-w-52 rounded-xl border border-border bg-surface-raised p-1 text-small shadow-card">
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
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

function NameLink({ r, className }: { r: Row; className?: string }) {
  return (
    <Link
      to="/commitments/$id"
      params={{ id: r.id }}
      className={cn('block truncate rounded-sm font-semibold hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring', className)}
    >
      {r.name}
    </Link>
  )
}

/**
 * The desktop table (spec v2 6.7), 52 px rows. Columns follow the card's own width (container queries): below 60rem the
 * kind and below 44rem the schedule move under the name, so the name keeps its room at 1024 px.
 */
function CommitmentTable({ rows, facts, show, ...menu }: ListProps & { show: Show }) {
  return (
    <div className="@container">
      <Card className="overflow-hidden">
        <table className="w-full table-fixed text-left text-small" data-testid="commitments-table">
          <caption className="sr-only">Commitments, {SHOWS.find((s) => s.key === show)!.label.toLowerCase()}, in the order they were recorded</caption>
          <thead className="border-b border-border">
            <tr>
              <th scope="col" className={cn(TH, 'pl-4')}>
                Name
              </th>
              <th scope="col" className={cn(TH, 'hidden w-36 @min-[60rem]:table-cell')}>
                Kind
              </th>
              <th scope="col" className={cn(TH, 'hidden w-52 @min-[44rem]:table-cell')}>
                Schedule
              </th>
              <th scope="col" className={cn(TH, 'w-32')}>
                Next due
              </th>
              <th scope="col" className={cn(TH, 'w-40')}>
                This month
              </th>
              <th scope="col" className={cn(TH, 'w-36 text-right')}>
                Amount
              </th>
              <th scope="col" className="w-14 pr-4">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((r) => (
              <tr key={r.id} data-commitment={r.id} className="h-13 align-middle hover:bg-muted/40">
                <td className="py-2 pr-3 pl-4">
                  <span className="flex min-w-0 items-center gap-3">
                    <IconBox icon={kindIcon(r.kind)} className="bg-muted text-muted-foreground" />
                    <span className="min-w-0">
                      <NameLink r={r} />
                      <SubFacts r={r} />
                    </span>
                  </span>
                </td>
                <td className="hidden truncate px-3 py-2 text-muted-foreground @min-[60rem]:table-cell">{kindLabel(r.kind)}</td>
                <td className="hidden px-3 py-2 text-muted-foreground @min-[44rem]:table-cell">{r.schedule ? describeSchedule(r.schedule) : '—'}</td>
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
      </Card>
    </div>
  )
}

/** The kind and schedule under the name, shown only where their own columns are hidden (container width). */
function SubFacts({ r }: { r: Row }) {
  const parts: { text: ReactNode; className: string }[] = [{ text: kindLabel(r.kind), className: '@min-[60rem]:hidden' }]
  if (r.schedule) parts.push({ text: describeSchedule(r.schedule), className: '@min-[44rem]:hidden' })
  return (
    <span className="block truncate text-label text-muted-foreground @min-[60rem]:hidden">
      {parts.map((p, i) => (
        <span key={i} className={p.className}>
          {i > 0 && <span aria-hidden> · </span>}
          {p.text}
        </span>
      ))}
    </span>
  )
}

/** The phone feed (spec v2 2.4 DataTable below lg): icon · name · schedule and next due · amount and this month's pill · ⋯. */
function CommitmentFeed({ rows, facts, ...menu }: ListProps) {
  return (
    <Card className="overflow-hidden py-1">
      <ul aria-label="Commitments" className="divide-y divide-border" data-testid="commitments-feed">
        {rows.map((r) => (
          <li key={r.id} data-commitment={r.id} className="flex min-h-16 items-center gap-3 py-2 pr-2 pl-4">
            {/* Below 360 px the name needs the room more than the icon does (the kind is in the schedule line's place there too). */}
            <IconBox icon={kindIcon(r.kind)} className="bg-muted text-muted-foreground max-[359px]:hidden" />
            <div className="min-w-0 flex-1">
              <NameLink r={r} className="text-small max-[359px]:line-clamp-2 max-[359px]:whitespace-normal max-[359px]:break-words" />
              <p className="text-label text-muted-foreground">
                {r.schedule ? describeSchedule(r.schedule) : kindLabel(r.kind)}
                {!isEnded(r, facts.today) && (
                  <>
                    <span className="whitespace-nowrap">
                      <span aria-hidden> · </span>
                      {facts.next.get(r.id) ? 'Next ' : ''}
                      <NextDue r={r} facts={facts} />
                    </span>
                  </>
                )}
              </p>
            </div>
            <div className="flex max-w-28 shrink-0 flex-col items-end gap-1 text-right">
              {r.amount && <Money amount={r.amount.amount} currency={r.amount.currency} className="text-small" />}
              <MonthStatus r={r} facts={facts} size="xs" />
            </div>
            <RowMenu r={r} {...menu} />
          </li>
        ))}
      </ul>
    </Card>
  )
}

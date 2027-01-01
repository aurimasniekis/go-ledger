import { useId, type ComponentType, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import type { UseQueryResult } from '@tanstack/react-query'
import { DropdownMenu } from 'radix-ui'
import { CalendarClock, ChevronRight, Ellipsis, TriangleAlert } from 'lucide-react'
import { MenuContent } from '@/components/menu-content'
import { MenuRoot } from '@/components/menu-roots'
import { cn } from '@/lib/utils'
import { Section, cardLinkClass } from '@/components/card'
import { Money } from '@/components/money'
import { Caveat } from '@/components/caveat'
import { StatusPill } from '@/components/chips'
import { PendingAtBank } from '@/components/pending-at-bank'
import { ProgressSplit } from '@/components/progress-split'
import { EmptyState, FailedState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import { DateText, TextWithAmounts } from '@/components/formatted'
import { Button } from '@/components/ui/button'
import { formatAmount } from '@/lib/format'
import type { MonthItem, MonthSummary, Money as MoneyT } from '@/features/month/types'
import { canPlanLater } from '@/features/month/month'
import type { Outlook } from '@/features/outlook/types'
import { commitmentFigures, earlierOverdue, isNotYetDue, leadCurrency, monthName, monthYear, nextDue, overdueRows, overdueSince, shortDay, type OverdueRemainder } from './home-model'

type IconType = ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
const isZero = (a: string) => /^-?0*(\.0*)?$/.test(a)

export interface CommitmentsCardProps {
  /** The current month (YYYY-MM) in the reporting zone. */
  month: string
  summary: UseQueryResult<MonthSummary>
  outlook: UseQueryResult<Outlook>
  range: UseQueryResult<MonthItem[]>
  reporting?: string | null
  /** Occurrences with a suggested bank match waiting for review. */
  waiting?: ReadonlySet<string>
  canWrite: boolean
  online: boolean
  onRecord: (item: MonthItem, trigger: HTMLElement | null) => void
  className?: string
  /** Says the caveat here, when the outlook's comparison is not on the page to say it. */
  caveat?: boolean
}

/**
 * W5 "<Month> commitments" (spec v2 5.3). Paid, Upcoming and Overdue are three non-overlapping server figures (F3):
 * Paid from the month summary, Upcoming and Overdue from the outlook (overdue covers every month). Two lists follow:
 * Overdue (this month's and those carried in, then a line per earlier month without a row, F1) and Next due (the next
 * three, across the month boundary, from the due-date range).
 */
export function CommitmentsCard(p: CommitmentsCardProps) {
  const title = `${monthName(p.month)} commitments`
  const action = (
    <Link to="/month" search={{ month: p.month }} className={cardLinkClass}>
      Monthly view
      <ChevronRight aria-hidden className="size-3.5" />
    </Link>
  )
  if (p.summary.isPending) {
    return (
      <Section title={title} action={action} className={p.className}>
        <div role="status" className="space-y-3">
          <span className="sr-only">Loading this month's commitments…</span>
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-3 w-full rounded-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      </Section>
    )
  }
  if (!p.summary.data) {
    return (
      <Section title={title} action={action} className={p.className}>
        <FailedState bare title="Commitments not loaded" error={p.summary.error} onRetry={() => void p.summary.refetch()} />
      </Section>
    )
  }
  const s = p.summary.data
  const o = p.outlook.data
  const cur = leadCurrency(p.reporting, o, s.totals)
  const totals = s.totals.find((t) => t.currency === cur)
  const oc = o?.currencies.find((c) => c.currency === cur)
  const fig = commitmentFigures(totals, oc)
  const overdue = overdueRows(s.items, s.carried_in)
  const earlier = earlierOverdue(o, p.month, overdue)
  const next = nextDue(p.range.data)
  const live = s.items.filter((i) => i.payment.status !== 'cancelled')
  const paidCount = live.filter((i) => i.payment.status === 'paid').length
  const notYet = live.filter(isNotYetDue)
  const nextInMonth = notYet.map((i) => i.due_date).sort()[0]
  // "Nothing overdue" is a statement about every month, so it waits for the outlook: never shown before its data arrives.
  const outlookPending = !o && p.outlook.isPending
  const outlookFailed = !o && !outlookPending
  const empty = !!o && s.items.length === 0 && overdue.length === 0 && earlier.length === 0 && next.length === 0 && !(oc && !isZero(oc.still_due.amount))
  if (empty) {
    return (
      <Section title={title} action={action} className={p.className}>
        <EmptyState
          bare
          id="home-commitments-empty"
          icon={CalendarClock}
          title={`Nothing due in ${monthName(p.month)}`}
          action={
            p.canWrite ? (
              <Button asChild>
                <Link to="/commitments/new">New commitment</Link>
              </Button>
            ) : undefined
          }
        >
          No recorded commitment falls due this month and nothing is overdue.
        </EmptyState>
      </Section>
    )
  }
  const oldestOverdue = oc?.overdue_months[0]
  const since = overdueSince(oldestOverdue?.month, overdue.filter((r) => r.amount.currency === cur), earlier)
  // Other currencies: one quiet line each, never added to the lead currency.
  const otherCurrencies = [...new Set([...(o?.currencies.map((c) => c.currency) ?? []), ...s.totals.map((t) => t.currency)])].filter((c) => c !== cur)
  const others = otherCurrencies
    .map((c) => {
      const f = commitmentFigures(s.totals.find((t) => t.currency === c), o?.currencies.find((x) => x.currency === c))
      const parts = (
        [
          ['paid', f.paid],
          ['upcoming', f.upcoming],
          ['overdue', f.overdue],
        ] as [string, MoneyT | undefined][]
      ).filter(([, m]) => m && !isZero(m.amount))
      return parts.length ? parts.map(([w, m]) => `${formatAmount(m!.amount)} ${m!.currency} ${w}`).join(', ') : null
    })
    .filter((x): x is string => !!x)
  return (
    <Section title={title} action={action} className={p.className} bodyClassName="space-y-4">
      {/* Figures wrap as whole items: a figure that does not fit its row moves to its own row (decision C-UI-FIG-1). */}
      <dl className="flex flex-wrap gap-x-4 gap-y-3">
        <Figure
          label="Paid"
          dot="bg-status-paid"
          money={fig.paid}
          sub={live.length ? `${paidCount} of ${live.length} this month` : 'Nothing due this month'}
          testId="figure-paid"
        />
        <Figure
          label="Upcoming"
          dot="bg-chart-1"
          money={fig.upcoming}
          sub={notYet.length ? `${notYet.length} not yet due${nextInMonth ? ' · next ' + shortDay(nextInMonth) : ''}` : 'Nothing left this month'}
          testId="figure-upcoming"
          pending={outlookPending}
          missing={outlookFailed}
        />
        <Figure
          label="Overdue"
          dot="bg-status-overdue"
          money={fig.overdue}
          sub={oc && oc.overdue_count > 0 ? `${oc.overdue_count}${since ? ' · since ' + since : ''}` : 'Nothing overdue'}
          testId="figure-overdue"
          pending={outlookPending}
          missing={outlookFailed}
        />
      </dl>
      {cur && fig.paid && fig.upcoming && fig.overdue && (
        <ProgressSplit currency={cur} paid={fig.paid.amount} overdue={fig.overdue.amount} upcoming={fig.upcoming.amount} legend={false} size="sm" />
      )}
      {others.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Also <TextWithAmounts text={others.join('; ')} />. Currencies are never added together.
        </p>
      )}
      {/* Beside each other only where a row has room for its words: with large text the lists go under each other. */}
      <div className="@container">
        <div className="grid gap-4 sm:@min-[24rem]:grid-cols-2">
          <RowList
            title="Overdue"
            testId="overdue-list"
            rows={overdue}
            tone="overdue"
            {...p}
            empty={o && !earlier.length ? 'Nothing overdue.' : null}
            after={
              <>
                {earlier.map((e) => (
                  <RemainderRow key={e.month} r={e} />
                ))}
                {/* Without the outlook, overdue occurrences of earlier months may be missing from the rows above: say so. */}
                {!o && (
                  <li data-testid="overdue-unchecked" className="rounded-xl bg-muted px-3 py-3 text-small text-muted-foreground">
                    {outlookPending ? 'Checking earlier months…' : 'Earlier months not checked: the outlook did not load.'}
                  </li>
                )}
              </>
            }
          />
          <RowList
            title="Next due"
            testId="next-due-list"
            rows={next}
            tone="upcoming"
            {...p}
            empty={p.range.isPending ? 'Loading…' : p.range.isError ? 'Could not load the next due dates.' : 'Nothing else due this month or next.'}
          />
        </div>
      </div>
      {p.caveat && <Caveat />}
    </Section>
  )
}

function Figure({
  label,
  dot,
  money,
  sub,
  testId,
  pending,
  missing,
  none = '—',
}: {
  label: string
  dot: string
  money?: MoneyT
  sub: string
  testId: string
  /** The server figure is still on its way (or being retried): a skeleton and "Checking…", never a reassuring sub-line. */
  pending?: boolean
  /** The server figure did not load: "—" with "Outlook not loaded" (FailedState in the outlook card says why). */
  missing?: boolean
  none?: string
}) {
  if (!money && pending) {
    return (
      <div data-testid={testId} className="flex-1 basis-[max-content] max-w-full" aria-busy="true">
        <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span aria-hidden className={cn('size-2 shrink-0 rounded-full', dot)} />
          {label}
        </dt>
        <dd className="mt-1">
          <Skeleton className="h-7 w-24" />
        </dd>
        <dd className="mt-0.5 text-label text-muted-foreground">Checking…</dd>
      </div>
    )
  }
  return (
    <div data-testid={testId} className="flex-1 basis-[max-content] max-w-full">
      <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span aria-hidden className={cn('size-2 shrink-0 rounded-full', dot)} />
        {label}
      </dt>
      <dd className="mt-0.5">
        {money ? <Money amount={money.amount} currency={money.currency} size="stat" /> : <span className="text-stat font-semibold text-muted-foreground">{missing ? '—' : none}</span>}
      </dd>
      <dd className="w-0 min-w-full text-label text-muted-foreground">{money || !missing ? sub : 'Outlook not loaded'}</dd>
    </div>
  )
}

/**
 * Overdue occurrences of a month that have no row on Home (F1), as an ordinary overdue row: solid tinted surface (a
 * dashed outline means your change or a suggestion), the count, a link to that month and the server's amount per
 * currency when it describes exactly these occurrences.
 */
function RemainderRow({ r }: { r: OverdueRemainder }) {
  const label = `${r.count}${r.more ? ' more' : ''} overdue from ${monthYear(r.month)}`
  return (
    <li data-testid={'overdue-month-' + r.month}>
      <Link
        to="/month"
        search={{ month: r.month }}
        aria-label={`${label}, open in Monthly view`}
        className="@container flex min-h-14 flex-wrap items-center gap-x-2.5 gap-y-1 rounded-xl bg-status-overdue-bg py-2 pr-2 pl-3 hover:bg-status-overdue-bg/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <span aria-hidden className="hidden size-8 shrink-0 place-items-center rounded-lg bg-surface text-status-overdue @[22rem]/rows:grid">
          <TriangleAlert aria-hidden className="size-4" />
        </span>
        <span className="min-w-0 flex-1 basis-24">
          <span className="block text-small font-semibold break-words">{label}</span>
          <span className="block text-label text-muted-foreground">Open in Monthly view</span>
        </span>
        {r.amounts.length > 0 && (
          <span className="ml-auto flex min-w-0 max-w-full flex-col items-end text-right">
            {r.amounts.map((m) => (
              // The link is the size container, so a figure too wide for the row's content shrinks to it (Money, `fit`).
              <Money key={m.currency} amount={m.amount} currency={m.currency} size="row" wrapCode fit alignEnd className="text-small" />
            ))}
          </span>
        )}
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </Link>
    </li>
  )
}

function RowList({
  title,
  testId,
  rows,
  tone,
  month,
  waiting,
  canWrite,
  online,
  onRecord,
  empty,
  after,
}: CommitmentsCardProps & { title: string; testId: string; rows: MonthItem[]; tone: 'overdue' | 'upcoming'; empty: string | null; after?: ReactNode }) {
  const id = useId()
  return (
    // Named: the overdue-from row is a size container itself, and its icon follows the list's width like the other rows'.
    <div className="@container/rows min-w-0">
      <h3 id={id} className="mb-2 text-label font-semibold tracking-wider text-muted-foreground uppercase">
        {title}
      </h3>
      <ul aria-labelledby={id} data-testid={testId} className="space-y-2">
        {rows.map((r) => (
          <Row key={r.id} item={r} tone={tone} month={month} waiting={waiting?.has(r.id) ?? false} canRecord={canWrite && online} canPlan={canWrite && canPlanLater(r)} onRecord={onRecord} />
        ))}
        {after}
        {rows.length === 0 && empty && <li className="rounded-xl bg-muted px-3 py-3 text-small text-muted-foreground">{empty}</li>}
      </ul>
    </div>
  )
}

function Row({
  item,
  tone,
  month,
  waiting,
  canRecord,
  canPlan,
  onRecord,
}: {
  item: MonthItem
  tone: 'overdue' | 'upcoming'
  month: string
  waiting: boolean
  canRecord: boolean
  canPlan: boolean
  onRecord: (item: MonthItem, trigger: HTMLElement | null) => void
}) {
  const navigate = useNavigate()
  const name = item.commitment_name || 'Commitment'
  const Icon: IconType = tone === 'overdue' ? TriangleAlert : CalendarClock
  const carried = item.month < month
  const partial = item.payment.status === 'partially_paid'
  const paid = item.payment.paid_amount
  const sub = [
    carried ? (
      <span key="d">From {monthName(item.month)}</span>
    ) : (
      <span key="d" className="whitespace-nowrap">Due {shortDay(item.due_date)}</span>
    ),
    // "planned <date>" and "suggestion waiting" each stay on one line where the row is wide enough for them (a card of
    // 8 rem or more, the same break as the status chip). Narrower than that they may wrap between their words (320 px at
    // 200 % text), never inside the date (DateText).
    carried && item.deferral ? (
      <span key="p" className="@[8rem]/rows:whitespace-nowrap">
        planned <DateText value={item.deferral.planned_date} />
      </span>
    ) : null,
    partial ? (
      <span key="m" data-testid="row-paid">
        <Money amount={paid.amount} currency={paid.currency} size="inline" fit /> of{' '}
        <Money amount={item.amount.amount} currency={item.amount.currency} size="inline" code={false} fit /> paid
      </span>
    ) : null,
    waiting ? <span key="w" className="@[8rem]/rows:whitespace-nowrap">suggestion waiting</span> : null,
  ].filter(Boolean)
  const menuId = 'row-menu-' + item.id
  return (
    <li
      data-testid={'row-' + item.id}
      // A size container: an amount is fitted to the row, not to the wider list (the list's own queries are named).
      className={cn('@container flex min-h-14 flex-wrap items-center gap-x-2.5 gap-y-1 rounded-xl py-2 pr-1 pl-3', tone === 'overdue' ? 'bg-status-overdue-bg' : 'bg-muted')}
    >
      <span aria-hidden className={cn('hidden size-8 shrink-0 place-items-center rounded-lg bg-surface @[22rem]/rows:grid', tone === 'overdue' ? 'text-status-overdue' : 'text-muted-foreground')}>
        <Icon aria-hidden className="size-4" />
      </span>
      <div className="min-w-0 flex-1 basis-24">
        <Link
          to="/commitments/$id"
          params={{ id: item.commitment_id }}
          className="block rounded-sm text-small font-semibold break-words hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {name}
        </Link>
        <p className="text-label text-muted-foreground">
          {sub.flatMap((x, i) => (i ? [<span key={'s' + i} aria-hidden>{' · '}</span>, x] : [x]))}
        </p>
      </div>
      <div className="ml-auto flex min-w-0 max-w-full flex-col items-end gap-1 text-right">
        {/* A partly paid row shows what is left to pay, labelled "left"; the paid part and the total are in the sub-line. */}
        {partial ? (
          // The code and "left" are joined by a no-break space, so they wrap together (never "left" alone); the figure and
          // its words are right-aligned on every line.
          <span data-testid="row-remainder" className="block min-w-0 max-w-full text-right">
            <Money amount={item.payment.outstanding_amount.amount} currency={item.payment.outstanding_amount.currency} size="row" wrapCode className="text-small" fit alignEnd />
            {' '}
            <span className="text-label font-normal text-muted-foreground">left</span>
          </span>
        ) : (
          <Money amount={item.amount.amount} currency={item.amount.currency} size="row" wrapCode className="text-small" fit alignEnd />
        )}
        {/* A partly paid row that is overdue takes the overdue state (its colour, not the upcoming blue). Below 8rem of list
            (a 320 px phone at 200 % text) the icon goes and the words wrap, so the chip never runs past the row; wider
            lists keep the icon. The overdue list's chip sits on the surface, apart from the row's tint. */}
        <StatusPill
          status={item.payment.status}
          timing={item.payment.timing}
          size="xs"
          className={cn(
            'h-auto min-h-5 max-w-full py-0.5 whitespace-normal text-left [&>svg]:hidden @[8rem]/rows:[&>svg]:block',
            tone === 'overdue' && 'bg-surface',
          )}
        />
        {(item.payment.pending_evidence_count ?? 0) > 0 && <PendingAtBank className="text-right" text="part is pending at the bank" />}
      </div>
      <MenuRoot>
        <DropdownMenu.Trigger
          id={menuId}
          aria-label={`Actions for ${name}, due ${item.due_date}`}
          className="grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:size-8"
        >
          <Ellipsis aria-hidden className="size-4" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <MenuContent>
            {canRecord && item.payment.status !== 'paid' && (
              <DropdownMenu.Item
                className={MENU_ITEM}
                onSelect={() => onRecord(item, document.getElementById(menuId))}
              >
                Record payment
              </DropdownMenu.Item>
            )}
            {canPlan && (
              <DropdownMenu.Item className={MENU_ITEM} onSelect={() => void navigate({ to: '/month', search: { month: item.month } })}>
                Plan a later date
              </DropdownMenu.Item>
            )}
            <DropdownMenu.Item className={MENU_ITEM} onSelect={() => void navigate({ to: '/month', search: { month: item.month } })}>
              Open in Monthly view
            </DropdownMenu.Item>
          </MenuContent>
        </DropdownMenu.Portal>
      </MenuRoot>
    </li>
  )
}

const MENU_ITEM =
  'flex min-h-11 cursor-default items-center rounded-lg px-3 outline-none select-none data-[highlighted]:bg-muted lg:min-h-9'

import { useId, type ComponentType, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import type { UseQueryResult } from '@tanstack/react-query'
import { DropdownMenu } from 'radix-ui'
import { CalendarClock, ChevronRight, Ellipsis, TriangleAlert } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Section, cardLinkClass } from '@/components/card'
import { Money } from '@/components/money'
import { StatusPill } from '@/components/chips'
import { ProgressSplit } from '@/components/progress-split'
import { EmptyState, FailedState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import { DateText } from '@/components/formatted'
import { Button } from '@/components/ui/button'
import { formatAmount } from '@/lib/format'
import type { MonthItem, MonthSummary, Money as MoneyT } from '@/features/month/types'
import type { Outlook } from '@/features/outlook/types'
import { commitmentFigures, earlierOverdue, isNotYetDue, leadCurrency, monthName, nextDue, overdueRows, shortDay } from './home-model'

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
        <FailedState title="Commitments not loaded" error={p.summary.error} onRetry={() => void p.summary.refetch()} />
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
  const empty = s.items.length === 0 && overdue.length === 0 && earlier.length === 0 && next.length === 0 && !(oc && !isZero(oc.still_due.amount))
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
  const since = oldestOverdue ? (overdue.find((r) => r.month === oldestOverdue.month)?.due_date ?? oldestOverdue.month) : undefined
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
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(6rem,1fr))] gap-3">
        <Figure
          label="Paid"
          dot="bg-status-paid"
          money={fig.paid}
          sub={live.length ? `${paidCount} of ${live.length} this month` : 'Nothing due this month'}
          testId="figure-paid"
          none="None"
        />
        <Figure
          label="Upcoming"
          dot="bg-chart-1"
          money={fig.upcoming}
          sub={notYet.length ? `${notYet.length} not yet due${nextInMonth ? ' · next ' + shortDay(nextInMonth) : ''}` : 'Nothing left this month'}
          testId="figure-upcoming"
          missing={p.outlook.isError && !o}
        />
        <Figure
          label="Overdue"
          dot="bg-status-overdue"
          money={fig.overdue}
          sub={oc && oc.overdue_count > 0 ? `${oc.overdue_count}${since ? ' · since ' + since : ''}` : 'Nothing overdue'}
          testId="figure-overdue"
          missing={p.outlook.isError && !o}
        />
      </dl>
      {cur && fig.paid && fig.upcoming && fig.overdue && (
        <ProgressSplit currency={cur} paid={fig.paid.amount} overdue={fig.overdue.amount} upcoming={fig.upcoming.amount} legend={false} size="sm" />
      )}
      {others.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Also {others.join('; ')}. Currencies are never added together.
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <RowList
          title="Overdue"
          testId="overdue-list"
          rows={overdue}
          tone="overdue"
          {...p}
          empty={earlier.length ? null : 'Nothing overdue.'}
          after={earlier.map((e) => (
            <li key={e.month}>
              <Link
                to="/month"
                search={{ month: e.month }}
                className="flex min-h-11 items-center gap-2 rounded-xl border border-dashed border-status-overdue px-3 py-2 text-small font-medium text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                <TriangleAlert aria-hidden className="size-4 shrink-0 text-status-overdue" />
                <span className="min-w-0 flex-1">
                  {e.count} overdue from {e.month} <span className="text-muted-foreground">→ Monthly view {e.month}</span>
                </span>
              </Link>
            </li>
          ))}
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
    </Section>
  )
}

function Figure({ label, dot, money, sub, testId, missing, none = '—' }: { label: string; dot: string; money?: MoneyT; sub: string; testId: string; missing?: boolean; none?: string }) {
  return (
    <div data-testid={testId} className="min-w-0">
      <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span aria-hidden className={cn('size-2 shrink-0 rounded-full', dot)} />
        {label}
      </dt>
      <dd className="mt-0.5">
        {money ? <Money amount={money.amount} currency={money.currency} size="stat" /> : <span className="text-stat font-semibold text-muted-foreground">{missing ? 'Not loaded' : none}</span>}
      </dd>
      <dd className="text-label text-muted-foreground">{money || !missing ? sub : 'The outlook did not load.'}</dd>
    </div>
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
    <div className="@container min-w-0">
      <h3 id={id} className="mb-2 text-label font-semibold tracking-wider text-muted-foreground uppercase">
        {title}
      </h3>
      <ul aria-labelledby={id} data-testid={testId} className="space-y-2">
        {rows.map((r) => (
          <Row key={r.id} item={r} tone={tone} month={month} waiting={waiting?.has(r.id) ?? false} canRecord={canWrite && online} onRecord={onRecord} />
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
  onRecord,
}: {
  item: MonthItem
  tone: 'overdue' | 'upcoming'
  month: string
  waiting: boolean
  canRecord: boolean
  onRecord: (item: MonthItem, trigger: HTMLElement | null) => void
}) {
  const navigate = useNavigate()
  const name = item.commitment_name || 'Commitment'
  const Icon: IconType = tone === 'overdue' ? TriangleAlert : CalendarClock
  const carried = item.month < month
  const sub = [
    carried ? (
      <span key="d" className="whitespace-nowrap">
        From {monthName(item.month)}
        {item.deferral ? (
          <>
            {' · planned '}
            <DateText value={item.deferral.planned_date} />
          </>
        ) : null}
      </span>
    ) : (
      <span key="d" className="whitespace-nowrap">Due {shortDay(item.due_date)}</span>
    ),
    waiting ? <span key="w" className="whitespace-nowrap">suggestion waiting</span> : null,
  ].filter(Boolean)
  const menuId = 'row-menu-' + item.id
  return (
    <li
      data-testid={'row-' + item.id}
      className={cn('flex min-h-14 flex-wrap items-center gap-x-2.5 gap-y-1 rounded-xl py-2 pr-1 pl-3', tone === 'overdue' ? 'bg-status-overdue-bg' : 'bg-muted')}
    >
      <span aria-hidden className={cn('hidden size-8 shrink-0 place-items-center rounded-lg bg-surface @[22rem]:grid', tone === 'overdue' ? 'text-status-overdue' : 'text-muted-foreground')}>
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
      <div className="ml-auto flex shrink-0 flex-col items-end gap-1">
        <Money amount={item.amount.amount} currency={item.amount.currency} size="row" className="text-small" />
        <StatusPill status={item.payment.status} size="xs" />
      </div>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger
          id={menuId}
          aria-label={`Actions for ${name}, due ${item.due_date}`}
          className="grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:size-8"
        >
          <Ellipsis aria-hidden className="size-4" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="end"
            sideOffset={4}
            className="z-50 min-w-48 rounded-xl border border-border bg-surface-raised p-1 text-small shadow-card"
          >
            {canRecord && item.payment.status !== 'paid' && (
              <DropdownMenu.Item
                className={MENU_ITEM}
                onSelect={() => onRecord(item, document.getElementById(menuId))}
              >
                Record payment
              </DropdownMenu.Item>
            )}
            <DropdownMenu.Item className={MENU_ITEM} onSelect={() => void navigate({ to: '/month', search: { month: item.month } })}>
              Plan a later date
            </DropdownMenu.Item>
            <DropdownMenu.Item className={MENU_ITEM} onSelect={() => void navigate({ to: '/month', search: { month: item.month } })}>
              Open in Monthly view
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </li>
  )
}

const MENU_ITEM =
  'flex min-h-11 cursor-default items-center rounded-lg px-3 outline-none select-none data-[highlighted]:bg-muted lg:min-h-9'

import { Link, useNavigate } from '@tanstack/react-router'
import { Repeat } from 'lucide-react'
import { Card } from '@/components/card'
import { PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { EmptyState } from '@/components/state-panels'
import { SegmentedControl } from '@/components/segmented-control'
import { ColumnChart, ShareBar } from '@/components/charts'
import { Amount, DateText } from '@/components/formatted'
import { Money } from '@/components/money'
import { CategoryMark, NamedIcon } from '@/components/marks'
import { formatAmount } from '@/lib/format'
import { useGhost } from '@/lib/ghost'
import { holds, useMe } from '@/lib/auth'
import { monthLabel } from '@/features/month/month'
import { useRecurringCosts } from '@/features/spending/api'
import { fillOf, shortMonth, size } from '@/features/spending/model'
import { CurrencyPick, SpendingTabs } from '@/features/spending/parts'
import type { RecurringCost, RecurringCosts, RecurringGroupBy } from '@/features/spending/types'
import { kindIcon } from './kind-icon'
import { Proposals } from './proposals'
import { kindLabel } from './types'

export interface RecurringSearch {
  group?: RecurringGroupBy
  currency?: string
}

export function RecurringPage(search: RecurringSearch) {
  const me = useMe()
  if (!me.data) return <QueryState query={me} label="Recurring costs">{() => null}</QueryState>
  return <Recurring {...search} grants={me.data.grants} />
}

type Currency = RecurringCosts['currencies'][number]

function rhythm(c: RecurringCost) {
  const s = c.schedule
  return s.frequency === 'annual' ? 'every year' : s.interval === 1 ? 'every month' : `every ${s.interval} months`
}

const groupName = (g: Currency['groups'][number], by: RecurringGroupBy) => g.group?.name ?? (by === 'kind' && g.key ? kindLabel(g.key) : by === 'category' ? 'No category' : by === 'label' ? 'No label' : by === 'bucket' ? 'No bucket' : 'Other')

/** A group without a definition (a kind) takes a fixed tone by its place. */
const PLACE = ['blue', 'violet', 'cyan', 'green', 'red', 'orange', 'amber', 'slate']
const lookOfGroup = (g: Currency['groups'][number], by: RecurringGroupBy, i: number) => ({ name: groupName(g, by), color: g.group?.color ?? PLACE[i % PLACE.length], icon: g.group?.icon })

const percent = (permille: number) => (permille > 0 && permille < 10 ? 'under 1 %' : `${Math.round(permille / 10)} %`)

function Summary({ cur, by }: { cur: Currency; by: RecurringGroupBy }) {
  useGhost()
  const next = cur.upcoming
  const shares = cur.groups.map((g, i) => ({ g, look: lookOfGroup(g, by, i) })).filter((x) => x.g.share_permille !== null)
  return (
    <Card className="p-4 sm:p-5">
      <div className="flex flex-wrap items-end gap-x-8 gap-y-2">
        <div className="@container min-w-0 flex-1 basis-48">
          <h2 className="text-xs font-medium text-muted-foreground">A month, on average</h2>
          <Money amount={cur.average_month.amount} currency={cur.currency} size="hero" />
        </div>
        <div className="min-w-0 flex-1 basis-32">
          <p className="text-xs text-muted-foreground">A year</p>
          <Money amount={cur.year.amount} currency={cur.currency} size="stat" />
        </div>
      </div>
      {shares.length > 0 ? (
        <>
          <ShareBar className="mt-3" parts={shares.map((x) => ({ key: x.g.key ?? '', value: x.g.share_permille!, color: fillOf({ id: '', ...x.look }) }))} />
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {shares.map((x) => (
              <li key={x.g.key ?? ''} className="inline-flex items-center gap-1.5">
                <span aria-hidden className="size-2.5 rounded-full" style={{ backgroundColor: fillOf({ id: '', ...x.look }) }} />
                <NamedIcon name={x.look.icon} className="size-3.5" />
                {x.look.name} <span className="font-semibold">{percent(x.g.share_permille!)}</span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="mt-3 text-small text-muted-foreground">A commitment can carry several, so these groups overlap and do not add up to the total.</p>
      )}
      {next && (
        <div className="mt-4 border-t border-border pt-3">
          <h3 className="text-label font-semibold tracking-wide text-muted-foreground uppercase">
            {next.items.length === 1 ? 'Next to be paid' : `Next ${next.items.length} payments`}, {formatAmount(next.total.amount)} {next.total.currency}
          </h3>
          <ul className="mt-2 flex flex-wrap gap-x-6 gap-y-2">
            {next.items.map((c) => (
              <li key={c.commitment_id + c.date} className="text-sm">
                <span className="block font-medium">{c.name}</span>
                <DateText value={c.date} className="text-xs text-muted-foreground" />
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  )
}

function Months({ cur }: { cur: Currency }) {
  useGhost()
  const names = new Map(cur.groups.flatMap((g) => g.costs).map((c) => [c.commitment_id, c.name]))
  const less = cur.months.filter((m) => m.less_often_commitments.length > 0).map((m) => `${m.less_often_commitments.map((id) => names.get(id) ?? '').join(', ')} in ${shortMonth(m.month)}`)
  const first = cur.months[0]!.month
  const last = cur.months[cur.months.length - 1]!.month
  return (
    <Card className="p-4 sm:p-5">
      <h2 className="mb-3 text-heading font-semibold">The next twelve months</h2>
      <ColumnChart
        name={`What falls due in each month from ${monthLabel(first)} to ${monthLabel(last)}, in ${cur.currency}`}
        columns={cur.months.map((m) => ({
          key: m.month,
          label: shortMonth(m.month),
          short: shortMonth(m.month).slice(0, 1),
          segments: [
            { key: 'monthly', value: size(m.monthly), color: 'var(--chart-1)' },
            { key: 'less', value: size(m.less_often), color: 'var(--tone-amber-fill)' },
          ],
          readout: `${monthLabel(m.month)}: every month ${formatAmount(m.monthly.amount)}, less often ${formatAmount(m.less_often.amount)} ${cur.currency}`,
        }))}
      />
      <ul className="mt-3 space-y-1 text-xs">
        <li className="flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 shrink-0 rounded-[3px] bg-chart-1" />
          Every month
        </li>
        {less.length > 0 && (
          <li className="flex items-baseline gap-1.5">
            <span aria-hidden className="size-2.5 shrink-0 rounded-[3px] bg-tone-amber-fill" />
            <span>Less often: {less.join(', ')}</span>
          </li>
        )}
      </ul>
    </Card>
  )
}

function Group({ g, by, i }: { g: Currency['groups'][number]; by: RecurringGroupBy; i: number }) {
  useGhost()
  const look = lookOfGroup(g, by, i)
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
        <CategoryMark category={look} />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">{look.name}</h2>
          <p className="text-xs text-muted-foreground">
            {g.costs.length} {g.costs.length === 1 ? 'cost' : 'costs'} · {formatAmount(g.year.amount)} a year
          </p>
        </div>
        <div className="text-right">
          <Money amount={g.average_month.amount} currency={g.average_month.currency} size="stat" />
          <p className="text-xs text-muted-foreground">a month</p>
        </div>
      </div>
      <ul className="divide-y divide-border border-t border-border">
        {g.costs.map((c) => {
          const Icon = kindIcon(c.kind)
          return (
            <li key={c.commitment_id} className="flex flex-wrap items-center gap-3 px-4 py-2.5 sm:px-5">
              <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-xl bg-secondary text-secondary-foreground">
                <Icon aria-hidden className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <Link to="/commitments/$id" params={{ id: c.commitment_id }} className="block text-sm font-medium [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                  {c.name}
                </Link>
                <p className="text-xs text-muted-foreground">
                  {c.end_date && (
                    <>
                      <Link to="/commitments/$id/contract" params={{ id: c.commitment_id }} className="font-medium text-foreground underline">
                        ends <DateText value={c.end_date} />
                      </Link>
                      {c.next_date && ' · '}
                    </>
                  )}
                  {c.next_date && (
                    <>
                      next <DateText value={c.next_date} />
                    </>
                  )}
                </p>
              </div>
              <div className="text-right">
                <Amount amount={c.amount.amount} currency={c.amount.currency} className="text-sm font-semibold" />
                <p className="text-xs text-muted-foreground">{rhythm(c)}</p>
              </div>
            </li>
          )
        })}
      </ul>
    </Card>
  )
}

function Recurring({ group, currency, grants }: RecurringSearch & { grants: string[] }) {
  const navigate = useNavigate()
  const canOrganise = holds(grants, 'organisation:read')
  const by: RecurringGroupBy = canOrganise ? (group ?? 'category') : 'kind'
  const query = useRecurringCosts(by)
  const go = (over: RecurringSearch) => void navigate({ to: '/spending/recurring', search: { group, currency, ...over }, replace: true })
  return (
    <div className="space-y-4">
      <PageHeader
        title="Recurring costs"
        description="What your recorded commitments come to by their schedules: a forecast, not a record of payments."
        actions={
          <>
            <SpendingTabs current="recurring" />
            {canOrganise && (
              <SegmentedControl
                label="Group by"
                value={by}
                onChange={(g: RecurringGroupBy) => go({ group: g })}
                segments={[
                  { key: 'category', label: 'By category' },
                  { key: 'label', label: 'By label' },
                  { key: 'bucket', label: 'By bucket' },
                  { key: 'kind', label: 'By kind' },
                ]}
              />
            )}
          </>
        }
      />
      <Proposals grants={grants} limit={1} />
      <QueryState query={query} label="recurring costs" stamp="none">
        {(data) => {
          const cur = data.currencies.find((c) => c.currency === currency) ?? data.currencies[0]
          if (!cur)
            return (
              <EmptyState id="no-recurring" level={2} icon={Repeat} title="Nothing recurs yet">
                Commitments you record show here with what they come to in a month and a year.{' '}
                <Link to="/commitments/new" className="font-medium text-link underline">
                  Add one
                </Link>
                .
              </EmptyState>
            )
          return (
            <>
              <CurrencyPick currencies={data.currencies} value={cur.currency} onChange={(c) => go({ currency: c })} />
              <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
                <Summary cur={cur} by={by} />
                <Months cur={cur} />
              </div>
              <div className="gap-4 lg:columns-2 [&>*]:mb-4 [&>*]:break-inside-avoid">
                {cur.groups.map((g, i) => (
                  <Group key={g.key ?? ''} g={g} by={by} i={i} />
                ))}
              </div>
            </>
          )
        }}
      </QueryState>
    </div>
  )
}

import { useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowDownRight, ArrowUpRight, ChartColumn, ChevronRight } from 'lucide-react'
import { Section, Card, cardLinkClass } from '@/components/card'
import { PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { EmptyState } from '@/components/state-panels'
import { ColumnChart, LineChart } from '@/components/charts'
import { Amount } from '@/components/formatted'
import { Money } from '@/components/money'
import { NamedIcon } from '@/components/marks'
import { SegmentedControl } from '@/components/segmented-control'
import { formatAmount, formatCount } from '@/lib/format'
import { useGhost } from '@/lib/ghost'
import { holds, useMe } from '@/lib/auth'
import { monthLabel, shiftMonth } from '@/features/month/month'
import { BudgetRow } from '@/features/budgets/budget-row'
import { useBudgets, useSpending } from './api'
import { daysIn, fillOf, KIND_NAMES, largest, lineName, lookOfLine, monthName, shortMonth, size, beforeData } from './model'
import { CameBack, CurrencyPick, LineList, MonthNav, SpendingTabs } from './parts'
import type { Budget, GroupBy, Spending, SpendingCurrency, SpendingLine } from './types'

export const SPENDING_WORDS = 'Worked out from your transactions. Money moved between your own accounts is left out.'

const TOP = 8

/** The day of the month before that the compared month is counted to. */
function sameDay(through: string, previous: string) {
  return Math.min(Number(through.slice(8, 10)), daysIn(previous))
}

function Hero({ data, cur, month, current }: { data: Spending; cur: SpendingCurrency; month: string; current: boolean }) {
  useGhost()
  const prev = cur.previous
  const days = Math.max(daysIn(month), prev ? daysIn(prev.month) : 0)
  const series = [
    {
      key: month,
      label: current ? `${monthName(month)}, to the ${Number(data.through.slice(8, 10))}.` : monthName(month),
      values: (cur.days ?? []).map((d) => size(d.total)),
      readouts: (cur.days ?? []).map((d) => `${d.date}: ${formatAmount(d.total.amount)} ${cur.currency}`),
    },
    ...(prev
      ? [{ key: prev.month, label: `${monthName(prev.month)}, whole month`, dashed: true, values: prev.days.map((d) => size(d.total)), readouts: prev.days.map((d) => `${d.date}: ${formatAmount(d.total.amount)} ${cur.currency}`) }]
      : []),
  ]
  const than = prev && (current ? `by ${sameDay(data.through, prev.month)} ${monthName(prev.month)}` : `in ${monthName(prev.month)}`)
  const Arrow = prev?.change.direction === 'more' ? ArrowUpRight : ArrowDownRight
  return (
    <Card className="p-4 sm:p-5 lg:col-span-7">
      <h2 className="text-xs font-medium text-muted-foreground">
        Spent in {monthName(month)}
        {current && ' so far'}
      </h2>
      <div className="@container">
        <Money amount={cur.money_out.amount} currency={cur.currency} size="hero" />
      </div>
      <CameBack money={cur.money_back} />
      {prev && (
        <p data-testid="month-change" className="mt-1 inline-flex items-center gap-1 rounded-chip bg-muted px-2.5 py-1 text-xs font-semibold text-muted-foreground">
          {prev.change.direction !== 'same' && <Arrow aria-hidden className="size-3.5" />}
          {prev.change.direction === 'same' ? `As much as ${than}` : `${formatAmount(prev.change.amount.amount)} ${prev.change.direction} than ${than}`}
        </p>
      )}
      <LineChart className="mt-3" name={`Money spent day by day in ${monthLabel(month)}, in ${cur.currency}`} series={series} days={days} />
    </Card>
  )
}

const STACK = 5
const PLACES = ['blue', 'violet', 'cyan', 'green', 'orange']

function TwelveMonths({ cur: categories, month, canMerchants, historyFrom }: { cur: SpendingCurrency; month: string; canMerchants: boolean; historyFrom: string | null }) {
  useGhost()
  // Labels overlap, so they are never stacked.
  const [by, setBy] = useState<'category' | 'merchant'>('category')
  const merchants = useSpending(shiftMonth(month, -11), month, 'merchant', by === 'merchant')
  const cur = by === 'merchant' ? (merchants.data?.currencies.find((c) => c.currency === categories.currency) ?? { ...categories, lines: [] }) : categories
  const top = cur.lines.filter((l) => !l.parent_id && size(l.money_out) > 0).slice(0, STACK)
  // Merchants have no colour of their own: they take one by their place.
  const colors = top.map((l, i) => fillOf(by === 'merchant' ? { ...lookOfLine(l)!, color: PLACES[i] } : lookOfLine(l)))
  const columns = cur.months.map((m, i) => {
    const parts = top.map((l, n) => ({ key: lookOfLine(l)!.id, value: size(l.months[i]?.money_out), color: colors[n]! }))
    // The rest is drawn only, never written: the difference of two geometry numbers.
    const rest = Math.max(0, size(m.money_out) - parts.reduce((s, p) => s + p.value, 0))
    const named = top.filter((l) => size(l.months[i]?.money_out) > 0).map((l) => `${lineName(l, by)} ${formatAmount(l.months[i]!.money_out.amount)}`)
    if (beforeData(m.month, historyFrom)) return { key: m.month, label: shortMonth(m.month), short: shortMonth(m.month).slice(0, 1), segments: [], readout: `${monthLabel(m.month)}: no transactions imported` }
    return {
      key: m.month,
      label: shortMonth(m.month),
      short: shortMonth(m.month).slice(0, 1),
      strong: m.month === month,
      segments: [...parts, { key: 'rest', value: rest, color: 'var(--tone-slate-fill)', pale: true }],
      readout: [`${monthLabel(m.month)}: ${formatAmount(m.money_out.amount)} ${cur.currency}`, ...named].join(', '),
    }
  })
  return (
    <Section
      title="Twelve months"
      className="lg:col-span-7"
    >
      {canMerchants && (
        <SegmentedControl
          label="Stack the months by"
          className="mb-3"
          value={by}
          onChange={setBy}
          segments={[
            { key: 'category', label: 'By category' },
            { key: 'merchant', label: 'By merchant' },
          ]}
        />
      )}
      <ColumnChart name={`Money spent in each of the twelve months to ${monthLabel(month)}, by ${by}, in ${cur.currency}`} columns={columns} />
      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {top.map((l, n) => (
          <li key={lookOfLine(l)!.id} className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-[3px]" style={{ backgroundColor: colors[n] }} />
            <NamedIcon name={lookOfLine(l)!.icon} className="size-3.5" />
            {lineName(l, by)}
          </li>
        ))}
        <li className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-[3px] border border-border-control" />
          Everything else
        </li>
      </ul>
    </Section>
  )
}

const more = (to: GroupBy, month: string, words: string) => (
  <Link to="/spending/by" search={{ group: to, month }} className={cardLinkClass}>
    {words}
    <ChevronRight aria-hidden className="size-3.5" />
  </Link>
)

/** Cash: money that left the account and was not spent in a shop. */
export function SetApart({ cur }: { cur: SpendingCurrency }) {
  if (cur.set_apart.length === 0) return null
  return (
    <ul data-testid="set-apart" className="mt-3 space-y-1 border-t border-border pt-3 text-xs text-muted-foreground">
      <li>Set apart, and part of the total:</li>
      {cur.set_apart.map((l: SpendingLine) => (
        <li key={l.kind} className="flex flex-wrap justify-between gap-2">
          <span>{KIND_NAMES[l.kind!] ?? l.kind}</span>
          <Amount amount={l.money_out.amount} currency={l.money_out.currency} />
        </li>
      ))}
    </ul>
  )
}

/** The category lines shown together: top-level ones and those without a category, largest first. */
export function categoryLines(cur: SpendingCurrency): SpendingLine[] {
  const lines = cur.lines.filter((l) => !l.parent_id)
  if (size(cur.uncategorised.money_out) > 0 || size(cur.uncategorised.money_back) > 0) lines.push(cur.uncategorised)
  return lines.filter((l) => size(l.money_out) > 0).sort((a, b) => size(b.money_out) - size(a.money_out))
}

function Budgets({ items, month }: { items: Budget[]; month: string }) {
  const rank = { over: 0, near: 1, ok: 2 } as const
  const judged = items.filter((b) => b.standing).sort((a, b) => rank[a.standing!.state] - rank[b.standing!.state])
  const n = (s: keyof typeof rank) => judged.filter((b) => b.standing!.state === s).length
  return (
    <Section
      title="Budgets"
      className="lg:col-span-5"
      action={
        <Link to="/spending/budgets" search={{ month }} className={cardLinkClass}>
          All budgets
          <ChevronRight aria-hidden className="size-3.5" />
        </Link>
      }
    >
      {judged.length === 0 ? (
        <p className="text-small text-muted-foreground">
          No budgets yet. A budget is what you want to spend in a month on a category or a label, and shows here how far the month has got.
        </p>
      ) : (
        <>
          <p className="-mt-2 mb-3 text-xs text-muted-foreground">
            {n('over')} over, {n('near')} close, {n('ok')} with room
          </p>
          <ul className="divide-y divide-border">
            {judged.slice(0, 4).map((b) => (
              <li key={b.id} className="py-2.5">
                <BudgetRow budget={b} />
              </li>
            ))}
          </ul>
        </>
      )}
    </Section>
  )
}

/** What was left out of the figures as moved between own accounts, by whom, and the payments behind it. */
function LeftOutNote({ data, cur }: { data: Spending; cur: SpendingCurrency }) {
  useGhost()
  const left = cur.own_transfers_left_out
  if (!left || !/[1-9]/.test(left.money_out.amount)) return null
  const ai = left.by_assistant.money_out.amount
  const who = !/[1-9]/.test(ai) ? 'by you' : ai === left.money_out.amount ? 'by the assistant' : `${formatAmount(ai)} ${cur.currency} of it by the assistant, the rest by you`
  return (
    <li data-testid="left-out">
      {formatAmount(left.money_out.amount)} {cur.currency} moved between your own accounts is left out, {who}.{' '}
      <Link to="/transactions" search={{ transfer: 'left_out', from: data.from + '-01', to: data.through }} className="font-medium text-link underline">
        See them
      </Link>
    </li>
  )
}

/** Why the figures may not be the whole picture. */
export function Caveats({ data, cur, month }: { data: Spending; cur?: SpendingCurrency; month: string }) {
  const c = data.coverage
  const late = c.history_from && c.history_from > month + '-01'
  return (
    <ul className="space-y-1 text-xs text-muted-foreground empty:hidden">
      {c.stale_accounts > 0 && (
        <li>
          {c.stale_accounts} of {c.accounts} accounts have not been fetched recently, so payments may be missing.
        </li>
      )}
      {late && <li>Transactions start on {c.history_from}; what was paid before is not counted.</li>}
      {cur && <LeftOutNote data={data} cur={cur} />}
      {!!cur?.possible_own_transfers && (
        <li>
          {cur.possible_own_transfers === 1 ? '1 payment looks like a move between your own accounts and still counts.' : `${formatCount(cur.possible_own_transfers)} payments look like moves between your own accounts and still count.`}{' '}
          <Link to="/transactions" search={{ transfer: 'possible' }} className="font-medium text-link underline">
            Check them
          </Link>
        </li>
      )}
    </ul>
  )
}

export function NothingSpent({ data, month }: { data: Spending; month: string }) {
  const noBank = data.coverage.accounts === 0
  return (
    <EmptyState id="nothing-spent" level={2} icon={ChartColumn} title={noBank ? 'No transactions yet' : `Nothing spent in ${monthLabel(month)}`}>
      {noBank ? (
        <>
          Spending is worked out from your bank transactions.{' '}
          <Link to="/connections" className="font-medium text-link underline">
            Connect a bank
          </Link>{' '}
          and it appears here by category, label and merchant.
        </>
      ) : (
        'Booked payments of this month appear here by category, label and merchant.'
      )}
    </EmptyState>
  )
}

/** The month and currency a spending page shows, from its address. */
export function useMonth(month: string | undefined, today: string) {
  const max = today.slice(0, 7)
  const shown = month && month <= max ? month : max
  return { month: shown, max, current: shown === max }
}

export function SpendingPage({ month: asked, currency }: { month?: string; currency?: string }) {
  const me = useMe()
  if (!me.data) return <QueryState query={me} label="Spending">{() => null}</QueryState>
  return <Overview month={asked} currency={currency} today={me.data.reporting.today} grants={me.data.grants} />
}

function Overview({ month: asked, currency, today, grants }: { month?: string; currency?: string; today: string; grants: string[] }) {
  const navigate = useNavigate()
  const { month, max, current } = useMonth(asked, today)
  const canMerchants = holds(grants, 'merchants:read')
  const year = useSpending(shiftMonth(month, -11), month)
  const one = useSpending(month, month)
  const labels = useSpending(month, month, 'label')
  const merchants = useSpending(month, month, 'merchant', canMerchants)
  const budgets = useBudgets(month)
  const go = (search: { month?: string; currency?: string }) => void navigate({ to: '/spending', search: { month, currency, ...search }, replace: true })

  return (
    <div className="space-y-4">
      <PageHeader
        title="Spending"
        description={SPENDING_WORDS}
        actions={
          <>
            <SpendingTabs current="overview" month={month} />
            <MonthNav month={month} max={max} onChange={(m) => go({ month: m })} />
          </>
        }
      />
      <QueryState query={one} label="spending" stamp="none">
        {(data) => {
          const code = data.currencies.find((c) => c.currency === currency)?.currency ?? data.currencies[0]?.currency
          const cur = data.currencies.find((c) => c.currency === code)
          if (!cur) return <NothingSpent data={data} month={month} />
          const yearCur = year.data?.currencies.find((c) => c.currency === code)
          // Usual figures come from the twelve months, whose last month is this one.
          const usual = new Map((yearCur?.lines ?? []).map((l) => [l.category!.id, l.change]))
          const categories = categoryLines(cur).map((l) => ({ ...l, change: l.category ? (usual.get(l.category.id) ?? null) : (yearCur?.uncategorised.change ?? null) }))
          const labelCur = labels.data?.currencies.find((c) => c.currency === code)
          const merchantCur = merchants.data?.currencies.find((c) => c.currency === code)
          return (
            <>
              <CurrencyPick currencies={data.currencies} value={cur.currency} onChange={(c) => go({ currency: c })} />
              <Caveats data={data} cur={cur} month={month} />
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <Hero data={data} cur={cur} month={month} current={current} />
                <Section title="By category" className="lg:col-span-5" action={more('category', month, `All ${categories.length}`)}>
                  <LineList lines={categories.slice(0, TOP)} max={largest(categories)} by="category" month={month} sub="usual" />
                  <SetApart cur={cur} />
                </Section>
                {yearCur ? <TwelveMonths cur={yearCur} month={month} canMerchants={canMerchants} historyFrom={year.data?.coverage.history_from ?? null} /> : <div className="lg:col-span-7">{<QueryState query={year} label="the twelve months">{() => null}</QueryState>}</div>}
                {budgets.data ? (
                  <Budgets items={budgets.data.items.filter((b) => b.currency === cur.currency)} month={month} />
                ) : (
                  <div className="lg:col-span-5">
                    <QueryState query={budgets} label="budgets">{() => null}</QueryState>
                  </div>
                )}
                <Section title="By label" className="lg:col-span-6" action={more('label', month, 'All labels')}>
                  <p className="-mt-2 mb-3 text-xs text-muted-foreground">A payment can carry several, so these do not add up.</p>
                  {labelCur?.lines.length ? (
                    <LineList lines={labelCur.lines.slice(0, 6)} by="label" month={month} />
                  ) : (
                    <p className="text-small text-muted-foreground">No labelled payments this month. Labels you put on transactions gather here.</p>
                  )}
                </Section>
                {canMerchants && (
                  <Section title="By merchant" className="lg:col-span-6" action={more('merchant', month, 'All merchants')}>
                    <p className="-mt-2 mb-3 text-xs text-muted-foreground">Every branch counts under its brand.</p>
                    {merchantCur?.lines.length ? (
                      <LineList lines={merchantCur.lines.slice(0, 6)} by="merchant" month={month} />
                    ) : (
                      <p className="text-small text-muted-foreground">No payment has a merchant yet. Merchants recognised on your transactions gather here.</p>
                    )}
                  </Section>
                )}
              </div>
            </>
          )
        }}
      </QueryState>
    </div>
  )
}

import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowLeft, Palette, Pencil } from 'lucide-react'
import { Card, Section, cardLinkClass } from '@/components/card'
import { PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { Button } from '@/components/ui/button'
import { ColumnChart } from '@/components/charts'
import { Amount, DateText } from '@/components/formatted'
import { Money } from '@/components/money'
import { formatAmount } from '@/lib/format'
import { useGhost } from '@/lib/ghost'
import { holds, useMe } from '@/lib/auth'
import { usePagedList } from '@/lib/paged'
import { LabelChip } from '@/components/marks'
import { TxMark } from '@/features/bank-data/tx-mark'
import { payee } from '@/features/bank-data/transactions-model'
import { monthLabel, shiftMonth } from '@/features/month/month'
import { bankDataKey } from '@/features/bank-data/api'
import type { BankTransaction } from '@/features/bank-data/types'
import { useAllDefinitions } from '@/features/organisation/api'
import { BudgetRow } from '@/features/budgets/budget-row'
import { useBudgets, useSpending, type Narrow } from './api'
import { daysIn, fillOf, lookOfLine, monthName, NONE_NAMES, payments, shortMonth, size } from './model'
import { LineList, Mark, MonthNav } from './parts'
import { useMonth } from './spending-page'
import type { GroupBy, Look } from './types'

export interface GroupSearch {
  month?: string
  from?: string
  /** The currency of the line that led here; currencies are never added together. */
  currency?: string
}

export function GroupPage(props: { group: GroupBy; id: string } & GroupSearch) {
  const me = useMe()
  if (!me.data) return <QueryState query={me} label="Spending">{() => null}</QueryState>
  return <Group {...props} today={me.data.reporting.today} grants={me.data.grants} />
}

/** The payments behind a line: the transaction list narrowed to the group and the months, only what counts. */
function Payments({ group, id, from, to, currency, count }: { group: GroupBy; id: string; from: string; to: string; currency?: string; count: number }) {
  const list = usePagedList<BankTransaction>([...bankDataKey, 'transactions', 'spending'], '/api/v1/transactions', {
    [`${group}_id`]: id,
    'date[gte]': from + '-01',
    'date[lte]': `${to}-${String(daysIn(to)).padStart(2, '0')}`,
    // What the line counted: what the cash flow counts, in one currency, and by category or merchant without the
    // payments set apart (cash and own transfers).
    counted: 'true',
    set_apart: group === 'label' ? undefined : 'false',
    currency,
  })
  return (
    <Section title={count === 1 ? 'The 1 payment' : `The ${count} payments`} flush>
      <QueryState query={list} label="the payments" stamp="none" bare>
        {(rows) => (
          <>
            <ul data-testid="group-payments" className="divide-y divide-border border-t border-border">
              {rows.map((t) => {
                const name = payee(t)
                return (
                  <li key={t.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5 sm:px-5">
                    <TxMark t={t} />
                    <div className="min-w-0 flex-1">
                      <Link to="/transactions/$id" params={{ id: t.id }} className="block text-sm font-semibold [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                        {name}
                      </Link>
                      <DateText value={t.date ?? ''} className="text-xs text-muted-foreground" />
                    </div>
                    {t.presentation.labels.length > 0 && (
                      <span className="flex flex-wrap gap-1.5">
                        {t.presentation.labels.map((l) => (
                          <LabelChip key={l.id} label={l} />
                        ))}
                      </span>
                    )}
                    <Money amount={t.amount.amount} currency={t.amount.currency} signed direction className="text-small" />
                  </li>
                )
              })}
            </ul>
            {list.hasNextPage && (
              <div className="p-4">
                <Button variant="outline" size="sm" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
                  Show more
                </Button>
              </div>
            )}
          </>
        )}
      </QueryState>
    </Section>
  )
}

function Group({ group, id, month: asked, from: askedFrom, currency: askedCurrency, today, grants }: { group: GroupBy; id: string; today: string; grants: string[] } & GroupSearch) {
  useGhost()
  const navigate = useNavigate()
  const { month, max, current } = useMonth(asked, today)
  const from = askedFrom && askedFrom < month ? askedFrom : month
  const narrow: Narrow = { [`${group}_id`]: id }
  const year = useSpending(shiftMonth(month, -11), month, group, true, narrow)
  const span = useSpending(from, month, group, true, narrow)
  const canMerchants = holds(grants, 'merchants:read')
  const second = useSpending(from, month, group === 'merchant' ? 'category' : 'merchant', group === 'merchant' || canMerchants, narrow)
  const labels = useSpending(from, month, 'label', group !== 'label', narrow)
  const budgets = useBudgets(month, group !== 'merchant')
  const definitions = useAllDefinitions(group === 'label' ? 'label' : 'category', undefined, group !== 'merchant')
  const go = (m: string) => void navigate({ to: '/spending/$group/$id', params: { group, id }, search: { month: m }, replace: true })
  const spanText = from === month ? monthName(month) : `${monthLabel(from)} to ${monthLabel(month)}`

  return (
    <div className="space-y-4">
      <Link to="/spending" search={{ month }} className={cardLinkClass}>
        <ArrowLeft aria-hidden className="size-3.5" />
        Spending
      </Link>
      <QueryState query={year} label="spending" stamp="none">
        {(data) => {
          const cur = data.currencies.find((c) => c.currency === askedCurrency) ?? data.currencies[0]
          const own = data.currencies.flatMap((c) => c.lines).find((l) => lookOfLine(l)?.id === id)
          const def = definitions.items.find((d) => d.id === id)
          const look: Look | undefined = (own && lookOfLine(own)) ?? def
          const name = id === 'none' ? NONE_NAMES[group] : (look?.name ?? 'Merchant')
          const inSpan = span.data?.currencies.find((c) => c.currency === cur?.currency)
          const budget = budgets.data?.items.find((b) => (group === 'label' ? b.label : b.category)?.id === id && (!cur || b.currency === cur.currency))
          const limit = budget?.amount
          return (
            <>
              <PageHeader
                title={
                  <span className="flex items-center gap-3">
                    <Mark look={look} by={group} />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
                  </span>
                }
                actions={
                  <>
                    <MonthNav month={month} max={max} onChange={go} />
                    {group !== 'merchant' && id !== 'none' && (
                      <Button variant="outline" asChild>
                        <Link to="/organisation" search={group === 'label' ? { kind: 'label' } : {}}>
                          <Palette aria-hidden className="size-4" />
                          Colour and icon
                        </Link>
                      </Button>
                    )}
                  </>
                }
              />
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <div className="space-y-4 lg:col-span-8">
                  <Card className="p-4 sm:p-5">
                    <h2 className="text-xs font-medium text-muted-foreground">
                      Spent in {spanText}
                      {current && ' so far'}
                    </h2>
                    {cur ? (
                      <>
                        <div className="flex flex-wrap items-end justify-between gap-2">
                          <div className="@container min-w-0 flex-1">
                            {inSpan ? <Money amount={inSpan.money_out.amount} currency={cur.currency} size="hero" /> : <p className="text-sm">Nothing spent.</p>}
                          </div>
                          {inSpan?.average && (
                            <p className="text-small text-muted-foreground">
                              {payments(inSpan.payments)}, {formatAmount(inSpan.average.amount)} on average
                            </p>
                          )}
                        </div>
                        <ColumnChart
                          className="mt-3"
                          name={`${name}: money spent in each of the twelve months to ${monthLabel(month)}, in ${cur.currency}`}
                          line={limit ? { value: size(limit), label: `Budget ${formatAmount(limit.amount)}` } : undefined}
                          columns={cur.months.map((m) => {
                            const chosen = m.month >= from
                            return {
                              key: m.month,
                              label: shortMonth(m.month),
                              short: shortMonth(m.month).slice(0, 1),
                              strong: chosen,
                              under: formatAmount(m.money_out.amount),
                              segments: [{ key: 'spent', value: size(m.money_out), color: fillOf(look), pale: !chosen }],
                              readout: `${monthLabel(m.month)}: ${formatAmount(m.money_out.amount)} ${cur.currency}`,
                            }
                          })}
                        />
                      </>
                    ) : (
                      <p className="mt-1 text-small text-muted-foreground">Nothing spent here in the twelve months to {monthLabel(month)}.</p>
                    )}
                  </Card>
                  <Payments group={group} id={id} from={from} to={month} currency={cur?.currency} count={inSpan?.count ?? 0} />
                </div>
                <div className="space-y-4 lg:col-span-4">
                  {group !== 'merchant' && id !== 'none' && budgets.data && (
                    <Section
                      title="Budget"
                      action={
                        <Link to="/spending/budgets" search={{ month, ...(budget ? { edit: budget.id } : { add: id }) }} className={cardLinkClass}>
                          {budget ? 'Change' : 'Set a budget'}
                          <Pencil aria-hidden className="size-3.5" />
                        </Link>
                      }
                    >
                      {budget ? <BudgetRow budget={budget} /> : <p className="text-small text-muted-foreground">No budget here. One says how much you want to spend in a month.</p>}
                    </Section>
                  )}
                  {(group === 'merchant' || canMerchants) && (
                    <Section title={group === 'merchant' ? 'In which categories' : 'Where'}>
                      {second.data?.currencies[0]?.lines.length ? (
                        <LineList lines={second.data.currencies[0].lines.filter((l) => !l.parent_id).slice(0, 8)} by={group === 'merchant' ? 'category' : 'merchant'} month={month} from={from} />
                      ) : (
                        <p className="text-small text-muted-foreground">Nothing to show for these months.</p>
                      )}
                    </Section>
                  )}
                  {group !== 'label' && (
                    <Section title="With which labels">
                      {labels.data?.currencies[0]?.lines.length ? (
                        <LineList lines={labels.data.currencies[0].lines.slice(0, 8)} by="label" month={month} from={from} />
                      ) : (
                        <p className="text-small text-muted-foreground">None of these payments carries a label.</p>
                      )}
                    </Section>
                  )}
                  {data.currencies.length > 1 && (
                    <Section title="In other currencies">
                      <ul className="space-y-1 text-small">
                        {(span.data?.currencies ?? []).filter((c) => c.currency !== cur?.currency).map((c) => (
                          <li key={c.currency}>
                            <Link to="/spending/$group/$id" params={{ group, id }} search={{ month, currency: c.currency }} className="hover:underline">
                              <Amount amount={c.money_out.amount} currency={c.currency} />
                            </Link>
                          </li>
                        ))}
                      </ul>
                    </Section>
                  )}
                </div>
              </div>
            </>
          )
        }}
      </QueryState>
    </div>
  )
}

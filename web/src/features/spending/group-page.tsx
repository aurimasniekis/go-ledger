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
import { daysIn, fillOf, lookOfLine, monthName, NONE_NAMES, payments, shortMonth, size, beforeData } from './model'
import { CameBack, LineList, Mark, MonthNav } from './parts'
import { useMonth } from './spending-page'
import type { GroupBy, Look, Spending } from './types'

/** `category_id`, `label_id`, `merchant_id`: what the line that led here was already narrowed to. */
export interface GroupSearch extends Narrow {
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

const NARROWED: [GroupBy, keyof Narrow, string, string][] = [
  ['category', 'category_id', 'in', 'with no category'],
  ['label', 'label_id', 'labelled', 'with no label'],
  ['merchant', 'merchant_id', 'at', 'with no merchant'],
]

/** Says what else the page is narrowed to, by name, with the way to the whole group. */
function Within({ by, words, none, id, from, to, narrow }: { by: GroupBy; words: string; none: string; id: string; from: string; to: string; narrow: Narrow }) {
  const data = useSpending(from, to, by, id !== 'none', narrow).data
  const line = data?.currencies.flatMap((c) => c.lines).find((l) => lookOfLine(l)?.id === id)
  return <>{id === 'none' ? none : `${words} ${(line && lookOfLine(line)?.name) ?? '…'}`}</>
}

/** The payments behind a line: the transaction list narrowed to the group and the months, only what counts. */
function Payments({ narrow, from, to, currency, count }: { narrow: Narrow; from: string; to: string; currency?: string; count: number }) {
  const list = usePagedList<BankTransaction>([...bankDataKey, 'transactions', 'spending'], '/api/v1/transactions', {
    ...narrow,
    'date[gte]': from + '-01',
    'date[lte]': `${to}-${String(daysIn(to)).padStart(2, '0')}`,
    // What the line counted: what the cash flow counts, in one currency, and by category or merchant without the
    // payments set apart (cash and own transfers).
    counted: 'true',
    set_apart: narrow.category_id || narrow.merchant_id ? 'false' : undefined,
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

/** The lines of the currency shown, never of another. */
const linesOf = (data: Spending | undefined, currency: string | undefined) => data?.currencies.find((c) => c.currency === currency)?.lines ?? []

function Group({ group, id, month: asked, from: askedFrom, currency: askedCurrency, category_id, label_id, merchant_id, today, grants }: { group: GroupBy; id: string; today: string; grants: string[] } & GroupSearch) {
  useGhost()
  const navigate = useNavigate()
  const { month, max, current } = useMonth(asked, today)
  const from = askedFrom && askedFrom < month ? askedFrom : month
  // What the line that led here was narrowed to; the page's own group is its own.
  const within: Narrow = Object.fromEntries(Object.entries({ category_id, label_id, merchant_id }).filter(([k, v]) => v && k !== `${group}_id`))
  const narrow: Narrow = { ...within, [`${group}_id`]: id }
  const narrowed = NARROWED.filter(([, key]) => within[key])
  const year = useSpending(shiftMonth(month, -11), month, group, true, narrow)
  const span = useSpending(from, month, group, true, narrow)
  const canMerchants = holds(grants, 'merchants:read')
  const second = useSpending(from, month, group === 'merchant' ? 'category' : 'merchant', group === 'merchant' || canMerchants, narrow)
  const labels = useSpending(from, month, 'label', group !== 'label', narrow)
  const budgets = useBudgets(month, group !== 'merchant')
  const definitions = useAllDefinitions(group === 'label' ? 'label' : 'category', undefined, group !== 'merchant')
  const go = (m: string) => void navigate({ to: '/spending/$group/$id', params: { group, id }, search: { month: m, ...within }, replace: true })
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
              {narrowed.length > 0 && (
                <p data-testid="narrowed" className="text-small text-muted-foreground">
                  Only the payments{' '}
                  {narrowed.map(([by, key, words, none], i) => (
                    <span key={key}>
                      {i > 0 && ' and '}
                      <Within by={by} words={words} none={none} id={within[key]!} from={from} to={month} narrow={narrow} />
                    </span>
                  ))}
                  .{' '}
                  <Link to="/spending/$group/$id" params={{ group, id }} search={{ month }} className="font-medium text-link underline">
                    Show all of them
                  </Link>
                </p>
              )}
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
                          <div className="@container min-w-0 flex-1 max-sm:basis-full">
                            {inSpan ? <Money amount={inSpan.money_out.amount} currency={cur.currency} size="hero" /> : <p className="text-sm">Nothing spent.</p>}
                            {inSpan && <CameBack money={inSpan.money_back} />}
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
                            if (beforeData(m.month, data.coverage.history_from))
                              return { key: m.month, label: shortMonth(m.month), short: shortMonth(m.month).slice(0, 1), segments: [], readout: `${monthLabel(m.month)}: no transactions imported` }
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
                  <Payments narrow={narrow} from={from} to={month} currency={cur?.currency} count={inSpan?.count ?? 0} />
                </div>
                <div className="space-y-4 lg:col-span-4">
                  {group !== 'merchant' && id !== 'none' && narrowed.length === 0 && budgets.data && (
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
                  {(group === 'merchant' || canMerchants) && !within[group === 'merchant' ? 'category_id' : 'merchant_id'] && (
                    <Section title={group === 'merchant' ? 'In which categories' : 'Where'}>
                      {linesOf(second.data, cur?.currency).length ? (
                        <LineList lines={linesOf(second.data, cur?.currency).filter((l) => !l.parent_id).slice(0, 8)} by={group === 'merchant' ? 'category' : 'merchant'} month={month} from={from} within={narrow} />
                      ) : (
                        <p className="text-small text-muted-foreground">Nothing to show for these months.</p>
                      )}
                    </Section>
                  )}
                  {group !== 'label' && !within.label_id && (
                    <Section title="With which labels">
                      {linesOf(labels.data, cur?.currency).length ? (
                        <LineList lines={linesOf(labels.data, cur?.currency).slice(0, 8)} by="label" month={month} from={from} within={narrow} />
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
                            <Link to="/spending/$group/$id" params={{ group, id }} search={{ month, currency: c.currency, ...within }} className="hover:underline">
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

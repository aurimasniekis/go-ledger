import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import type { UseQueryResult } from '@tanstack/react-query'
import { Banknote, ChevronRight, Landmark, Sparkles, Split } from 'lucide-react'
import { Chip, StatusPill } from '@/components/chips'
import { Amount, DateText } from '@/components/formatted'
import { IconBox, Section } from '@/components/card'
import { Money } from '@/components/money'
import { FailedState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import { StatusBadge } from '@/components/status-badge'
import { cn } from '@/lib/utils'
import { kindIcon } from '@/features/commitments/kind-icon'
import { isZeroAmount, monthLabel } from '@/features/month/month'
import type { OutlookCurrency } from '@/features/outlook/types'
import { About, BankChip, EstimateChip, OldBankChip } from './chips'
import { countedIncomes, hasFee, lowestNow, notCountedText, paymentsOf, plural, shortDay, shown } from './model'
import { DayBlock, SumRow, Together } from './open-row'
import { PendingList } from './pending-list'
import type { EstimateCurrency, EstimateIncome, EstimatePayment, Money as MoneyT, OutlookItem, OutlookItems } from './types'

export interface ListProps {
  asOf: string
  until: string
  /** The items of the outlook's totals, for every currency. */
  items: Pick<UseQueryResult<OutlookItems>, 'data' | 'error' | 'isError' | 'refetch'>
  /** Opens "Paid from…"; undefined where the caller may not change it, or there is no income to choose. */
  onPaidFrom?: (p: EstimatePayment, trigger: HTMLElement) => void
}

const Sum = ({ m, about = false }: { m: MoneyT; about?: boolean }) => (
  <>
    {about && <About />}
    <Money amount={m.amount} currency={m.currency} size="stat" fit alignEnd />
  </>
)
const Whole = ({ m, about = false }: { m: MoneyT; about?: boolean }) => (
  <span className="ml-auto max-w-full text-right">
    {about && <About />}
    <Money amount={m.amount} currency={m.currency} size="inline" fit alignEnd />
  </span>
)

/** Which salary pays it, as a button: "Paid from…", or the salary somebody chose. */
export function PaidFromButton({ payment: p, asOf, onPaidFrom }: { payment: EstimatePayment; asOf: string; onPaidFrom?: ListProps['onPaidFrom'] }) {
  const chosen = p.paid_from
  const words = !chosen
    ? 'Paid from…'
    : chosen.income_id
      ? 'Paid from ' + chosen.income_name + (p.salary_date ? ', ' + shortDay(p.salary_date, asOf) : '') + (chosen.scope === 'once' ? ', this time' : '')
      : 'By its date, this time'
  if (!onPaidFrom) return chosen ? <p className="mt-1 text-xs text-muted-foreground">{words}</p> : null
  return (
    <button
      type="button"
      onClick={(e) => onPaidFrom(p, e.currentTarget)}
      aria-label={words + ' (' + p.name + ', due ' + p.due_date + ')'}
      className="mt-1 inline-flex min-h-6 max-w-full items-center gap-1 rounded-sm text-left text-xs font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-lg:min-h-11"
    >
      <Split aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0">{words}</span>
    </button>
  )
}

const ROW = 'relative border-t border-border py-3 first:border-t-0'
const NAME = 'block rounded-sm text-small leading-5 font-semibold [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
const FACT = 'text-xs text-muted-foreground'

function Row({ date, icon, name, facts, figure, state, children }: { date: string; icon: ReactNode; name: ReactNode; facts: ReactNode; figure: ReactNode; state: ReactNode; children?: ReactNode }) {
  return (
    <li className={ROW}>
      <div className="flex items-start gap-3 @max-[10rem]:flex-wrap">
        <div className="pt-0.5">
          <DayBlock date={date} />
        </div>
        <span className="@max-[34rem]:hidden">{icon}</span>
        <div className="@container flex min-w-0 flex-1 flex-wrap items-start gap-x-3 gap-y-1 @max-[10rem]:min-w-full">
          <div className="min-w-[min(8rem,100%)] flex-1">
            {name}
            {facts}
          </div>
          <div data-row-figure className="ml-auto flex max-w-full flex-col items-end gap-1 text-right">
            {figure}
            {state}
          </div>
        </div>
      </div>
      {children}
    </li>
  )
}

function ItemRow({ item: i, payment, asOf, onPaidFrom }: { item: OutlookItem; payment?: EstimatePayment; asOf: string; onPaidFrom?: ListProps['onPaidFrom'] }) {
  const linked = i.payments.filter((p) => p.state === 'linked')
  const suggested = i.payments.filter((p) => p.state === 'suggested')
  const partly = !isZeroAmount(i.paid.amount)
  return (
    <Row
      date={i.due_date}
      icon={<IconBox icon={kindIcon(i.kind)} size="md" className="bg-surface text-muted-foreground" />}
      name={
        <Link to="/commitments/$id" params={{ id: i.commitment_id }} className={NAME}>
          {i.name}
        </Link>
      }
      figure={<Money amount={i.outstanding.amount} currency={i.outstanding.currency} className="text-sm" fit alignEnd />}
      state={<StatusPill status={partly ? 'partially_paid' : i.state} timing={partly && i.state === 'overdue' ? 'overdue' : null} />}
      facts={
        <>
          {i.last_payments.length > 0 && (
            <p className={FACT}>
              {i.last_account ? 'Last paid from ' + i.last_account.name + ': ' : 'Last paid: '}
              {i.last_payments.map((p, n) => (
                <span key={p.date + n} className={n > 1 ? 'sr-only' : undefined}>
                  {n > 0 && ', '}
                  <Amount amount={p.amount.amount} currency={p.amount.currency} /> on <DateText value={p.date} />
                </span>
              ))}
            </p>
          )}
          {partly && (
            <p className={FACT}>
              <Amount amount={i.paid.amount} currency={i.paid.currency} /> of <Amount amount={i.amount.amount} currency={i.amount.currency} /> paid
              {linked.length > 0 && (
                <>
                  {' '}
                  on{' '}
                  {linked.map((p, n) => (
                    <span key={p.id}>
                      {n > 0 && ', '}
                      <DateText value={p.date} />
                    </span>
                  ))}
                </>
              )}
            </p>
          )}
          {i.planned_date && (
            <p className="mt-1">
              <StatusBadge timing={null} status="deferred" label={(i.plan_missed ? 'Plan missed, was ' : 'Planned for ') + i.planned_date} />
            </p>
          )}
          {!isZeroAmount(i.planned_fees.amount) && (
            <p className={FACT}>
              Plus <Amount amount={i.planned_fees.amount} currency={i.planned_fees.currency} /> of planned fees, listed on their own
            </p>
          )}
          <div className="flex flex-wrap gap-x-4">
            {payment && <PaidFromButton payment={payment} asOf={asOf} onPaidFrom={onPaidFrom} />}
            {/* An overdue one can be months old: the monthly view of its month is where its payment is recorded. */}
            {i.state === 'overdue' && (
              <Link to="/month" search={{ month: i.due_date.slice(0, 7) }} className="mt-1 inline-flex min-h-6 items-center rounded-sm text-xs font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-lg:min-h-11">
                See {monthLabel(i.due_date.slice(0, 7))}
              </Link>
            )}
          </div>
        </>
      }
    >
      {suggested.map((p) => (
        <Link
          key={p.id}
          to="/matches"
          search={{ occurrence: i.occurrence_id }}
          className="mt-2 flex min-h-8 items-center gap-2 rounded-xl border border-dashed border-status-upcoming px-3 py-1.5 text-xs text-status-upcoming hover:bg-status-upcoming-bg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-lg:min-h-11 @min-[34rem]:ml-24"
        >
          <Sparkles aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            Paid already? <Amount amount={p.amount.amount} currency={p.amount.currency} /> on <DateText value={p.date} />
            {p.text ? ', ' + p.text : ''}. It still counts until you say so.
          </span>
          <ChevronRight aria-hidden className="size-3.5 shrink-0" />
        </Link>
      ))}
    </Row>
  )
}

/** The state of one income of the estimate, in words and with an icon. */
export function IncomeState({ income: i }: { income: EstimateIncome }) {
  if (i.not_counted === 'late') return <StatusPill status="overdue" timing={null} label="Late" />
  if (i.not_counted === 'not_checked') return <OldBankChip>Not checked</OldBankChip>
  if (i.not_counted !== null) return <Chip>Not counted</Chip>
  if (!isZeroAmount(i.arrived.amount)) return <StatusPill status="partially_paid" timing={null} label="Partly arrived" />
  return <StatusPill status="upcoming" timing={null} label="Expected" />
}

export function IncomeRow({ income: i, asOf, amount }: { income: EstimateIncome; asOf: string; amount: MoneyT }) {
  return (
    <Row
      date={i.expected_date}
      icon={<IconBox icon={Banknote} size="md" className="bg-surface text-muted-foreground" />}
      name={
        <Link to="/commitments/income/$id" params={{ id: i.income_id }} className={NAME}>
          {i.name}
        </Link>
      }
      figure={
        <span className="text-sm">
          {i.amount_kind === 'about' && <About />}
          <Money amount={amount.amount} currency={amount.currency} fit alignEnd />
        </span>
      }
      state={<IncomeState income={i} />}
      facts={
        <>
          <p className={FACT}>{i.not_counted ? notCountedText(i) : i.account ? 'To ' + i.account.name + ', ' + i.account.institution : ''}</p>
          {!isZeroAmount(i.arrived.amount) && (
            <p className={FACT}>
              <Amount amount={i.arrived.amount} currency={i.arrived.currency} /> of <Amount amount={i.amount.amount} currency={i.amount.currency} /> arrived
            </p>
          )}
          {i.counts_on !== null && i.counts_on !== i.expected_date && <p className={FACT}>Not here yet: it counts on {shortDay(i.counts_on, asOf)}</p>}
          {!isZeroAmount(i.in_question.amount) && (
            <p className="text-xs text-status-upcoming">
              A payment of <Amount amount={i.in_question.amount} currency={i.in_question.currency} /> waits for your answer and is not counted as still to come
            </p>
          )}
        </>
      }
    />
  )
}

/** The list behind Overdue or Upcoming, with the server's total under it. */
function ItemList({ state, currency, asOf, items, payments, onPaidFrom }: { state: OutlookItem['state']; currency: string; payments: Map<string, EstimatePayment> } & ListProps) {
  if (!items.data) {
    if (items.isError)
      return (
        <div className="py-3">
          <FailedState bare title="These items are not loaded" error={items.error} onRetry={() => void items.refetch()} />
        </div>
      )
    return (
      <div role="status" className="space-y-2 py-3">
        <span className="sr-only">Loading the items…</span>
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    )
  }
  const list = items.data.items.filter((i) => i.state === state && i.outstanding.currency === currency)
  const total = items.data.totals.find((t) => t.state === state && t.currency === currency)
  if (list.length === 0) return <p className="py-3 text-small text-muted-foreground">No items.</p>
  return (
    <>
      <ul>
        {list.map((i) => (
          <ItemRow key={i.occurrence_id} item={i} payment={payments.get(i.occurrence_id)} asOf={asOf} onPaidFrom={onPaidFrom} />
        ))}
      </ul>
      {total && (
        <Together words={plural(total.count, 'item') + ' together'}>
          <Whole m={total.amount} />
        </Together>
      )}
    </>
  )
}

/** Planned payments after the window, or the fees inside it: names and amounts of the estimate's own items. */
function PlanList({ payments, fees, asOf, total, words }: { payments: EstimatePayment[]; fees?: boolean; asOf: string; total: MoneyT; words: string }) {
  return (
    <>
      <ul>
        {payments.map((p) => (
          <Row
            key={p.occurrence_id}
            date={p.date}
            icon={<IconBox icon={Split} size="md" className="bg-surface text-muted-foreground" />}
            name={
              <Link to="/commitments/$id" params={{ id: p.commitment_id }} className={NAME}>
                {p.name}
              </Link>
            }
            facts={
              <p className={FACT}>
                Due <DateText value={p.due_date} />
                {p.planned_date && (
                  <>
                    , planned for <DateText value={p.planned_date} />
                  </>
                )}
                {!fees && hasFee(p) && (
                  <>
                    , with a fee of <Amount amount={p.planned_fees.amount} currency={p.planned_fees.currency} />
                  </>
                )}
              </p>
            }
            figure={<Money amount={(fees ? p.planned_fees : p.amount).amount} currency={p.amount.currency} className="text-sm" fit alignEnd />}
            state={<Chip>{fees ? 'Fee' : 'Later, ' + shortDay(p.date, asOf)}</Chip>}
          />
        ))}
      </ul>
      <Together words={words}>
        <Whole m={total} />
      </Together>
    </>
  )
}

/** What the bank booked for days still to come: the days of the estimate that have some, each leading to its transactions. */
function AheadList({ c, side, asOf, total }: { c: EstimateCurrency; side: 'in' | 'out'; asOf: string; total: MoneyT }) {
  const of = (d: EstimateCurrency['days'][number]) => shown(side === 'in' ? d.booked_ahead_in : d.booked_ahead_out)
  const days = c.days.filter(of)
  return (
    <>
      <ul>
        {days.map((d) => (
          <Row
            key={d.date}
            date={d.date}
            icon={<IconBox icon={Landmark} size="md" className="bg-surface text-muted-foreground" />}
            name={
              <Link to="/transactions" search={{ from: d.date, to: d.date, direction: side }} className={NAME}>
                Transactions of {shortDay(d.date, asOf)}
              </Link>
            }
            facts={<p className={FACT}>Already booked, dated after today</p>}
            figure={<Money amount={of(d)!.amount} currency={c.currency} className="text-sm" fit alignEnd />}
            state={<BankChip />}
          />
        ))}
      </ul>
      <Together words={plural(days.length, 'day') + ' together'}>
        <Whole m={total} />
      </Together>
    </>
  )
}

/**
 * What a currency's figures are made of (ADR-0127): the balance now, what goes out, what comes in and what stands
 * afterwards. Every total opens to the list behind it, and the list ends in the server's total. Without an estimate (no
 * income recorded, a bucket slice, or no grant for it) the lines are the outlook's alone and nothing is said about later.
 */
export function MadeOf({
  l,
  estimate: c,
  now,
  asOf,
  until,
  items,
  onPaidFrom,
  bare = false,
}: { l: OutlookCurrency; estimate?: EstimateCurrency; /** The words under Now: the accounts and the dates of their data. */ now: ReactNode; /** Inside a card that already has a heading. */ bare?: boolean } & ListProps) {
  const s = c?.standing ?? null
  const payments = new Map((c ? [...paymentsOf(c), ...c.planned_later.items] : []).map((p) => [p.occurrence_id, p]))
  const list = (state: OutlookItem['state']) => items.data?.items.filter((i) => i.state === state && i.outstanding.currency === l.currency)
  const overdue = list('overdue')
  const upcoming = list('upcoming')
  const next = upcoming?.[0]
  const incomes = c ? countedIncomes(c) : []
  const nextIncome = incomes[0]
  const p = l.planned_outflows
  const later = p && !isZeroAmount(p.deferred_beyond.amount) ? p.deferred_beyond : undefined
  const fees = p && !isZeroAmount(p.adjustments.amount) ? p.adjustments : undefined
  const aheadIn = shown(c?.booked_ahead_in)
  const aheadOut = shown(c?.booked_ahead_out)
  const shared = { asOf, until, items, onPaidFrom, payments, currency: l.currency }
  const added = s && [
    ['Booked since, in', s.booked_in, '+'],
    ['Booked since, out', s.booked_out, '−'],
    ['Payments you recorded since', s.recorded_payments, '−'],
    ...(s.pending_payments ? [['Paid, taken off the balance', s.pending_payments, '−'] as const] : []),
  ] as const
  const since = added?.filter(([, m]) => !isZeroAmount(m.amount)) ?? []
  const start = s ? s.start : l.balance
  const old = s ? s.stale && s.balance_from < asOf : l.stale_account_count > 0 && !!l.balance_as_of && l.balance_as_of < asOf
  const body = (
    <div className="@container" data-testid={'made-of-' + l.currency}>
      {start && (
        <SumRow testId="sum-now" sign={<Landmark className="size-3.5" />} title={old ? 'Last balance' : 'Now'} tag={old ? <OldBankChip /> : <BankChip />} words={<>{now}{s && since.length === 0 && ' · nothing booked since'}</>} figure={<Sum m={start} />} />
      )}
      {s && since.length > 0 && (
        <dl data-testid="booked-since" className="mb-3 space-y-1 rounded-xl bg-muted px-3 py-2 text-small @min-[34rem]:ml-10">
          <div className="flex flex-wrap justify-between gap-x-3">
            <dt className="text-muted-foreground">
              Reported by the bank, <DateText value={s.balance_from} />
            </dt>
            <dd>
              <Whole m={s.balance} />
            </dd>
          </div>
          {since.map(([label, m, sign]) => (
            <div key={label} className="flex flex-wrap justify-between gap-x-3">
              <dt className="text-muted-foreground">{label}</dt>
              <dd>
                <span aria-hidden>{sign} </span>
                <Whole m={m} />
              </dd>
            </div>
          ))}
        </dl>
      )}
      {!s && start && l.pending_payments && !isZeroAmount(l.pending_payments.amount.amount) && (
        <SumRow testId="sum-pending" sign="−" title="Paid, taken off the balance" words={plural(l.pending_payments.count, 'payment') + ' the balance does not have yet'} figure={<Sum m={l.pending_payments.amount} />}>
          <PendingList pending={l.pending_payments} />
        </SumRow>
      )}
      <SumRow
        testId="sum-overdue"
        sign="−"
        title="Overdue"
        tone={isZeroAmount(l.overdue.amount) ? undefined : 'text-status-overdue'}
        figure={<Sum m={l.overdue} />}
        words={overdue === undefined ? undefined : overdue.length === 0 ? 'Nothing is overdue' : plural(overdue.length, 'item') + (overdue.length === 1 ? ', due ' + overdue[0]!.due_date : ' since ' + shortDay(overdue[0]!.due_date, asOf)) + (c && !overdue.some((i) => i.planned_date) ? (overdue.length === 1 ? ', counts today' : ', count today') : '') + (old ? '. Paid already? The bank was not read.' : '')}
      >
        {isZeroAmount(l.overdue.amount) ? undefined : <ItemList state="overdue" {...shared} />}
      </SumRow>
      <SumRow
        testId="sum-upcoming"
        sign="−"
        title="Upcoming"
        figure={<Sum m={l.upcoming} />}
        words={upcoming === undefined ? undefined : upcoming.length === 0 ? 'Nothing more is due until ' + shortDay(until, asOf) : plural(upcoming.length, 'item') + ' until ' + shortDay(until, asOf) + (next ? ', next: ' + next.name + ' on ' + shortDay(next.due_date, asOf) : '')}
      >
        {isZeroAmount(l.upcoming.amount) ? undefined : <ItemList state="upcoming" {...shared} />}
      </SumRow>
      {later && (
        <SumRow testId="sum-later" sign="+" title={'Planned after ' + shortDay(until, asOf)} words="In the totals above, but you plan to pay it later" figure={<Sum m={later} />}>
          {c && c.planned_later.items.length > 0 ? <PlanList payments={c.planned_later.items} asOf={asOf} total={later} words={plural(c.planned_later.items.length, 'item') + ' together'} /> : undefined}
        </SumRow>
      )}
      {fees && (
        <SumRow testId="sum-fees" sign="−" title="Planned fees" words="Fees of your plans to pay later, on top of what is due" figure={<Sum m={fees} />}>
          {c && paymentsOf(c).some(hasFee) ? <PlanList fees payments={paymentsOf(c).filter(hasFee)} asOf={asOf} total={fees} words={plural(paymentsOf(c).filter(hasFee).length, 'fee') + ' together'} /> : undefined}
        </SumRow>
      )}
      {c && aheadOut && (
        <SumRow testId="sum-ahead-out" sign="−" title="Booked ahead, out" words="Booked by the bank with a date after today" figure={<Sum m={aheadOut} />}>
          <AheadList c={c} side="out" asOf={asOf} total={aheadOut} />
        </SumRow>
      )}
      {c && (
        <SumRow
          testId="sum-income"
          sign="+"
          title="Expected income"
          words={incomes.length === 0 ? 'None is counted until ' + shortDay(until, asOf) : plural(incomes.length, 'payment') + ', next: ' + nextIncome!.name + ' on ' + shortDay(nextIncome!.counts_on!, asOf)}
          figure={<Sum m={c.income} about={incomes.some((i) => i.amount_kind === 'about')} />}
        >
          {incomes.length === 0 ? undefined : (
            <>
              <ul>
                {incomes.map((i) => (
                  <IncomeRow key={i.income_id + i.scheduled_date} income={i} asOf={asOf} amount={i.counted} />
                ))}
              </ul>
              <Together words={plural(incomes.length, 'payment') + ' together'}>
                <Whole m={c.income} about={incomes.some((i) => i.amount_kind === 'about')} />
              </Together>
            </>
          )}
        </SumRow>
      )}
      {c && aheadIn && (
        <SumRow testId="sum-ahead-in" sign="+" title="Booked ahead, in" words="Booked by the bank with a date after today" figure={<Sum m={aheadIn} />}>
          <AheadList c={c} side="in" asOf={asOf} total={aheadIn} />
        </SumRow>
      )}
      {s && (
        <div data-testid="sum-afterwards" className="mt-1 rounded-xl border-2 border-dashed border-border-control p-3">
          <div className="@container flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-sm font-semibold">Afterwards, {shortDay(s.end.date, asOf)}</span>
            <EstimateChip />
            <span className="ml-auto max-w-full text-right @min-[32rem]:mr-7">
              <Sum m={s.end.amount} about={s.end.about} />
            </span>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Lowest on the way: {s.lowest.about && 'about '}
            <Amount amount={s.lowest.amount.amount} currency={s.lowest.amount.currency} /> {s.lowest.date === asOf ? ['today', lowestNow(c!, asOf)].filter(Boolean).join(', ') : 'on ' + shortDay(s.lowest.date, asOf)}
          </p>
          {s.payments_first && <PaymentsFirst c={c!} asOf={asOf} className="mt-1" />}
        </div>
      )}
    </div>
  )
  if (bare) return body
  return (
    <Section title="What it is made of" className={cn('min-w-0')}>
      <p className="-mt-3 mb-3 border-b border-border pb-3 text-xs text-muted-foreground">Each total opens to the list behind it</p>
      {body}
    </Section>
  )
}

/** The lower figure when payments leave before the income of the same day is there. */
export function PaymentsFirst({ c, asOf, className }: { c: EstimateCurrency; asOf: string; className?: string }) {
  const p = c.standing?.payments_first
  if (!p) return null
  return (
    <p data-testid="payments-first" className={cn('text-xs text-foreground', className)}>
      If the payments of a day leave before its income arrives: {p.about && 'about '}
      <strong className="font-semibold">
        <Amount amount={p.amount.amount} currency={p.amount.currency} />
      </strong>{' '}
      on {shortDay(p.date, asOf)}
    </p>
  )
}

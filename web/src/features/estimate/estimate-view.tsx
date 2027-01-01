import { useMemo, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueries } from '@tanstack/react-query'
import { History, Info, Landmark, PiggyBank, ShoppingBasket } from 'lucide-react'
import { backTo } from '@/components/actions-menu'
import { Card, IconBox, Section } from '@/components/card'
import { DateText } from '@/components/formatted'
import { Money } from '@/components/money'
import { Button } from '@/components/ui/button'
import { holds, useMe } from '@/lib/auth'
import { SEP } from '@/lib/format'
import { cn } from '@/lib/utils'
import { bookedSeriesOptions } from '@/features/bank-data/balance-chart'
import { purposeLabel } from '@/features/bank-data/purposes'
import { isZeroAmount } from '@/features/month/month'
import type { AccountPurpose, ExchangeRate, Outlook, OutlookCurrency } from '@/features/outlook/types'
import { About, BankChip, EstimateChip, OldBankChip } from './chips'
import { EstimateChart } from './estimate-chart'
import { DayBlock } from './open-row'
import { IncomeState, MadeOf, PaymentsFirst, type ListProps } from './made-of'
import { countedIncomes, daysBetween, dateOfDay, dayNumber, dayOrToday, historyPoints, leftOutIncomes, lowestWords, notCountedText, paymentsOf, plural, shortDay, shown } from './model'
import { PaidFromSheet } from './paid-from'
import { Stretches } from './stretches'
import type { Estimate, EstimateAccount, EstimateConverted, EstimateCurrency, EstimatePayment, Money as MoneyT } from './types'

/** How far back the chart looks: a week, or a few days before the last reading of a bank that was not read. */
const HISTORY_DAYS = 7
const FETCHED_DAYS = 30

/** What the banks reported before today, for the line left of it. Decorative: without it the chart starts today. */
export function useHistory(c: EstimateCurrency, asOf: string) {
  const ids = c.accounts.filter((a) => a.counted && a.balance?.currency === c.currency).map((a) => a.id)
  const read = c.standing && c.standing.stale && c.standing.balance_from < asOf ? c.standing.balance_from : asOf
  return useQueries({
    queries: ids.map((id) => ({ ...bookedSeriesOptions(id, FETCHED_DAYS), enabled: c.standing !== null })),
    combine: (all) => (all.length > 0 && all.every((q) => q.data) ? historyPoints(all.map((q) => q.data!), c.currency, dateOfDay(dayNumber(read) - (read < asOf ? 5 : HISTORY_DAYS)), read) : []),
  })
}

/** One of the three figures a currency starts with: what it is, what kind of figure it is, and what stands under it. */
function Figure({ label, tag, money, about, under, narrow, className }: { label: ReactNode; tag: ReactNode; money: MoneyT; about?: boolean; under: ReactNode; narrow?: boolean; className?: string }) {
  return (
    <div className={cn('@container min-w-0', className)}>
      <p className={cn('flex flex-wrap items-center gap-x-2 gap-y-1 text-small font-medium text-muted-foreground', narrow && 'flex-col items-start')}>
        {/* One flex item, so that the phone's word stays with its label. */}
        <span>
          {label}
          {about && <span className={narrow ? undefined : 'sm:hidden'}>, about</span>}
        </span>
        {tag}
      </p>
      <p className="mt-1.5">
        {about && !narrow && <About wide />}
        <Money amount={money.amount} currency={money.currency} size="tile" />
      </p>
      <div className="mt-0.5 text-xs text-muted-foreground">{under}</div>
    </div>
  )
}

const isOld = (c: EstimateCurrency, asOf: string) => !!c.standing?.stale && c.standing.balance_from < asOf

function Figures({ c, asOf, bank, narrow }: { c: EstimateCurrency; asOf: string; bank: ReactNode; narrow?: boolean }) {
  const s = c.standing!
  const old = isOld(c, asOf)
  const edge = narrow ? 'border-t border-border pt-3 @min-[34rem]:border-t-0 @min-[34rem]:pt-0 @min-[34rem]:border-l @min-[34rem]:pl-4' : 'border-t border-border pt-3 @min-[34rem]:border-t-0 @min-[34rem]:pt-0 @min-[34rem]:border-l @min-[34rem]:pl-6'
  return (
    <div className="@container">
      <div className={cn('grid grid-cols-1 gap-y-4 @min-[18rem]:grid-cols-2 @min-[34rem]:grid-cols-3', narrow ? 'gap-x-4' : 'gap-x-6')} data-testid={'estimate-figures-' + c.currency}>
        <Figure className="@min-[18rem]:max-[34rem]:col-span-2 @max-[34rem]:col-span-full" narrow={narrow} label={old ? 'Last balance' : 'Balance now'} tag={old ? <OldBankChip /> : <BankChip />} money={s.start} under={bank} />
        <Figure
          className={edge}
          narrow={narrow}
          label={'Lowest, ' + dayOrToday(s.lowest.date, asOf)}
          tag={<EstimateChip />}
          money={s.lowest.amount}
          about={s.lowest.about}
          under={
            <>
              {lowestWords(c, asOf)}
              <PaymentsFirst c={c} asOf={asOf} className="mt-1" />
            </>
          }
        />
        <Figure className={edge} narrow={narrow} label={'On ' + shortDay(s.end.date, asOf)} tag={<EstimateChip />} money={s.end.amount} about={s.end.about} under={'after ' + countedIncomes(c).length + ' in and ' + paymentsOf(c).length + ' out' + (shown(c.booked_ahead_in) || shown(c.booked_ahead_out) ? ', and what is booked ahead' : '')} />
      </div>
    </div>
  )
}

function Hero({ c, asOf, until, bank }: { c: EstimateCurrency; asOf: string; until: string; bank: ReactNode }) {
  const history = useHistory(c, asOf)
  return (
    <Card className="p-4 sm:p-5" data-testid={'estimate-' + c.currency}>
      <h2 className="sr-only">Balance day by day, {c.currency}</h2>
      <Figures c={c} asOf={asOf} bank={bank} />
      <EstimateChart className="mt-6" c={c} asOf={asOf} until={until} history={history} name={'Balance in ' + c.currency + ' day by day until ' + until} />
    </Card>
  )
}

/** The comparison, which has no income in it (ADR-0044), with its own sentence. */
export function Comparison({ l, title, bare, notes }: { l: OutlookCurrency; title: string; bare?: boolean; notes?: ReactNode }) {
  if (!l.balance || !l.balance_less_still_due) return null
  const pending = l.pending_payments
  const body = (
    <div data-testid={'comparison-' + l.currency}>
      <dl className="@container space-y-1.5 text-small">
        <div className="flex flex-wrap justify-between gap-x-3">
          <dt className="text-muted-foreground">Balance</dt>
          <dd>
            <Money amount={l.balance.amount} currency={l.balance.currency} size="inline" code={false} fit />
          </dd>
        </div>
        <div className="flex flex-wrap justify-between gap-x-3">
          <dt className="text-muted-foreground">Commitments still due</dt>
          <dd>
            <span aria-hidden>−</span>
            <Money amount={l.still_due.amount} currency={l.still_due.currency} size="inline" code={false} fit />
          </dd>
        </div>
        {pending && !isZeroAmount(pending.amount.amount) && (
          <div className="flex flex-wrap justify-between gap-x-3" data-testid="pending-payments">
            <dt className="min-w-0 text-muted-foreground">
              Paid, taken off the balance
            </dt>
            <dd className="ml-auto">
              <span aria-hidden>−</span>
              <Money amount={pending.amount.amount} currency={pending.amount.currency} size="inline" code={false} fit />
            </dd>
          </div>
        )}
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 border-t border-border pt-2">
          <dt className="min-w-0 font-medium" data-row="difference">
            Balance minus commitments still due
          </dt>
          <dd className="ml-auto max-w-full text-right">
            <Money amount={l.balance_less_still_due.amount} currency={l.balance_less_still_due.currency} fit alignEnd />
          </dd>
        </div>
      </dl>
      {notes}
    </div>
  )
  return bare ? <div className="mt-2 border-t border-border pt-4">{body}</div> : <Section title={title}>{body}</Section>
}

function NotIn({ estimate }: { estimate: Estimate }) {
  const out = new Map<string, EstimateAccount>()
  for (const c of estimate.currencies) for (const a of c.accounts) if (!a.counted) out.set(a.id, a)
  return (
    <Section title="Not in the estimate">
      <ul className="divide-y divide-border text-small" data-testid="not-in-estimate">
        <li className="flex items-start gap-3 pb-3 last:pb-0">
          <IconBox icon={ShoppingBasket} className="bg-muted text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">Everyday spending</p>
            <p className="text-xs text-muted-foreground">Food, fuel and everything that is not a recorded commitment. The real balance will be lower.</p>
          </div>
        </li>
        {[...out.values()].map((a) => (
          <li key={a.id} className="flex items-start gap-3 py-3 last:pb-0">
            <IconBox icon={a.purpose === 'savings' || a.purpose === 'emergency_fund' ? PiggyBank : Landmark} className="bg-muted text-muted-foreground" />
            <div className="flex min-w-0 flex-1 flex-wrap gap-x-3">
              <div className="min-w-[min(8rem,100%)] flex-1">
                <p className="font-semibold [overflow-wrap:anywhere]">
                  {a.name || 'Unnamed account'}
                  {a.purpose && ', ' + purposeLabel(a.purpose as AccountPurpose).toLowerCase()}
                </p>
                <p className="text-xs text-muted-foreground">
                  {a.not_counted_reason === 'owed' ? 'Money owed, never in the balance' : a.not_counted_reason === 'disconnected' ? 'The bank is disconnected' : 'Not counted in the balance'}
                  {a.balance_date && (
                    <>
                      {SEP}bank date <DateText value={a.balance_date} />
                    </>
                  )}
                </p>
              </div>
              {a.balance && <Money amount={a.balance.amount} currency={a.balance.currency} fit alignEnd className="ml-auto max-w-full text-right" />}
            </div>
          </li>
        ))}
      </ul>
    </Section>
  )
}

/** Income that is expected and not in the figures, each with why. An unread bank is never called late. */
function IncomeLeftOut({ estimate }: { estimate: Estimate }) {
  const list = estimate.currencies.flatMap(leftOutIncomes)
  if (list.length === 0) return null
  return (
    <Section title="Income not counted">
      <ul className="divide-y divide-border" data-testid="income-left-out">
        {list.map((i) => (
          <li key={i.income_id + i.scheduled_date} className="flex items-start gap-3 py-2.5 first:pt-0">
            <DayBlock date={i.expected_date} />
            <div className="@container flex min-w-0 flex-1 flex-wrap items-start gap-x-3 gap-y-1">
              <div className="min-w-[min(8rem,100%)] flex-1">
                <Link to="/commitments/income/$id" params={{ id: i.income_id }} className="rounded-sm text-small leading-5 font-semibold [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                  {i.name}
                </Link>
                <p className="text-xs text-muted-foreground">{notCountedText(i)}</p>
              </div>
              <div className="ml-auto flex max-w-full flex-col items-end gap-1 text-right text-small">
                <span>
                  {i.amount_kind === 'about' && <About />}
                  <Money amount={i.amount.amount} currency={i.amount.currency} fit alignEnd />
                </span>
                <IncomeState income={i} />
              </div>
            </div>
          </li>
        ))}
      </ul>
      {list.some((i) => i.not_counted === 'not_checked') && (
        <p className="mt-2 flex items-start gap-1.5 text-small text-muted-foreground">
          <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0">Not called late: Ledger can’t see whether it came.</span>
        </p>
      )}
    </Section>
  )
}

/** The estimate starts from an old balance: which bank, since when, and what that means for the figures. */
function OldBalance({ estimate }: { estimate: Estimate }) {
  const old = new Map<string, EstimateAccount>()
  for (const c of estimate.currencies) if (isOld(c, estimate.as_of)) for (const a of c.accounts) if (a.counted && a.state !== 'fresh' && a.balance_date && a.balance_date < estimate.as_of) old.set(a.institution, a)
  if (old.size === 0) return null
  const banks = [...old.values()]
  const one = banks.length === 1 ? banks[0]! : undefined
  const since = (a: EstimateAccount) => (a.checked_at?.slice(0, 10) ?? a.balance_date!)
  return (
    <section aria-labelledby="old-balance" data-testid="old-balance" className="rounded-card border border-status-stale bg-surface p-4 shadow-card sm:p-5">
      <div className="flex items-start gap-3">
        <IconBox icon={History} size="md" className="bg-status-stale-bg text-status-stale" />
        <div className="min-w-0 flex-1">
          <h2 id="old-balance" className="text-heading font-semibold [overflow-wrap:anywhere]">
            {one ? (
              <>
                {one.institution} was last read on <DateText value={since(one)} />, {plural(daysBetween(since(one), estimate.as_of), 'day')} ago
              </>
            ) : (
              <>
                {banks.length} banks were not read lately: {banks.map((a) => a.institution + ' (' + since(a) + ')').join(', ')}
              </>
            )}
          </h2>
          <p className="mt-1 text-small text-muted-foreground">The estimate starts from that old balance. Payments due since then count as still to pay. Income counts until three days after its day, and not after that. Some of it may have happened already.</p>
          <div className="mt-3">
            <Button asChild variant={banks.some((a) => a.state === 'reconnect_required') ? 'default' : 'outline'}>
              <Link to="/connections">{banks.some((a) => a.state === 'reconnect_required') ? 'Connect the bank again' : 'See the connection'}</Link>
            </Button>
          </div>
        </div>
      </div>
    </section>
  )
}

const rate = (r: ExchangeRate) => r.value + ' ' + r.quote + ' for 1 ' + r.base

/** Everything in the reporting currency on the last day. It has no lowest day, and says why. */
function ConvertedEstimate({ c, asOf }: { c: EstimateConverted; asOf: string }) {
  const rates = c.included.flatMap((i) => (i.rate ? [i.rate] : []))
  if (rates.length === 0 && c.excluded.length === 0) return null
  return (
    <section aria-labelledby="converted-estimate" data-testid="converted-estimate" className="rounded-card border-2 border-dashed border-border-control bg-surface p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="min-w-[min(18rem,100%)] flex-1">
          <h2 id="converted-estimate" className="text-heading font-semibold">
            All together on {shortDay(c.end.date, asOf)}, in {c.currency}
          </h2>
          <p className="mt-1 text-small text-muted-foreground">
            {rates.length > 0 && 'At ' + rates.map(rate).join(' and ') + ', ' + (new Set(rates.map((r) => r.date)).size === 1 ? 'rates of ' + rates[0]!.date : 'rates of ' + rates.map((r) => r.date).join(' and ')) + '. '}
            There is no shared lowest point, because money in one currency does not pay for the other.
          </p>
          {c.excluded.length > 0 && <p className="mt-1 text-small text-status-stale">Not complete: {c.excluded.map((x) => x.currency).join(', ')} could not be converted and is not in it.</p>}
        </div>
        <div className="@container min-w-[min(12rem,100%)] sm:text-right">
          <p className="mb-1">
            <EstimateChip converted />
          </p>
          {c.end.about && <About />}
          <Money amount={c.end.amount.amount} currency={c.end.amount.currency} size="tile" />
        </div>
      </div>
    </section>
  )
}

export interface CurrencyWords {
  /** The accounts and the dates of their data, under "Balance now". */
  bank: (currency: string) => ReactNode
  /** What the comparison has to say beside its figure. */
  notes: (l: OutlookCurrency) => ReactNode
}

/**
 * The estimate on Outlook (ADR-0127): per currency the balance now, the lowest day and the last one, the days between them,
 * what the figures are made of, and the stretches from salary to salary. The comparison without income stays beside it.
 */
export function EstimateView({ estimate, outlook, items, words, reporting }: { estimate: Estimate; outlook: Outlook; items: ListProps['items']; words: CurrencyWords; reporting?: string | null }) {
  const me = useMe()
  const [choosing, setChoosing] = useState<{ payment: EstimatePayment; currency: string; trigger: HTMLElement } | null>(null)
  const asOf = estimate.as_of
  const until = estimate.until
  const order = useMemo(() => [...estimate.currencies].sort((a, b) => (a.currency === reporting ? -1 : b.currency === reporting ? 1 : 0)), [estimate.currencies, reporting])
  const standing = order.filter((c) => c.standing)
  const others = order.filter((c) => !c.standing)
  const lineOf = (currency: string) => outlook.currencies.find((l) => l.currency === currency)
  const canWrite = holds(me.data?.grants, 'commitments:write')
  const paidFrom = (c: EstimateCurrency) => (canWrite && c.incomes.length > 0 ? (payment: EstimatePayment, trigger: HTMLElement) => setChoosing({ payment, currency: c.currency, trigger }) : undefined)
  const shared = { asOf, until, items }
  const single = standing.length === 1 ? standing[0]! : undefined
  const line = single && lineOf(single.currency)
  const chosen = choosing && estimate.currencies.find((c) => c.currency === choosing.currency)
  const side = (
    <>
      <IncomeLeftOut estimate={estimate} />
      <NotIn estimate={estimate} />
    </>
  )
  return (
    <div className="space-y-4" data-testid="estimate">
      <OldBalance estimate={estimate} />
      {single ? (
        <>
          <Hero c={single} asOf={asOf} until={until} bank={words.bank(single.currency)} />
          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
            <div className="min-w-0 lg:col-span-7">{line && <MadeOf l={line} estimate={single} now={words.bank(single.currency)} onPaidFrom={paidFrom(single)} {...shared} />}</div>
            <div className="grid min-w-0 grid-cols-1 gap-4 lg:col-span-5">
              {line && <Comparison l={line} title="Without any income" notes={words.notes(line)} />}
              {side}
            </div>
          </div>
        </>
      ) : (
        standing.length > 1 && (
          <ul className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
            {standing.map((c) => (
              <li key={c.currency} className="min-w-0">
                <CurrencyCard c={c} l={lineOf(c.currency)} asOf={asOf} until={until} words={words} items={items} onPaidFrom={paidFrom(c)} />
              </li>
            ))}
          </ul>
        )
      )}
      {others.map((c) => {
        const l = lineOf(c.currency)
        return (
          <Card key={c.currency} className="p-4 sm:p-5" data-testid={'no-standing-' + c.currency}>
            <h2 className="text-heading font-semibold">
              {c.currency} <span className="font-normal text-muted-foreground">· {estimate.balances_shown ? 'no account in the balance' : 'balance not shown'}</span>
            </h2>
            <p className="mb-2 text-small text-muted-foreground">
              No estimate in {c.currency}, because {estimate.balances_shown ? 'there is no balance to start from' : 'you cannot read bank balances'}.
            </p>
            {l && <MadeOf bare l={l} estimate={c} now={null} onPaidFrom={paidFrom(c)} {...shared} />}
          </Card>
        )
      })}
      {!single && <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">{side}</div>}
      {estimate.converted && <ConvertedEstimate c={estimate.converted} asOf={asOf} />}
      {order.filter((c) => c.stretches.length > 1).map((c) => (
        <div key={c.currency} className="pt-2">
          <Stretches c={c} asOf={asOf} several={order.length > 1} onPaidFrom={paidFrom(c)} />
        </div>
      ))}
      {choosing && chosen && <PaidFromSheet key={choosing.payment.occurrence_id} payment={choosing.payment} estimate={chosen} asOf={asOf} until={estimate.until} canPlan={canWrite} focusBack={backTo(choosing.trigger)} onClose={() => setChoosing(null)} />}
    </div>
  )
}

function CurrencyCard({ c, l, asOf, until, words, items, onPaidFrom }: { c: EstimateCurrency; l?: OutlookCurrency; words: CurrencyWords } & ListProps) {
  const history = useHistory(c, asOf)
  const names = c.accounts.filter((a) => a.counted).map((a) => a.name || 'Unnamed account')
  return (
    <Card className="p-4 sm:p-5" data-testid={'estimate-' + c.currency}>
      <h2 className="mb-3 text-heading font-semibold [overflow-wrap:anywhere]">
        {c.currency} <span className="font-normal text-muted-foreground">· {names.length > 2 ? plural(names.length, 'account') : names.join(' and ')}</span>
      </h2>
      <Figures c={c} asOf={asOf} bank={words.bank(c.currency)} narrow />
      <EstimateChart compact className="mt-5" c={c} asOf={asOf} until={until} history={history} name={'Balance in ' + c.currency + ' day by day until ' + until} />
      {l && (
        <div className="mt-2 border-t border-border pt-1">
          <MadeOf bare l={l} estimate={c} now={words.bank(c.currency)} asOf={asOf} until={until} items={items} onPaidFrom={onPaidFrom} />
          <h3 className="mt-4 text-sm font-semibold">Without any income</h3>
          <Comparison bare l={l} title="" notes={words.notes(l)} />
        </div>
      )}
    </Card>
  )
}

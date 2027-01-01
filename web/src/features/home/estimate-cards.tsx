import { Link } from '@tanstack/react-router'
import type { UseQueryResult } from '@tanstack/react-query'
import { Banknote, ChartSpline, ChevronRight, History } from 'lucide-react'
import { Section, IconBox, cardLinkClass } from '@/components/card'
import { Caveat } from '@/components/caveat'
import { StatusPill } from '@/components/chips'
import { DateText } from '@/components/formatted'
import { Money } from '@/components/money'
import { Skeleton } from '@/components/skeleton'
import { FailedState } from '@/components/state-panels'
import { About, EstimateChip, OldBankChip } from '@/features/estimate/chips'
import { EstimateChart } from '@/features/estimate/estimate-chart'
import { useArrived } from '@/features/estimate/api'
import { useHistory } from '@/features/estimate/estimate-view'
import { countedIncomes, daysBetween, dayOrToday, leftOutIncomes, lowestNow, notCountedText, shortDay, groupName } from '@/features/estimate/model'
import { StretchDays } from '@/features/estimate/stretch-days'
import type { Estimate, EstimateCurrency, EstimateIncome } from '@/features/estimate/types'
import { isZeroAmount } from '@/features/month/month'
import { cn } from '@/lib/utils'
import { plural } from './home-model'

/** The currency Home speaks of: the reporting one when it has an income, else the first that does. */
export function estimateLead(e: Estimate | undefined, reporting?: string | null): EstimateCurrency | undefined {
  const withIncome = (e?.currencies ?? []).filter((c) => c.incomes.length > 0)
  return withIncome.find((c) => c.currency === reporting) ?? withIncome[0]
}

/** The Outlook with the same last day, so that both read the same. */
const toOutlook = (e?: Estimate) => (
  <Link to="/outlook" search={e && e.until.slice(0, 7) !== e.as_of.slice(0, 7) ? { through: e.until.slice(0, 7) } : {}} className={cardLinkClass}>
    Outlook
    <ChevronRight aria-hidden className="size-3.5" />
  </Link>
)

function Waiting({ query, title, className }: { query: UseQueryResult<Estimate>; title: string; className?: string }) {
  return (
    <Section title={title} action={toOutlook()} className={className}>
      {query.isError ? (
        <FailedState bare title="Estimate not loaded" error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <div role="status" className="space-y-2">
          <span className="sr-only">Loading the estimate…</span>
          <Skeleton className="h-8 w-40 max-w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
      )}
    </Section>
  )
}

/** "How it goes on" (ADR-0127): the lowest point with its day, the estimate at its end, and the days between. */
export function GoesOnCard({ query, reporting, className }: { query: UseQueryResult<Estimate>; reporting?: string | null; className?: string }) {
  const c = estimateLead(query.data, reporting)
  if (!query.data || !c) return <Waiting query={query} title="How it goes on" className={className} />
  return <GoesOn e={query.data} c={c} className={className} />
}

function GoesOn({ e, c, className }: { e: Estimate; c: EstimateCurrency; className?: string }) {
  const history = useHistory(c, e.as_of)
  const s = c.standing
  if (!s) return null
  const now = lowestNow(c, e.as_of)
  return (
    <Section
      icon={ChartSpline}
      title={
        <>
          How it goes on
          <span className="block text-xs font-normal text-muted-foreground">
            Estimate until <DateText value={e.until} />
          </span>
        </>
      }
      action={toOutlook(e)}
      className={className}
    >
      <div className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-[11rem_minmax(0,1fr)]" data-testid="home-estimate">
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(8.5rem,100%),1fr))] gap-x-4 gap-y-3 sm:flex sm:flex-col sm:gap-4">
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">
              Lowest, {dayOrToday(s.lowest.date, e.as_of)}
              {s.lowest.about && <span className="sm:hidden">, about</span>}
            </p>
            <div className="@container mt-0.5" data-testid="home-estimate-lowest">
              {s.lowest.about && <About wide />}
              <Money amount={s.lowest.amount.amount} currency={s.lowest.amount.currency} size="stat" />
            </div>
            {now && <p className="mt-0.5 text-xs text-muted-foreground">{now}</p>}
          </div>
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">
              On {shortDay(s.end.date, e.as_of)}
              {s.end.about && <span className="sm:hidden">, about</span>}
            </p>
            <div className="@container mt-0.5" data-testid="home-estimate-end">
              {s.end.about && <About wide />}
              <Money amount={s.end.amount.amount} currency={s.end.amount.currency} size="stat" />
            </div>
          </div>
          <p>
            <EstimateChip />
          </p>
        </div>
        <EstimateChart bare c={c} asOf={e.as_of} until={e.until} history={history} name={'Balance in ' + c.currency + ' day by day until ' + e.until} />
      </div>
      {s.stale && (
        <p className="mt-3 flex items-start gap-1.5 text-xs text-status-stale">
          <History aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span>
            It starts from a balance of <DateText value={s.balance_from} />: a bank was not read since.
          </span>
        </p>
      )}
      <Caveat estimate className="mt-2" />
    </Section>
  )
}

/** The state of a coming income on Home: late and not checked say so, everything else is expected. */
function NextState({ i }: { i: EstimateIncome }) {
  if (i.not_counted === 'late') return <StatusPill status="overdue" timing={null} label="Late" size="xs" />
  if (i.not_counted === 'not_checked') return <OldBankChip>Not checked</OldBankChip>
  if (i.not_counted === 'in_question') return <StatusPill status="upcoming" timing={null} label="Which payment?" size="xs" />
  return <StatusPill status="upcoming" timing={null} label="Expected" size="xs" />
}

/** "From salary to salary": the next two incomes and what stands after the payments of each stretch. */
export function SalariesCard({ query, reporting, className }: { query: UseQueryResult<Estimate>; reporting?: string | null; className?: string }) {
  const c = estimateLead(query.data, reporting)
  const arrived = useArrived(query.data?.as_of, !!c)
  if (!query.data || !c) return <Waiting query={query} title="From salary to salary" className={className} />
  const e = query.data
  // What needs an answer comes before what is on its way.
  const waiting = leftOutIncomes(c).filter((i) => i.not_counted === 'late' || i.not_counted === 'not_checked' || i.not_counted === 'in_question')
  const next = [...waiting, ...countedIncomes(c).filter((i) => !waiting.includes(i)).sort((a, b) => (a.counts_on! < b.counts_on! ? -1 : 1))].slice(0, 2)
  const more = e.currencies.filter((x) => x !== c && x.incomes.length > 0).length
  return (
    <Section title="From salary to salary" action={toOutlook(e)} className={className} bodyClassName="space-y-4">
      <div>
        <h3 className="mb-2 text-label font-semibold tracking-wider text-muted-foreground uppercase">Next income</h3>
        {next.length === 0 ? (
          <p className="text-small text-muted-foreground">
            None until <DateText value={e.until} />.
          </p>
        ) : (
          <ul className="grid grid-cols-1 gap-2" data-testid="home-next-income">
            {next.map((i) => (
              <li key={i.income_id + i.scheduled_date} className="flex min-h-14 flex-wrap items-center gap-x-2.5 gap-y-1 rounded-xl bg-muted px-3 py-2">
                <IconBox icon={Banknote} className={i.not_counted ? 'bg-surface text-muted-foreground' : 'bg-status-paid-bg text-status-paid'} />
                <div className="min-w-[min(6rem,100%)] flex-1">
                  <Link to="/commitments/income/$id" params={{ id: i.income_id }} className="block rounded-sm text-small font-semibold [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                    {i.name}
                  </Link>
                  <p className="text-label text-muted-foreground">
                    {shortDay(i.expected_date, e.as_of)}
                    {i.not_counted === 'late' ? ', ' + plural(daysBetween(i.expected_date, e.as_of), 'day') + ' ago' : ''}
                  </p>
                </div>
                <div className="ml-auto flex flex-col items-end gap-1 text-small">
                  <span>
                    {i.amount_kind === 'about' && <About />}
                    <Money amount={i.amount.amount} currency={i.amount.currency} size="inline" signed className="font-semibold" />
                  </span>
                  <NextState i={i} />
                </div>
              </li>
            ))}
          </ul>
        )}
        {waiting.length > 0 && <p className="mt-2 text-xs text-muted-foreground">{waiting.map((i) => i.name + ': ' + notCountedText(i).replace(/^./, (x) => x.toLowerCase())).join('. ')}.</p>}
      </div>
      <div>
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-label font-semibold tracking-wider text-muted-foreground uppercase">
            {c.standing ? 'After the payments of each' : 'What goes out in each'}, {c.currency}
          </h3>
          <EstimateChip />
        </div>
        <ul className="divide-y divide-border" data-testid="home-stretches">
          {c.stretches.map((s, n) => {
            const name = groupName(s, c.stretches[n + 1]?.starts_with, e.as_of, n === 0 ? arrived(c.currency) : [])
            return (
            <li key={s.from} className="flex flex-wrap items-baseline gap-x-3 py-2 text-small">
              <span className="min-w-[min(8rem,100%)] flex-1">
                <span className="font-medium [overflow-wrap:anywhere]">{name.title}</span>{' '}
                <span className={cn('text-xs text-muted-foreground tabular-nums', name.until ? 'block [overflow-wrap:anywhere]' : 'whitespace-nowrap')}>
                  {name.until ?? <StretchDays from={s.from} to={s.to} asOf={e.as_of} />}
                </span>
              </span>
              <span className="ml-auto text-right">
                {s.after_payments ? (
                  <>
                    {s.about && <About />}
                    <Money amount={s.after_payments.amount} currency={s.after_payments.currency} size="inline" code={false} className="font-semibold" />
                  </>
                ) : isZeroAmount(s.payments.amount) ? (
                  'nothing'
                ) : (
                  <Money amount={s.payments.amount} currency={s.payments.currency} size="inline" code={false} className="font-semibold" />
                )}
              </span>
            </li>
            )
          })}
        </ul>
      </div>
      {!c.standing && <Caveat estimate />}
      {more > 0 && (
        <p className="text-xs">
          <Link to="/outlook" className={cardLinkClass}>
            {plural(more, 'more currency', 'more currencies')} in the Outlook
            <ChevronRight aria-hidden className="size-3.5" />
          </Link>
        </p>
      )}
    </Section>
  )
}

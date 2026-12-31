import { useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Banknote, ChevronRight } from 'lucide-react'
import { ActionsMenu, backTo } from '@/components/actions-menu'
import { Card, IconBox, Section, cardLinkClass } from '@/components/card'
import { DateText } from '@/components/formatted'
import { Money } from '@/components/money'
import { Button } from '@/components/ui/button'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { namedAmount } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useEstimate } from '@/features/estimate/api'
import { About } from '@/features/estimate/chips'
import { monthEnd, notCountedText, plural, shortDay } from '@/features/estimate/model'
import { DayBlock } from '@/features/estimate/open-row'
import type { MonthIncome } from '@/features/estimate/types'
import { isZeroAmount } from '@/features/month/month'
import { DayState } from './day-state'
import { isPartial, monthName } from './model'
import type { IncomeDay, Money as MoneyT } from './types'
import { WhichOneSheet } from './which-one'

/** One figure of a month card: a label with its dot, the server's amount and a count or a name under it. */
export function MonthFigure({ label, dot, m, sub, testId, about = false }: { label: string; dot?: string; m: MoneyT; sub: ReactNode; testId?: string; about?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {dot && <span aria-hidden className={cn('size-2 shrink-0 rounded-full', dot)} />}
        {label}
      </dt>
      <dd className="@container mt-0.5" data-testid={testId}>
        <Money amount={m.amount} currency={m.currency} size="stat" />
      </dd>
      <dd className="text-label text-muted-foreground">
        {about && 'about, '}
        {sub}
      </dd>
    </div>
  )
}

/** Up to four figures: two by two on a phone, in a row where each has room. */
export const MonthFigures = ({ children }: { children: ReactNode }) => <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(7.5rem,100%),1fr))] gap-x-4 gap-y-3">{children}</dl>

/** The line under the bar: what is still open. */
export const MonthOpenLine = ({ label, m, about = false, testId }: { label: string; m: MoneyT; about?: boolean; testId?: string }) => (
  <p className="mt-3 flex flex-wrap items-baseline justify-between gap-2 border-t border-border pt-3 text-small">
    <span className="font-medium">{label}</span>
    <span data-testid={testId}>
      {about && <About />}
      <Money amount={m.amount} currency={m.currency} size="row" />
    </span>
  </p>
)

const open = (d: IncomeDay) => d.state !== 'arrived' && d.state !== 'skipped'
const some = (m: MoneyT | undefined): m is MoneyT => !!m && !isZeroAmount(m.amount)

/** The month's income, in a card of its own: it is never part of a commitment total. Every figure is the server's. */
export function MonthIncomeCard({ income, lead }: { income: MonthIncome; lead?: string }) {
  const withDays = income.currencies.filter((c) => income.days.some((d) => d.amount.currency === c.currency))
  const c = withDays.find((x) => x.currency === lead) ?? withDays[0]
  const action = (
    <Link to="/commitments/income" className={cardLinkClass}>
      Expected income
      <ChevronRight aria-hidden className="size-3.5" />
    </Link>
  )
  if (!c)
    return (
      <Section title="Income" action={action}>
        <p className="text-small text-muted-foreground">No income is expected this month.</p>
      </Section>
    )
  const days = income.days.filter((d) => d.amount.currency === c.currency)
  const about = (list: IncomeDay[]) => list.some((d) => d.amount_kind === 'about')
  const came = days.filter((d) => d.arrivals.some((a) => a.counts))
  const late = days.filter((d) => d.state === 'late')
  const unread = days.filter((d) => d.state === 'not_checked')
  const coming = days.filter((d) => open(d) && d.state !== 'late' && d.state !== 'not_checked')
  const counted = days.filter((d) => d.state !== 'skipped')
  // One income says its day, several are counted.
  const when = (list: IncomeDay[], word: string, of = (d: IncomeDay) => d.expected_date) => (list.length === 1 ? word + ' ' + shortDay(of(list[0]!)) : plural(list.length, 'payment'))
  const w = (m: MoneyT) => Math.max(0, Number(m.amount) || 0)
  const bar: [string, string, MoneyT][] = [['bg-status-paid', 'arrived', c.arrived]]
  if (some(c.to_come)) bar.push(['bg-chart-1', 'to come', c.to_come])
  if (some(c.late)) bar.push(['bg-status-overdue', 'late', c.late])
  if (some(c.not_checked)) bar.push(['bg-status-stale', 'not checked', c.not_checked])
  return (
    <Section title="Income" action={action}>
      <MonthFigures>
        <MonthFigure label="Expected" m={c.expected} about={about(counted)} sub={counted.length + ' in ' + monthName(days[0]!.expected_date)} testId="income-expected" />
        <MonthFigure label="Arrived" dot="bg-status-paid" m={c.arrived} sub={came.length ? when(came, 'on', (d) => d.arrivals.filter((a) => a.counts).at(-1)!.date) : 'nothing yet'} testId="income-arrived" />
        {c.to_come && <MonthFigure label="To come" dot="bg-chart-1" m={c.to_come} about={about(coming)} sub={coming.length ? when(coming, 'on') : 'nothing more'} testId="income-to-come" />}
        {some(c.late) && <MonthFigure label="Late" dot="bg-status-overdue" m={c.late} about={about(late)} sub={when(late, 'since')} testId="income-late" />}
        {some(c.not_checked) && <MonthFigure label="Not checked" dot="bg-status-stale" m={c.not_checked} about={about(unread)} sub={when(unread, 'since')} testId="income-not-checked" />}
      </MonthFigures>
      <div role="img" aria-label={c.currency + ' income: ' + bar.map(([, word, m]) => word + ' ' + namedAmount(m.amount)).join(', ')} className="mt-4 flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-chart-track">
        {bar.map(([tone, word, m]) => w(m) > 0 && <span key={word} className={tone} style={{ flexGrow: c.to_come ? w(m) : 0, flexBasis: c.to_come ? 0 : (w(m) / (w(c.expected) || 1)) * 100 + '%', minWidth: 2 }} />)}
      </div>
      {c.to_come && <MonthOpenLine label="Still to come" m={c.to_come} about={about(coming)} />}
      {withDays
        .filter((x) => x !== c)
        .map((x) => (
          <p key={x.currency} className="mt-2 text-small text-muted-foreground">
            Also <Money amount={x.expected.amount} currency={x.expected.currency} size="inline" fit /> expected, <Money amount={x.arrived.amount} currency={x.arrived.currency} size="inline" fit /> arrived
          </p>
        ))}
      <p className="mt-3 text-xs text-muted-foreground">Kept apart from the commitment totals.</p>
    </Section>
  )
}

/** "Income in January": what the person expects, day by day, and what the bank shows for it. */
export function MonthIncomeList({ income, month }: { income: MonthIncome; month: string }) {
  const grants = useMe().data?.grants
  const online = useOnline()
  const canWrite = holds(grants, 'income:write')
  const [which, setWhich] = useState<{ day: IncomeDay; trigger: HTMLElement | null } | null>(null)
  const days = [...income.days].sort((a, b) => (a.expected_date < b.expected_date ? -1 : a.expected_date > b.expected_date ? 1 : 0))
  // Whether a late one still counts is the estimate's to say, so it is asked only when there is one.
  const estimate = useEstimate(monthEnd(month), undefined, days.some((d) => d.state === 'late'))
  const inEstimate = (d: IncomeDay) => estimate.data?.currencies.flatMap((c) => c.incomes).find((x) => x.income_id === d.income_id && x.scheduled_date === d.scheduled_date)
  if (days.length === 0) return null
  return (
    <Card className="overflow-hidden" data-testid="month-income">
      <div className="bg-muted px-4 py-3 sm:px-5">
        <h2 id="month-income-title" className="text-heading font-semibold">
          Income in {monthName(month)}
        </h2>
        <p className="text-xs text-muted-foreground">What you expect, and what the bank shows</p>
      </div>
      <ul aria-labelledby="month-income-title">
        {days.map((d) => {
          const came = d.arrivals.filter((a) => a.counts)
          const part = isPartial(d)
          const asks = canWrite && (d.questions.length > 0 || d.state === 'late')
          const late = d.state === 'late' ? inEstimate(d) : undefined
          const button = 'income-day-' + d.income_id + d.scheduled_date
          const choose = (trigger: HTMLElement | null) => setWhich({ day: d, trigger })
          return (
            <li key={button} data-testid="month-income-row" className="@container border-t border-border px-4 sm:px-5">
              <div className="flex min-h-14 items-center gap-x-3 py-2 lg:gap-x-4 lg:py-2.5">
                <DayBlock date={d.expected_date} />
                <IconBox icon={Banknote} size="md" className={cn('hidden lg:@min-[30rem]:grid', d.state === 'late' ? 'bg-status-overdue-bg text-status-overdue' : 'bg-status-paid-bg text-status-paid')} />
                <div className="min-w-0 flex-1">
                  <Link to="/commitments/income/$id" params={{ id: d.income_id }} className="block rounded-sm text-small leading-5 font-semibold [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:text-base lg:leading-6">
                    {d.name}
                  </Link>
                  <p className="text-label leading-4 text-muted-foreground lg:text-small lg:leading-5">
                    {came.length > 0 ? (
                      <>
                        {part ? 'Partly arrived ' : 'Arrived '}
                        <DateText value={came.at(-1)!.date} />
                      </>
                    ) : (
                      <>
                        Expected <DateText value={d.expected_date} />
                        {d.state === 'late' && ', not at the bank yet'}
                        {d.state === 'not_checked' && ', the bank was not read since'}
                      </>
                    )}
                  </p>
                </div>
                <div className="flex max-w-[50%] shrink-0 flex-col items-end gap-1 lg:@min-[48rem]:max-w-none lg:@min-[48rem]:flex-row-reverse lg:@min-[48rem]:items-center lg:@min-[48rem]:gap-4">
                  <span className="text-right lg:@min-[48rem]:w-44">
                    {came.length === 0 && d.amount_kind === 'about' && <About />}
                    <Money amount={(came.length ? d.arrived : d.amount).amount} currency={d.amount.currency} signed={d.state !== 'skipped'} className={cn('text-small lg:text-base', d.state === 'skipped' && 'text-muted-foreground')} />
                    {part && (
                      <span className="block text-label text-muted-foreground">
                        of {d.amount_kind === 'about' && 'about '}
                        <Money amount={d.amount.amount} currency={d.amount.currency} size="inline" code={false} />
                      </span>
                    )}
                  </span>
                  <DayState day={d} size="xs" />
                </div>
                <div className="hidden w-36 shrink-0 justify-end lg:@min-[48rem]:flex">
                  {asks && (
                    <Button variant="outline" size="sm" disabled={!online} onClick={(e) => choose(e.currentTarget)} aria-label={'Choose the payment for ' + d.name + ', ' + d.expected_date}>
                      Choose
                    </Button>
                  )}
                </div>
                <ActionsMenu
                  id={button}
                  name={d.name + ', ' + d.expected_date}
                  className="-mr-2"
                  actions={[
                    ...(asks ? [{ key: 'choose', label: 'Choose the payment', disabled: !online, onSelect: choose }] : []),
                    { key: 'open', label: 'Open', link: <Link to="/commitments/income/$id" params={{ id: d.income_id }}>Open</Link> },
                  ]}
                />
              </div>
              {(late || d.state === 'not_checked') && (
                <p className={cn('pb-3 text-small lg:@min-[30rem]:pl-[6.5rem]', d.state === 'late' ? 'text-status-overdue' : 'text-status-stale')}>
                  {late ? (late.not_counted ? notCountedText(late) + ' in the estimate.' : 'Late, and still counted in the estimate.') : 'Ledger cannot say whether it arrived, so it is not called late.'}
                </p>
              )}
            </li>
          )
        })}
      </ul>
      {which && <WhichOneSheet day={which.day} focusBack={backTo(which.trigger)} onClose={() => setWhich(null)} />}
    </Card>
  )
}

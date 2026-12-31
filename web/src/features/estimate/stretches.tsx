import { useId, useState } from 'react'
import { Banknote, ChevronDown, ChevronRight, Wallet } from 'lucide-react'
import { CorrectionChip } from '@/components/chips'
import { Card, IconBox } from '@/components/card'
import { Amount } from '@/components/formatted'
import { Money } from '@/components/money'
import { cn } from '@/lib/utils'
import { isZeroAmount } from '@/features/month/month'
import { About, EstimateChip } from './chips'
import { useArrived } from './api'
import { aboutIn, groupName, hasFee, outgoing, plural, rangeStart, shortDay, shown } from './model'
import { PaidFromButton, type ListProps } from './made-of'
import type { EstimateCurrency, EstimatePayment, Money as MoneyT, Stretch } from './types'

const Signed = ({ m, sign }: { m: MoneyT; sign?: '+' }) => <Money amount={m.amount} currency={m.currency} size="inline" code={false} signed={sign === '+'} className="font-medium" />

function Line({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-3">
      <dt className="text-muted-foreground">{k}</dt>
      <dd>{children}</dd>
    </div>
  )
}

/** A payment inside a stretch: its due date, its name and, where somebody chose the salary, that it was chosen. */
function MiniRow({ p, asOf, onPaidFrom }: { p: EstimatePayment; asOf: string; onPaidFrom?: ListProps['onPaidFrom'] }) {
  const chosen = p.placed_by === 'commitment' || p.placed_by === 'occurrence'
  return (
    <li className="py-1 text-small">
      <div className="flex items-baseline gap-2">
        <span className="w-11 shrink-0 text-xs text-muted-foreground tabular-nums">{shortDay(p.due_date)}</span>
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          {p.name} {chosen && <CorrectionChip className="ml-1">Set by you</CorrectionChip>}
        </span>
        <Money amount={outgoing(p.amount.amount)} currency={p.amount.currency} size="inline" code={false} className="font-medium" />
      </div>
      <div className="pl-13 text-xs text-muted-foreground">
        {p.placed_by === 'deferral' && p.planned_date && <p>Planned for {shortDay(p.planned_date, asOf)}</p>}
        {hasFee(p) && (
          <p>
            Plus a planned fee of <Amount amount={p.planned_fees.amount} currency={p.planned_fees.currency} />
          </p>
        )}
        {chosen && p.payment_waits && <p>Due before this salary comes: it still counts on {shortDay(p.date, asOf)}</p>}
        <PaidFromButton payment={p} asOf={asOf} onPaidFrom={onPaidFrom} />
      </div>
    </li>
  )
}

function StretchCard({ s, before, title, until, comesAbout, asOf, first, onPaidFrom }: { s: Stretch; before: { m: MoneyT; about: boolean } | null; title: string; until: string | null; /** An income of these days is not exact. */ comesAbout: boolean; asOf: string; first: boolean; onPaidFrom?: ListProps['onPaidFrom'] }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const salary = s.starts_with.length > 0 || until !== null
  const aheadIn = shown(s.booked_ahead_in)
  const aheadOut = shown(s.booked_ahead_out)
  const overdue = s.items.filter((p) => p.state === 'overdue').length
  const chosen = s.items.filter((p) => p.placed_by === 'commitment' || p.placed_by === 'occurrence').length
  return (
    <li className="min-w-0">
      <Card data-testid="stretch" className="flex h-full flex-col p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <IconBox icon={salary ? Banknote : Wallet} size="md" className={salary ? 'bg-status-paid-bg text-status-paid' : 'bg-muted text-muted-foreground'} />
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold [overflow-wrap:anywhere]">{title}</h3>
            <p className="text-xs text-muted-foreground tabular-nums">
              {until ?? (
                <>
                  <time dateTime={s.from}>{rangeStart(s.from, s.to, asOf)}</time> to <time dateTime={s.to}>{shortDay(s.to, asOf)}</time>
                </>
              )}
            </p>
          </div>
        </div>
        <dl className="mt-4 space-y-1.5 text-small">
          {before && (
            <Line k={first ? 'Balance now' : 'From the stretch before'}>
              {before.about && <About />}
              <Signed m={before.m} />
            </Line>
          )}
          <Line k="Comes in">
            {isZeroAmount(s.income.amount) ? (
              'nothing'
            ) : (
              <>
                {comesAbout && <About />}
                <Signed m={s.income} sign="+" />
              </>
            )}
          </Line>
          <Line k="Goes out">{isZeroAmount(s.payments.amount) ? 'nothing' : <Signed m={{ ...s.payments, amount: outgoing(s.payments.amount) }} />}</Line>
          {aheadIn && (
            <Line k="Booked ahead, in">
              <Signed m={aheadIn} sign="+" />
            </Line>
          )}
          {aheadOut && (
            <Line k="Booked ahead, out">
              <Signed m={{ ...aheadOut, amount: outgoing(aheadOut.amount) }} />
            </Line>
          )}
        </dl>
        {s.items.length > 0 ? (
          <>
            <button
              type="button"
              aria-expanded={open}
              aria-controls={open ? id : undefined}
              onClick={() => setOpen(!open)}
              className="mt-2 flex min-h-9 w-full items-center gap-1.5 rounded-lg text-left text-xs font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-lg:min-h-11"
            >
              {open ? <ChevronDown aria-hidden className="size-3.5" /> : <ChevronRight aria-hidden className="size-3.5" />}
              <span>
                {plural(s.items.length, 'payment')}
                {overdue > 0 && ', ' + overdue + ' overdue'}
                {chosen > 0 && ', ' + chosen + ' set by you'}
                <span className="sr-only">, {title}</span>
              </span>
            </button>
            {open && (
              <ul id={id} className="mb-2">
                {[...s.items]
                  .sort((a, b) => (a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : 0))
                  .map((p) => (
                    <MiniRow key={p.occurrence_id} p={p} asOf={asOf} onPaidFrom={onPaidFrom} />
                  ))}
              </ul>
            )}
          </>
        ) : (
          <p className="mt-2 flex min-h-9 items-center text-xs text-muted-foreground max-lg:min-h-11">No payments</p>
        )}
        {s.after_payments && (
          <div className="mt-auto border-t border-dashed border-border-control pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-small text-muted-foreground">After its payments</span>
              <EstimateChip />
            </div>
            <p className="mt-1">
              {s.about && <About />}
              <Money amount={s.after_payments.amount} currency={s.after_payments.currency} size="stat" />
            </p>
            {/* One or the other (the plan): a lowest day above the main figure reads like a mistake. */}
            {s.in_bank ? (
              <p className="mt-1 flex flex-wrap justify-between gap-x-3 text-small">
                <span>In the bank on {shortDay(s.in_bank.date, asOf)}</span>
                <strong className="font-semibold">
                  {s.in_bank.about && <About />}
                  <Money amount={s.in_bank.amount.amount} currency={s.in_bank.amount.currency} size="inline" code={false} />
                </strong>
              </p>
            ) : (
              s.lowest && (
                <p className="mt-1 text-xs text-muted-foreground">
                  Lowest day: {s.lowest.about && 'about '}
                  <Money amount={s.lowest.amount.amount} currency={s.lowest.amount.currency} size="inline" code={false} /> on {shortDay(s.lowest.date, asOf)}
                </p>
              )
            )}
          </div>
        )}
      </Card>
    </li>
  )
}

/** From salary to salary: one card a stretch, each with what comes in, what goes out and what stands after its payments. */
export function Stretches({ c, asOf, several, onPaidFrom }: { c: EstimateCurrency; asOf: string; /** Other currencies have stretches of their own. */ several?: boolean; onPaidFrom?: ListProps['onPaidFrom'] }) {
  const id = useId()
  const n = c.stretches.length
  const arrived = useArrived(asOf)(c.currency)
  return (
    <section aria-labelledby={id} data-testid={'stretches-' + c.currency}>
      <div className="mb-3">
        <h2 id={id} className="text-heading font-semibold">
          From salary to salary{several && ', ' + c.currency}
        </h2>
        <p className="text-small text-muted-foreground">A payment belongs to the stretch its date falls in, unless you say which salary pays it. {c.currency}.</p>
      </div>
      <ul className={cn('grid grid-cols-1 gap-4', n > 1 && 'md:grid-cols-2', n > 2 && 'xl:grid-cols-3')}>
        {c.stretches.map((s, i) => {
          const last = c.stretches[i - 1]
          const m = last ? last.after_payments : c.standing?.start
          return <StretchCard key={s.from} s={s} first={i === 0} before={m ? { m, about: !!last?.about } : null} {...groupName(s, c.stretches[i + 1]?.starts_with, asOf, i === 0 ? arrived : [])} comesAbout={aboutIn(c, s)} asOf={asOf} onPaidFrom={onPaidFrom} />
        })}
      </ul>
    </section>
  )
}

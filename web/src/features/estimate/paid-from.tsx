import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { TriangleAlert, Info } from 'lucide-react'
import { FormError } from '@/components/form-error'
import { DateText, TextWithAmounts } from '@/components/formatted'
import { StatusPill } from '@/components/chips'
import { SheetContent } from '@/components/sheet'
import { Skeleton } from '@/components/skeleton'
import { GuardedSheet, SheetCancel, useSheetUnsaved } from '@/components/sheet-guard'
import { FailedState, LoadingState } from '@/components/state-panels'
import { useToast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { formatAmount } from '@/lib/format'
import { useGhost } from '@/lib/ghost'
import { lostAnswer, notConfirmedText, useSave } from '@/lib/saves'
import { useOnline } from '@/lib/connection'
import { cn } from '@/lib/utils'
import { PlanForm } from '@/features/deferrals/plan-form'
import type { ExpectedIncome, IncomeDay } from '@/features/income/types'
import { useIncomes } from '@/features/income/api'
import { clearEveryTime, clearOnce, getEveryTime, getOccurrence, payEveryTime, payOnce, useArrived, useDaysAround, useInvalidateEstimate, useTriedEstimate, type Try } from './api'
import { About, EstimateChip } from './chips'
import { cameOn, dayOrToday, groupName, shortDay } from './model'
import type { EstimateCurrency, EstimatePayment, PaidFrom, Pick, StretchIncome } from './types'

type Often = 'once' | 'every_time'

/** A day of an income, of the estimate or of the past. */
interface Day {
  income_id: string
  name: string
  scheduled_date: string
  expected_date: string
  /** The day its money came, when all of it has. */
  came: string | null
  /** Not this time: it pays nothing, and still is the day "every time" means. */
  skipped: boolean
}
const keyOf = (d: Day) => d.income_id + ' ' + d.scheduled_date
/** Stands for a stored choice that no day fits, so that it can be seen and taken back. */
const STORED = 'stored'

/** The day "every time" takes for this payment: the income's last day up to the due date, or its first day after it. */
function dayOf(days: Day[], incomeId: string, pick: Pick, due: string): Day | undefined {
  const own = days.filter((d) => d.income_id === incomeId).sort((a, b) => (a.expected_date < b.expected_date ? -1 : 1))
  return pick === 'after' ? own.find((d) => d.expected_date > due) : own.filter((d) => d.expected_date <= due).at(-1)
}
const pickOf = (days: Day[], day: Day, due: string): Pick | null => (['on_or_before', 'after'] as const).find((k) => dayOf(days, day.income_id, k, due) === day) ?? null

/** Every day of the incomes in this currency: the ones around today, arrived or not, and what the estimate lists beyond them. */
function daysOf(around: IncomeDay[], c: EstimateCurrency): Day[] {
  const past = around.filter((d) => d.amount.currency === c.currency).map((d): Day => ({ ...d, came: d.state === 'arrived' ? cameOn(d) : null, skipped: d.state === 'skipped' }))
  const known = new Set(past.map(keyOf))
  return [...past, ...c.incomes.map((i): Day => ({ ...i, came: null, skipped: false })).filter((d) => !known.has(keyOf(d)))]
}

/** What was chosen before a save, for this payment and for every time. */
interface Before {
  once: PaidFrom | null
  every: PaidFrom | null
}

/** A choice for this payment hides the one for every time, so that one is read. */
const before = async (p: EstimatePayment): Promise<Before> => ({
  once: p.paid_from?.scope === 'once' ? p.paid_from : null,
  every: p.paid_from?.scope === 'once' ? await getEveryTime(p.commitment_id) : p.paid_from,
})

/** Sends the choice: for every time to the commitment, for this time to the payment. "By its due date" takes a choice back. */
async function save(p: EstimatePayment, had: Before, day: Day | null, often: Often, pick: Pick | null) {
  if (often === 'every_time') {
    if (day) await payEveryTime(p.commitment_id, { income_id: day.income_id, pick: pick! })
    else if (had.every) await clearEveryTime(p.commitment_id)
    // A choice for this payment alone wins over the one for every time: it goes, or nothing would change here.
    if (had.once) await clearOnce(p.occurrence_id)
    return
  }
  if (day) await payOnce(p.occurrence_id, { income_id: day.income_id, scheduled_date: day.scheduled_date })
  else if (had.every) await payOnce(p.occurrence_id, { income_id: null, scheduled_date: null })
  else if (had.once) await clearOnce(p.occurrence_id)
}

/** Puts back what was chosen before a save. */
async function putBack(p: EstimatePayment, had: Before, often: Often) {
  if (often === 'every_time') {
    if (had.every?.income_id && had.every.pick) await payEveryTime(p.commitment_id, { income_id: had.every.income_id, pick: had.every.pick })
    else await clearEveryTime(p.commitment_id)
  }
  if (had.once) await payOnce(p.occurrence_id, { income_id: had.once.income_id, scheduled_date: had.once.scheduled_date })
  else if (often === 'once') await clearOnce(p.occurrence_id)
}

/** What save would do, as the parameters that try it. */
function tryOf(p: EstimatePayment, day: Day | null, often: Often, pick: Pick | null): Try {
  if (often === 'once') return { try_occurrence: p.occurrence_id, ...(day ? { try_income: day.income_id, try_day: day.scheduled_date } : {}) }
  return {
    try_commitment: p.commitment_id,
    ...(day ? { try_income: day.income_id, try_pick: pick! } : {}),
    ...(p.paid_from?.scope === 'once' ? { try_occurrence: p.occurrence_id } : {}),
  }
}

interface Move {
  name: string
  from: string
  to: string
  /** Whether each of the two rests on an income without an exact amount. */
  about: [from: boolean, to: boolean]
}

/** The figures of the stretches a choice moves, and the ones it leaves: the bank's balance and the lowest point. */
export function moves(now: EstimateCurrency, then: EstimateCurrency, asOf: string, arrived: StretchIncome[] = []): Move[] {
  const out: Move[] = []
  let bank: Move | undefined
  now.stretches.forEach((s, i) => {
    const t = then.stretches[i]
    if (!t) return
    const name = groupName(s, now.stretches[i + 1]?.starts_with, asOf, i === 0 ? arrived : []).title
    const stands = !!s.after_payments && !!t.after_payments
    const [a, b] = s.after_payments && t.after_payments ? [s.after_payments, t.after_payments] : [s.payments, t.payments]
    if (a.amount === b.amount) return
    out.push({ name: name + (stands ? ', after its payments' : ', its payments'), from: a.amount, to: b.amount, about: [stands && s.about, stands && t.about] })
    if (!bank && s.in_bank && t.in_bank) bank = { name: 'In the bank on ' + shortDay(s.in_bank.date, asOf), from: s.in_bank.amount.amount, to: t.in_bank.amount.amount, about: [s.in_bank.about, t.in_bank.about] }
  })
  if (bank) out.push(bank)
  const [a, b] = [now.standing?.lowest, then.standing?.lowest]
  if (a && b) out.push({ name: 'Lowest, ' + dayOrToday(b.date, asOf), from: a.amount.amount, to: b.amount.amount, about: [a.about, b.about] })
  return out
}

/** What the choice would change, worked out by the server before anything is saved. */
function WhatChanges({ c, asOf, until, tried }: { c: EstimateCurrency; asOf: string; until: string; tried: Try }) {
  useGhost()
  const id = useId()
  const q = useTriedEstimate(until, tried)
  const then = q.data?.currencies.find((x) => x.currency === c.currency)
  const arrived = useArrived(asOf)(c.currency)
  const rows = then && moves(c, then, asOf, arrived)
  return (
    <section aria-labelledby={id} className="mt-4" data-testid="what-changes">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={id} className="text-sm font-medium">
          What changes
        </h3>
        <EstimateChip />
      </div>
      {q.isError ? (
        <p className="mt-1 text-small text-muted-foreground">
          This could not be worked out just now. You can still save.{' '}
          <button type="button" onClick={() => void q.refetch()} className="inline-flex min-h-6 items-center font-medium text-link underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-lg:min-h-11">
            Try again
          </button>
        </p>
      ) : !rows ? (
        <div role="status" className="mt-2 space-y-3 rounded-xl border border-border p-3">
          <span className="sr-only">Working out what changes…</span>
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-4 w-3/5" />
        </div>
      ) : (
        <dl className="mt-2 divide-y divide-border rounded-xl border border-border px-3 text-small">
          {rows.length === 0 && <div className="py-2 text-muted-foreground">Nothing in the time shown.</div>}
          {rows.map((r) => (
            <div key={r.name} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2">
              <dt className="min-w-0 [overflow-wrap:anywhere]">{r.name}</dt>
              <dd className="ml-auto tabular-nums">
                {r.from === r.to ? (
                  <>
                    {r.about[1] && <About />}
                    <strong className="font-semibold">{formatAmount(r.to)}</strong> {c.currency}, the same
                  </>
                ) : (
                  <>
                    {r.about[0] && <About />}
                    <span className="text-muted-foreground">{formatAmount(r.from)}</span> to {r.about[1] && <About />}
                    <strong className="font-semibold">{formatAmount(r.to)}</strong> {c.currency}
                  </>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  )
}

const RADIO = 'flex cursor-pointer items-start gap-3 rounded-xl border p-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring'

function Choice({ name, checked, title, words, came, onChoose, disabled }: { name: string; checked: boolean; title: string; words: string; /** The day its money came. */ came?: string; onChoose: () => void; disabled?: boolean }) {
  return (
    <label className={cn(RADIO, checked ? 'border-primary bg-secondary' : 'border-border hover:bg-muted/40', disabled && 'opacity-60')}>
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onChoose} data-autofocus={checked ? '' : undefined} className="mt-0.5 size-4 shrink-0 accent-primary focus-visible:outline-none" />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span className="text-sm font-semibold">{title}</span>{' '}
          {came && <StatusPill status="paid" timing={null} label={'arrived ' + came} size="xs" />}
        </span>{' '}
        <span className={cn('block text-xs', checked ? 'text-secondary-foreground' : 'text-muted-foreground')}>{words}</span>
      </span>
    </label>
  )
}

/**
 * "Which salary pays this?" (ADR-0127): a grouping and nothing else. It moves a payment into another stretch and leaves
 * its due date, its status and its day in the estimate as they are; paying later is a plan of its own, offered from here.
 */
export function PaidFromSheet({ payment: p, estimate: c, asOf, until, canPlan, focusBack, onClose }: { payment: EstimatePayment; estimate: EstimateCurrency; asOf: string; until: string; canPlan: boolean; focusBack: () => boolean; onClose: () => void }) {
  const [planning, setPlanning] = useState(false)
  return (
    <GuardedSheet onClose={onClose}>
      <SheetContent
        title={planning ? 'Plan to pay it later' : 'Which salary pays this?'}
        description={
          <>
            {p.name} · <TextWithAmounts text={formatAmount(p.amount.amount) + ' ' + p.amount.currency} /> · due <DateText value={p.due_date} />
          </>
        }
        focusInstead={focusBack}
      >
        {planning ? <PlanInstead id={p.occurrence_id} onClose={onClose} /> : <ChooseForm p={p} c={c} asOf={asOf} until={until} onPlan={canPlan ? () => setPlanning(true) : undefined} onClose={onClose} />}
      </SheetContent>
    </GuardedSheet>
  )
}

interface FormProps {
  p: EstimatePayment
  c: EstimateCurrency
  asOf: string
  until: string
  onPlan?: () => void
  onClose: () => void
}

/** The form needs the days that arrived: one of them can be what is stored. */
function ChooseForm(props: FormProps) {
  const days = useDaysAround(props.asOf)
  const incomes = useIncomes()
  if (days.data && incomes.data) return <Form {...props} around={days.data.items} incomes={incomes.data} />
  const failed = [days, incomes].find((q) => q.isError)
  return failed ? <FailedState title="Could not load the salaries" error={failed.error} onRetry={() => void Promise.all([days, incomes].map((q) => q.isError && q.refetch()))} /> : <LoadingState label="the salaries" />
}

function Form({ p, c, asOf, until, onPlan, onClose, around, incomes }: FormProps & { around: IncomeDay[]; incomes: ExpectedIncome[] }) {
  const id = useId()
  const online = useOnline()
  const toast = useToast()
  const refresh = useInvalidateEstimate()
  const had = p.paid_from
  const all = daysOf(around, c)
  const stored = had?.income_id ? (had.scope === 'once' ? all.find((d) => d.income_id === had.income_id && d.scheduled_date === had.scheduled_date) : had.pick ? dayOf(all, had.income_id, had.pick, p.due_date) : undefined) : undefined
  const own = stored?.skipped ? undefined : stored
  // What is still to come, the last one of each salary that came before the due date, and the one that is stored.
  const coming = new Set(c.incomes.filter((i) => i.expected_date >= asOf || i.counts_on !== null).map((i) => i.income_id + ' ' + i.scheduled_date))
  const running = incomes.filter((i) => !i.end_date || i.end_date >= p.due_date).map((i) => i.id)
  const came = running.map((id) => dayOf(all.filter((d) => d.came), id, 'on_or_before', p.due_date))
  const days = all.filter((d) => coming.has(keyOf(d)) || d === own || came.includes(d)).sort((a, b) => (a.expected_date < b.expected_date ? -1 : 1))
  const [opened] = useState({ key: own ? keyOf(own) : had?.income_id ? STORED : '', often: (had?.scope ?? 'once') as Often })
  const [key, setKey] = useState(opened.key)
  const [often, setOften] = useState<Often>(opened.often)
  const day = days.find((i) => keyOf(i) === key) ?? null
  const pick = day ? pickOf(all, day, p.due_date) : null
  const kept = key === STORED
  const everyTime = !day || pick !== null
  const chosen: Often = everyTime ? often : 'once'
  // Without a salary before or after, how often says nothing.
  const changed = key !== opened.key || (had !== null && !kept && chosen !== opened.often)
  const waits = !!day && !day.came && day.expected_date > p.due_date
  const m = useSave<Before>({
    what: 'Which salary pays ' + p.name,
    mutationFn: async () => {
      const was = await before(p)
      await save(p, was, day, chosen, pick)
      return was
    },
    onSuccess: async (was) => {
      await refresh()
      toast({
        title: day ? p.name + ' is paid from ' + day.name : p.name + ' is grouped by its due date',
        description: chosen === 'every_time' ? 'Every time. Nothing is sent to a bank.' : 'Only this time. Nothing is sent to a bank.',
        undo: async () => {
          await putBack(p, was, chosen)
          await refresh()
        },
      })
      onClose()
    },
    onError: () => void refresh(),
  })
  useSheetUnsaved(changed && !m.isSuccess, m.tracked)
  const often2 = (k: Often, label: string) => (
    <button
      key={k}
      type="button"
      aria-pressed={chosen === k}
      disabled={kept || (k === 'every_time' && !everyTime)}
      onClick={() => setOften(k)}
      className={cn('min-h-8 rounded-lg px-3 text-small font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60 max-lg:min-h-11', chosen === k ? 'border border-border-control bg-surface font-semibold text-foreground' : 'text-muted-foreground hover:text-foreground')}
    >
      {label}
    </button>
  )
  return (
    <form
      noValidate
      aria-label="Which salary pays this?"
      onSubmit={(e) => {
        e.preventDefault()
        if (changed && !m.isPending) m.mutate()
      }}
    >
      <fieldset>
        <legend className="sr-only">Salary</legend>
        <div className="grid grid-cols-1 gap-2">
          <Choice name={id} checked={key === ''} onChoose={() => setKey('')} title="By its due date" words={'Due ' + shortDay(p.due_date, asOf) + '. This is how Ledger does it on its own.'} />
          {opened.key === STORED && <Choice name={id} checked={kept} onChoose={() => setKey(STORED)} title={had!.income_name ?? 'The chosen salary'} words="Chosen before, but no day of it fits this payment now. It is grouped by its date." />}
          {days.map((i) => {
            const pk = pickOf(all, i, p.due_date)
            return (
              <Choice
                key={keyOf(i)}
                name={id}
                checked={key === keyOf(i)}
                onChoose={() => setKey(keyOf(i))}
                title={i.name + ', ' + shortDay(i.expected_date, asOf)}
                came={i.came ? shortDay(i.came, asOf) : undefined}
                words={pk === 'after' ? 'Always the first ' + i.name + ' after the due date, if you choose every time.' : pk === 'on_or_before' ? 'Always the last ' + i.name + ' up to the due date, if you choose every time.' : 'Only for this payment.'}
              />
            )
          })}
        </div>
      </fieldset>
      {days.length === 0 && <p className="mt-3 text-small text-muted-foreground">No income in {c.currency} is expected in the time shown.</p>}
      {waits && (
        <div role="note" data-testid="salary-after-due" className="mt-3 rounded-xl bg-status-overdue-bg p-3 text-small text-status-overdue">
          <p className="flex items-start gap-2">
            <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0">
              <strong className="font-semibold">Due {shortDay(p.due_date, asOf)}, before this salary comes.</strong> The payment still counts on {shortDay(p.date, asOf)}. Only its group changes.
            </span>
          </p>
          {onPlan && (
            <p className="mt-1 pl-6">
              <button type="button" onClick={onPlan} className="inline-flex min-h-6 items-center text-left font-medium underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-lg:min-h-11">
                Plan to pay it later instead
              </button>
            </p>
          )}
        </div>
      )}
      <div className="mt-4 space-y-1">
        <p id={id + '-often'} className="text-sm font-medium">
          How often
        </p>
        <div role="group" aria-labelledby={id + '-often'} className="inline-flex max-w-full flex-wrap gap-1 rounded-xl border border-border bg-muted p-1">
          {often2('once', 'Only this time')}
          {often2('every_time', 'Every time')}
        </div>
        {!everyTime && <p className="text-xs text-muted-foreground">Every time needs the salary next to the due date, before or after it.</p>}
      </div>
      {changed && <WhatChanges c={c} asOf={asOf} until={until} tried={tryOf(p, day, chosen, pick)} />}
      <p className="mt-4 flex items-start gap-1.5 text-small text-muted-foreground">
        <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <span className="min-w-0">A grouping, not a payment. Nothing is sent to a bank, and you can take it back here at any time.</span>
      </p>
      <FormError className="mt-4" message={m.error ? (lostAnswer(m.error) ? notConfirmedText(m.error) : 'Not saved: ' + m.error.message) : undefined} />
      {!online && <p className="mt-4 text-small text-status-stale">You are offline: this cannot be saved now.</p>}
      <div className="mt-5 flex flex-wrap gap-2">
        <Button type="submit" disabled={!changed || m.isPending || !online}>
          {m.isPending ? 'Saving…' : 'Save'}
        </Button>
        <SheetCancel variant="outline" onCancel={onClose} busy={m.isPending}>
          Cancel
        </SheetCancel>
      </div>
    </form>
  )
}

/** The deferral form of the monthly view, for the payment this sheet is about. */
function PlanInstead({ id, onClose }: { id: string; onClose: () => void }) {
  const online = useOnline()
  const refresh = useInvalidateEstimate()
  const q = useQuery({ queryKey: ['occurrences', 'detail', id], queryFn: () => getOccurrence(id) })
  if (!q.data) return q.isError ? <FailedState title="Could not load this payment" error={q.error} onRetry={() => void q.refetch()} /> : <LoadingState label="this payment" />
  return (
    <PlanForm
      item={q.data}
      plan={q.data.deferral ?? undefined}
      offline={!online}
      onClose={onClose}
      onSaved={() => {
        void refresh()
        onClose()
      }}
    />
  )
}

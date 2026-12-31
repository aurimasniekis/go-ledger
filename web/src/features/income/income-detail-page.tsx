import { useState, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowDown, ArrowUp, Bell, BellOff, CalendarDays, CircleCheck, History, Link2, PenLine, Sparkles, TriangleAlert, type LucideIcon } from 'lucide-react'
import { ActionsMenu, backTo, type MenuAction } from '@/components/actions-menu'
import { Breadcrumb } from '@/components/breadcrumb'
import { Card, IconBox, Section, cardLinkClass } from '@/components/card'
import { Chip, CorrectionChip } from '@/components/chips'
import { FormError } from '@/components/form-error'
import { Amount, DateText } from '@/components/formatted'
import { Money } from '@/components/money'
import { PageHeader } from '@/components/page-header'
import { NoAccess, PageState } from '@/components/page-state'
import { RelativeTime } from '@/components/relative-time'
import { DisconnectedState, FailedState, LoadingState } from '@/components/state-panels'
import { useToast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { NetworkError } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { formatAmount, namedAmount } from '@/lib/format'
import { isGone, lostAnswer, notConfirmedText, useSave } from '@/lib/saves'
import { cn } from '@/lib/utils'
import { useAlertKinds } from '@/features/alerts/api'
import { useArrived, useEstimate } from '@/features/estimate/api'
import { About, BankChip, EstimateChip } from '@/features/estimate/chips'
import { dateOfDay, dayNumber, dayOrToday, daysBetween, groupName, plural, shortDay } from '@/features/estimate/model'
import { DayBlock } from '@/features/estimate/open-row'
import type { EstimateCurrency } from '@/features/estimate/types'
import { patchIncome, useIncome, useIncomeDays, useInvalidateIncome, useSplit } from './api'
import { DayState, DifferentChip } from './day-state'
import { EditIncomeSheet } from './edit-sheet'
import { DeleteIncomeDialog, EndIncomeDialog } from './end-income'
import { differs, entryComes, incomeIds, isPartial, isSplit, monthName, partDay, WEEKEND_CHOICES } from './model'
import type { IncomeArrival, IncomeDay, IncomeEntry, IncomeSplit, Money as MoneyT } from './types'
import { useDayAnswer, type DayAnswer } from './use-day'
import { WhichOneSheet } from './which-one'

const BACK = { to: '/commitments/income', label: 'Expected income' }

type Open = { what: 'edit' | 'end' | 'delete'; trigger: HTMLElement | null } | { what: 'which'; day: IncomeDay; search: boolean; trigger: HTMLElement | null }

/** The day that needs an answer first: a question, then a late one, a part, an unusual amount, one the bank was not read for. */
function pressing(days: IncomeDay[]): IncomeDay | undefined {
  const newest = [...days].sort((a, b) => (a.expected_date < b.expected_date ? 1 : -1))
  const arrived = newest.find((d) => d.state === 'arrived' || d.state === 'skipped')
  return (
    newest.find((d) => d.questions.length > 0) ??
    newest.find((d) => d.state === 'late') ??
    newest.find(isPartial) ??
    newest.find((d) => d === arrived && d.decision === null && differs(d) !== null) ??
    newest.find((d) => d.state === 'not_checked')
  )
}

/** /commitments/income/$id: one income, the day that needs an answer, and each time it came. */
export function IncomeDetailPage({ id }: { id: string }) {
  const me = useMe()
  const grants = me.data?.grants
  const one = useIncome(id)
  // A part of a split salary shows the whole salary: it is entered, changed and ended as one.
  const splitId = one.data?.split?.id
  const whole = useSplit(splitId)
  const q = splitId ? whole : one
  const nav = useNavigate()
  const today = me.data?.reporting?.today
  const days = useIncomeDays(today ? { ...(splitId ? {} : { income_id: id }), from: dateOfDay(dayNumber(today) - 320), to: dateOfDay(dayNumber(today) + 45) } : {}, !!today && !!one.data && holds(grants, 'income:read'))
  const estimate = useEstimate(undefined, undefined, holds(grants, 'income:read') && holds(grants, 'commitments:read'))
  const [open, setOpen] = useState<Open | null>(null)
  if (!q.data) {
    if (me.data && !holds(grants, 'income:read'))
      return (
        <PageState back={BACK} title="Expected income">
          <NoAccess>Your role cannot read expected income (it lacks income:read).</NoAccess>
        </PageState>
      )
    if (q.isError && isGone(q.error))
      return (
        <PageState back={BACK} title="Income not found" description="It may have been deleted.">
          <Link to="/commitments/income" className="underline">
            All expected income
          </Link>
        </PageState>
      )
    return (
      <PageState back={BACK} title="Expected income" loading={!q.isError}>
        {!q.isError ? (
          <LoadingState label="the income" />
        ) : q.error instanceof NetworkError ? (
          <DisconnectedState onRetry={() => void q.refetch()}>The income could not be loaded.</DisconnectedState>
        ) : (
          <FailedState title="Could not load this income" error={q.error} onRetry={() => void q.refetch()} />
        )}
      </PageState>
    )
  }
  const i: IncomeEntry = q.data
  const ids = incomeIds(i)
  const items = days.data?.items.filter((d) => ids.includes(d.income_id))
  const canWrite = holds(grants, 'income:write')
  const c = estimate.data?.currencies.find((x) => x.currency === i.amount.currency)
  const hot = items && pressing(items)
  const when = entryComes(i)
  const ended = !!i.end_date && !!today && i.end_date < today
  const onOpen = (o: Open) => setOpen(o)
  const close = () => setOpen(null)
  return (
    <section aria-labelledby="income-detail-title">
      <Breadcrumb>
        <Link to={BACK.to}>{BACK.label}</Link>
      </Breadcrumb>
      <PageHeader
        titleId="income-detail-title"
        title={i.name}
        description={
          <>
            {i.amount_kind === 'about' && 'About '}
            <Amount amount={i.amount.amount} currency={i.amount.currency} /> · {when.charAt(0).toLowerCase() + when.slice(1)}
            {i.account && ' · to ' + i.account.name}
            {ended && (
              <>
                {' '}
                · ended <DateText value={i.end_date!} />
              </>
            )}
          </>
        }
        actions={
          canWrite ? (
            <>
              <Button id="income-change" variant="outline" onClick={(e) => onOpen({ what: 'edit', trigger: e.currentTarget })}>
                <PenLine aria-hidden className="size-4" />
                Change
              </Button>
              <ActionsMenu
                id="income-more"
                name={i.name}
                label="More"
                actions={[
                  ...(ended || !today ? [] : [{ key: 'end', label: 'It no longer comes…', onSelect: (trigger: HTMLElement | null) => onOpen({ what: 'end', trigger }) }]),
                  { key: 'delete', label: 'Delete…', destructive: true, apart: !ended, onSelect: (trigger: HTMLElement | null) => onOpen({ what: 'delete', trigger }) },
                ]}
              />
            </>
          ) : undefined
        }
      />
      <div className="space-y-4">
        {!i.account_id && (
          <p role="note" className="rounded-card border border-border bg-surface p-4 text-small shadow-card">
            It names no account, so no outlook counts it.{canWrite && ' Choose one with Change.'}
          </p>
        )}
        {hot && today && <Pressing key={hot.income_id + hot.scheduled_date + hot.version} day={hot} income={i} estimate={c} today={today} canWrite={canWrite} onOpen={onOpen} />}
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
          <div className="grid min-w-0 grid-cols-1 gap-4 lg:col-span-8">
            {!days.data || !items ? (
              days.isError ? (
                <FailedState title="Could not load its days" error={days.error} onRetry={() => void days.refetch()} />
              ) : (
                <LoadingState label="its days" />
              )
            ) : (
              <>
                {isSplit(i) ? <Parts i={i} /> : <LastTimes days={items} income={i} today={days.data.as_of} />}
                <EachTime days={items} income={i} today={days.data.as_of} canWrite={canWrite} onOpen={onOpen} />
              </>
            )}
          </div>
          <div className="grid min-w-0 grid-cols-1 gap-4 lg:col-span-4">
            <Alerts enabled={holds(grants, 'settings:read')} />
            {c && today && !ended && <GoesOut c={c} today={today} />}
            <Entered i={i} when={when} />
          </div>
        </div>
      </div>
      {open?.what === 'edit' && <EditIncomeSheet income={i} focusBack={backTo(open.trigger)} onClose={close} onEnd={today && !i.end_date ? () => setOpen({ what: 'end', trigger: open.trigger }) : undefined} />}
      {open?.what === 'which' && <WhichOneSheet day={open.day} search={open.search} focusBack={backTo(open.trigger)} onClose={close} />}
      {today && <EndIncomeDialog income={i} today={today} open={open?.what === 'end'} onClose={close} />}
      <DeleteIncomeDialog income={open?.what === 'delete' ? i : undefined} onClose={close} onDeleted={() => void nav({ to: '/commitments/income' })} />
    </section>
  )
}

const TONE = { late: 'border-status-overdue', ask: 'border-dashed border-status-upcoming', plain: 'border-border' }
const TILE = { late: 'bg-status-overdue-bg text-status-overdue', ask: 'bg-status-upcoming-bg text-status-upcoming', plain: '' }

function Box({ label, chip, dashed, strong, children }: { label: ReactNode; chip: ReactNode; dashed?: boolean; strong?: boolean; children: ReactNode }) {
  return (
    <div className={cn('min-w-[min(12rem,100%)] flex-1 rounded-xl border p-3', dashed ? 'border-dashed border-border-control' : strong ? 'border-border-control bg-muted' : 'border-border')}>
      <p className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{label}</span>
        {chip}
      </p>
      <p className="mt-1.5">{children}</p>
    </div>
  )
}
const Figure = ({ m, about }: { m: MoneyT; about?: boolean }) => (
  <>
    {about && <About />}
    <Money amount={m.amount} currency={m.currency} size="stat" />
  </>
)

/** The one day that needs the person: what happened, what it does to the estimate, and the answers. */
function Pressing({ day: d, income: i, estimate: c, today, canWrite, onOpen }: { day: IncomeDay; income: IncomeEntry; estimate?: EstimateCurrency; today: string; canWrite: boolean; onOpen: (o: Open) => void }) {
  const online = useOnline()
  const toast = useToast()
  const refresh = useInvalidateIncome()
  const answer = useDayAnswer()
  // "Expect this from now on": the income first, then that the day is complete. A failed second step says what is saved.
  const [amountSaved, setAmountSaved] = useState(false)
  const usual = useSave<void>({
    what: 'The new usual amount',
    mutationFn: async () => {
      if (!amountSaved) await patchIncome(i.id, i.version, { amount: d.arrived })
      setAmountSaved(true)
      if (d.state !== 'arrived' || d.decision === null) await answer.mutateAsync({ day: d, decision: 'complete' })
    },
    onSuccess: async () => {
      await refresh()
      toast({ title: i.name + ' has a new usual amount', description: 'It counts from the next time on. Days that are past keep what was expected of them.' })
    },
    onError: () => void refresh(),
  })
  const busy = answer.isPending || usual.isPending || !online
  const send = (a: DayAnswer) => !busy && answer.mutate(a)
  const linked = d.arrivals.filter((a) => a.counts && a.transaction_id)
  const inEstimate = c?.incomes.find((x) => x.income_id === d.income_id && x.scheduled_date === d.scheduled_date)
  const low = c?.standing?.lowest
  const about = d.amount_kind === 'about'
  const month = monthName(d.expected_date)
  const search = (e: { currentTarget: HTMLElement }) => onOpen({ what: 'which', day: d, search: true, trigger: e.currentTarget })
  const expected = (
    <Chip icon={CalendarDays} className="h-auto min-h-6 flex-wrap">
      Expected <DateText value={d.expected_date} />
    </Chip>
  )
  let tone: keyof typeof TONE = 'plain'
  let icon: LucideIcon
  let title: ReactNode
  let chip: ReactNode = expected
  let body: ReactNode
  let buttons: ReactNode
  if (d.questions.length > 0) {
    tone = 'ask'
    icon = Sparkles
    title = d.questions.length === 1 ? 'Is this ' + d.name + '?' : d.questions.length + ' payments may be ' + d.name
    body = (
      <>
        <ul className="mt-1 text-small">
          {d.questions.map((x) => (
            <li key={x.transaction_id} className="[overflow-wrap:anywhere]">
              <Amount amount={x.amount.amount} currency={x.amount.currency} className="font-semibold" /> on <DateText value={x.date} />
              {x.text ? ', ' + x.text : ''}
              {x.pending && ', not booked yet'}
            </li>
          ))}
        </ul>
        <p className="mt-1 text-small text-muted-foreground">Until you choose, the estimate does not add that part, so it can’t be counted twice.</p>
      </>
    )
    buttons = (
      <Button disabled={!online} onClick={(e) => onOpen({ what: 'which', day: d, search: false, trigger: e.currentTarget })}>
        Choose the payment
      </Button>
    )
  } else if (d.state === 'late' && !isPartial(d)) {
    tone = 'late'
    icon = TriangleAlert
    title = plural(d.days_late, 'day') + ' late'
    body = (
      <>
        <p className="mt-1 text-small text-muted-foreground">
          No payment at the bank fits it.
          {inEstimate?.checked_at && (
            <>
              {' '}
              {d.account?.institution ?? 'The bank'} was read <RelativeTime value={inEstimate.checked_at} />.
            </>
          )}
        </p>
        {low && (
          <div className="mt-4 flex flex-wrap gap-2">
            <Box label={'Lowest without it, ' + dayOrToday(low.date, today)} chip={<EstimateChip />} dashed>
              <Figure m={low.amount} about={low.about} />
            </Box>
            <Box label="It would bring" chip={<CorrectionChip>Entered by you</CorrectionChip>}>
              <Figure m={d.amount} about={about} />
            </Box>
          </div>
        )}
        <p className="mt-2 text-xs text-muted-foreground">More than 3 days late, so the estimate does not count it. It is in the bank balance once it arrives.</p>
      </>
    )
    buttons = (
      <>
        <Button disabled={!online} onClick={search}>
          Choose the payment
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => send({ day: d, decision: 'skipped' })}>
          Not coming this time
        </Button>
      </>
    )
  } else if (d.state === 'not_checked' && !isPartial(d)) {
    icon = History
    title = 'Not checked since it was due'
    body = (
      <p className="mt-1 text-small text-muted-foreground">
        {d.account?.institution ?? 'The bank'} was {inEstimate?.checked_at ? <>last read <RelativeTime value={inEstimate.checked_at} /></> : 'not read since'}, so Ledger cannot say whether it arrived. It is not called late, and the estimate does not count it.
      </p>
    )
    buttons = (
      <>
        <Button asChild variant="outline">
          <Link to="/connections">Bank connections</Link>
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => send({ day: d, decision: 'skipped' })}>
          Not coming this time
        </Button>
      </>
    )
  } else {
    const part = isPartial(d)
    const way = part ? 'less' : differs(d)
    // Signed, and the server's: what the whole day came to against what was expected of it.
    const off = d.state === 'arrived' && d.difference ? { ...d.difference, amount: d.difference.amount.replace(/^-/, '') } : null
    icon = way === 'more' ? ArrowUp : ArrowDown
    title = part ? (
      <>
        {month} came in part, <Amount amount={d.remaining.amount} currency={d.remaining.currency} /> {d.state === 'expected' ? 'is still to come' : 'has not come'}
      </>
    ) : off ? (
      <>
        {month} came with <Amount amount={off.amount} currency={off.currency} /> {way} than usual
      </>
    ) : (
      month + ' came with ' + way + ' than usual'
    )
    chip = <DayState day={d} />
    body = (
      <>
        <div className="mt-3 flex flex-wrap gap-2">
          <Box label="You expected" chip={<CorrectionChip>Entered by you</CorrectionChip>}>
            <Figure m={d.amount} about={about} />
          </Box>
          <Box label={linked.length > 1 ? 'Arrived in ' + linked.length + ' parts' : linked[0] ? <>Arrived <DateText value={linked[0].date} /></> : 'Arrived'} chip={<BankChip />} strong>
            <Figure m={d.arrived} />
          </Box>
        </div>
        <p className="mt-3 text-small text-muted-foreground">
          {part
            ? d.state === 'expected'
              ? 'What arrived is in the bank balance. The estimate still counts the rest as on its way. Is that all of it?'
              : 'What arrived is in the bank balance. The rest has not come, and the estimate does not count it. Is that all of it?'
            : 'It is already in the bank balance, so the estimate does not add it again. ' + (isSplit(i) ? 'The other parts stay as they are.' : 'Is this the new usual amount?')}
        </p>
      </>
    )
    buttons = (
      <>
        <Button disabled={busy} onClick={() => send({ day: d, decision: 'complete' })}>
          {part ? 'That is all of it' : 'Only this time'}
        </Button>
        {isSplit(i) ? (
          // A part belongs to its salary: another amount is entered there, where the other parts are seen too.
          <Button variant="outline" disabled={!online} onClick={(e) => onOpen({ what: 'edit', trigger: e.currentTarget })}>
            Change the salary…
          </Button>
        ) : (
          <Button variant="outline" disabled={busy} onClick={() => usual.mutate()}>
            <span>
              Expect {about && 'about '}
              <Amount amount={d.arrived.amount} currency={d.arrived.currency} /> from now on
            </span>
          </Button>
        )}
        {linked.length === 1 && (
          <Button variant="ghost" disabled={busy} onClick={() => send({ day: d, refuse: [linked[0]!.transaction_id!] })}>
            Wrong payment
          </Button>
        )}
      </>
    )
  }
  const failed = usual.error ?? answer.error
  return (
    <section aria-label="Needs your answer" data-testid="income-pressing" className={cn('flex items-start gap-3 rounded-card border bg-surface p-4 shadow-card sm:p-5', TONE[tone])}>
      <IconBox icon={icon} size="md" className={cn('max-sm:hidden', TILE[tone])} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-heading font-semibold [overflow-wrap:anywhere]">{title}</h2>
          {chip}
        </div>
        {body}
        <FormError className="mt-3" message={failed ? (usual.error && amountSaved ? 'The new usual amount is saved. That this day is complete is not: try again.' : lostAnswer(failed) ? notConfirmedText(failed) : 'Not saved: ' + failed.message) : undefined} />
        {!online && canWrite && <p className="mt-3 text-small text-status-stale">You are offline: an answer cannot be saved now.</p>}
        {canWrite && <div className="mt-4 flex flex-wrap gap-2">{buttons}</div>}
      </div>
    </section>
  )
}

/** "part 1 of 3" of a split salary, or "a part it no longer has". */
const partOf = (d: IncomeDay) => (d.split ? (d.split.part ? 'part ' + d.split.part + ' of ' + d.split.parts : 'a part it no longer has') : '')

/** How a salary is split: each part with its day, what it is of the whole and what that comes to. */
function Parts({ i }: { i: IncomeSplit }) {
  return (
    <Section title={'Paid in ' + i.parts.length + ' parts'}>
      <ol data-testid="income-parts" className="divide-y divide-border">
        {i.parts.map((p, n) => (
          <li key={p.income_id} className="@container flex flex-wrap items-center gap-x-3 gap-y-1 py-3 first:pt-0 last:pb-0">
            <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-lg bg-muted text-small font-semibold text-muted-foreground">
              {n + 1}
            </span>
            <div className="min-w-[min(9rem,100%)] flex-1">
              <p className="text-small font-semibold">
                {partDay(p.schedule).charAt(0).toUpperCase() + partDay(p.schedule).slice(1)}
                {p.schedule.kind === 'day_of_month' && p.schedule.weekend !== 'same' && <span className="font-normal text-muted-foreground">{p.schedule.weekend === 'before' ? ', or the last working day before' : ', or the Monday after'}</span>}
              </p>
              <p className="text-xs text-muted-foreground">
                {p.share === 'percent' ? p.percent + ' % of the whole' : p.share === 'rest' ? 'The rest' : 'A set amount'}
                {p.next && (
                  <>
                    {' · next '}
                    <DateText value={p.next.expected_date} />
                  </>
                )}
              </p>
            </div>
            <span className="ml-auto max-w-full text-right text-sm">
              {i.amount_kind === 'about' && <About />}
              <Money amount={p.amount.amount} currency={p.amount.currency} fit alignEnd />
            </span>
          </li>
        ))}
      </ol>
      <p className="mt-3 flex flex-wrap items-baseline justify-between gap-2 border-t border-border-control pt-3 text-small font-semibold">
        <span>The whole salary</span>
        <span className="@container ml-auto max-w-full min-w-[min(9rem,100%)] text-right">
          {i.amount_kind === 'about' && <About />}
          <Money amount={i.amount.amount} currency={i.amount.currency} size="inline" fit alignEnd />
        </span>
      </p>
    </Section>
  )
}

/** The last six times against the usual amount. Heights are for drawing; the figures are in the list below, too. */
function LastTimes({ days, income: i, today }: { days: IncomeDay[]; income: IncomeEntry; today: string }) {
  const list = days
    .filter((d) => d.expected_date <= today || d.arrivals.some((a) => a.counts))
    .sort((a, b) => (a.expected_date < b.expected_date ? -1 : 1))
    .slice(-6)
  if (list.filter((d) => d.arrivals.some((a) => a.counts)).length < 2) return null
  const usual = Number(i.amount.amount)
  const max = Math.max(usual, ...list.map((d) => Number(d.arrived.amount))) * 1.15 || 1
  const pct = (n: number) => (n / max) * 88
  const cols = { gridTemplateColumns: 'repeat(' + list.length + ', minmax(0, 1fr))' }
  const last = list.length - 1
  return (
    <Section title={list.length === 6 ? 'The last six times' : 'The last ' + list.length + ' times'}>
      <figure role="group" aria-label={'What arrived the last ' + list.length + ' times, against the usual amount'}>
        <div className="relative h-44">
          <ul className="absolute inset-0 grid items-end gap-2 border-b border-border-control sm:gap-6" style={cols}>
            {list.map((d, n) => {
              const came = d.arrivals.some((a) => a.counts)
              const off = differs(d) !== null || isPartial(d)
              return (
                <li key={d.scheduled_date} aria-label={d.expected_date + ': ' + (came ? namedAmount(d.arrived.amount) + ' ' + d.arrived.currency : d.state === 'skipped' ? 'did not come' : 'not arrived')} className="relative flex h-full flex-col items-center justify-end">
                  <span aria-hidden className={cn('absolute text-label font-semibold whitespace-nowrap tabular-nums', n < last && 'max-sm:hidden')} style={{ bottom: 'calc(' + Math.max(pct(usual), came ? pct(Number(d.arrived.amount)) : 0) + '% + 0.25rem)' }}>
                    {came ? formatAmount(d.arrived.amount) : d.state === 'skipped' ? 'skipped' : 'not yet'}
                  </span>
                  <span
                    aria-hidden
                    className={cn('w-full max-w-16 rounded-t-[4px]', came ? (off ? 'bg-chart-1' : 'border border-b-0 border-chart-1 bg-secondary') : d.state === 'skipped' ? 'border border-b-0 border-dashed border-border-control' : 'border-2 border-b-0 border-dashed border-status-overdue')}
                    style={{ height: pct(came ? Number(d.arrived.amount) : usual) + '%' }}
                  />
                </li>
              )
            })}
          </ul>
          <span aria-hidden className="absolute inset-x-0 border-t-2 border-dashed border-foreground" style={{ bottom: pct(usual) + '%' }} />
        </div>
        <ol aria-hidden className="mt-1.5 grid gap-2 text-center text-label text-muted-foreground sm:gap-6" style={cols}>
          {list.map((d, n) => (
            <li key={d.scheduled_date} className={n === last ? 'font-bold text-foreground' : undefined}>
              {shortDay(d.expected_date)}
            </li>
          ))}
        </ol>
        <figcaption className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
          <span className="flex items-center gap-2">
            <span aria-hidden className="w-5 border-t-2 border-dashed border-foreground" />
            <span>
              Usual, {i.amount_kind === 'about' && 'about '}
              <Amount amount={i.amount.amount} currency={i.amount.currency} />
            </span>
          </span>
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-sm border border-chart-1 bg-secondary" />
            Arrived
          </span>
          {list.some((d) => differs(d) !== null || isPartial(d)) && (
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="size-2.5 rounded-sm bg-chart-1" />
              Not the usual amount
            </span>
          )}
        </figcaption>
      </figure>
    </Section>
  )
}

function headline(d: IncomeDay): ReactNode {
  const came = d.arrivals.filter((a) => a.counts)
  if (came.length > 0)
    return (
      <>
        {d.state === 'arrived' ? 'Arrived ' : 'Partly arrived '}
        <DateText value={came.at(-1)!.date} />
        {came.length > 1 && ', in ' + came.length + ' parts'}
      </>
    )
  if (d.state === 'arrived') return 'Marked as complete'
  if (d.state === 'skipped') return 'Did not come this time'
  if (d.state === 'not_checked') return 'Not checked: the bank was not read since'
  return d.state === 'late' ? 'Not at the bank yet' : 'Still to come'
}

/** The bank payment behind a day, who linked it, and the way to undo that. */
function Arrival({ a, part = false, undo, busy }: { a: IncomeArrival; part?: boolean; undo?: (a: IncomeArrival) => void; busy: boolean }) {
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-x-2">
      {a.origin === 'auto' ? <Link2 aria-hidden className="size-3.5 shrink-0" /> : <CircleCheck aria-hidden className="size-3.5 shrink-0" />}
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {a.transaction_id ? (
          <Link to="/transactions/$id" params={{ id: a.transaction_id }} className="rounded-sm font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            {a.text ?? 'Bank payment'}
          </Link>
        ) : (
          'Bank payment, its data was deleted'
        )}
        {part && (
          <>
            , <Amount amount={a.amount.amount} currency={a.amount.currency} /> on <DateText value={a.date} />
          </>
        )}
        {a.origin === 'auto' ? ' · Linked by Ledger' : ' · Linked by you'}
        {!a.counts && ' · the bank withdrew it, so it does not count'}
      </span>
      {undo && a.transaction_id && (
        <button
          type="button"
          disabled={busy}
          onClick={() => undo(a)}
          aria-label={'Undo the link: ' + (a.text ?? 'bank payment') + ', ' + a.date}
          className="inline-flex min-h-6 items-center rounded-sm font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60 max-lg:min-h-11"
        >
          Undo
        </button>
      )}
    </span>
  )
}

/** Every time in the last year, newest first, and the next one. Undoing a link, or taking an answer back, starts here. */
function EachTime({ days, income: i, today, canWrite, onOpen }: { days: IncomeDay[]; income: IncomeEntry; today: string; canWrite: boolean; onOpen: (o: Open) => void }) {
  const online = useOnline()
  const answer = useDayAnswer()
  const [all, setAll] = useState(false)
  const next = days.filter((d) => d.expected_date > today && d.state === 'expected' && d.questions.length === 0 && !isPartial(d)).sort((a, b) => (a.expected_date < b.expected_date ? -1 : 1))[0]
  const list = [...days.filter((d) => d === next || d.expected_date <= today || d.state === 'arrived' || d.state === 'skipped' || d.questions.length > 0 || isPartial(d))].sort((a, b) => (a.expected_date < b.expected_date ? 1 : -1))
  const shown = all ? list : list.slice(0, 7)
  const undo = (d: IncomeDay) => (canWrite ? (a: IncomeArrival) => answer.mutate({ day: d, refuse: [a.transaction_id!] }) : undefined)
  const actionsOf = (d: IncomeDay): MenuAction[] => {
    if (!canWrite) return []
    const off = !online || answer.isPending
    const out: MenuAction[] = []
    if (d.questions.length > 0) out.push({ key: 'which', label: 'Which payment?', onSelect: (trigger) => onOpen({ what: 'which', day: d, search: false, trigger }) })
    if (d.decision === null) out.push({ key: 'link', label: d.arrivals.some((a) => a.counts) ? 'Add another payment…' : 'Choose the payment…', onSelect: (trigger) => onOpen({ what: 'which', day: d, search: true, trigger }) })
    if (isPartial(d)) out.push({ key: 'complete', label: 'That is all of it', disabled: off, onSelect: () => answer.mutate({ day: d, decision: 'complete' }) })
    if (d.decision === null && d.state !== 'arrived' && !d.arrivals.some((a) => a.counts)) out.push({ key: 'skip', label: 'Not coming this time', disabled: off, onSelect: () => answer.mutate({ day: d, decision: 'skipped' }) })
    if (d.decision !== null) out.push({ key: 'reopen', label: d.decision === 'skipped' ? 'It comes after all' : 'It was not all of it', disabled: off, onSelect: () => answer.mutate({ day: d, reopen: true }) })
    return out
  }
  return (
    <Card>
      <h2 className="px-4 pt-4 pb-3 text-heading font-semibold sm:px-5">Each time</h2>
      <FormError className="mx-4 mb-3 sm:mx-5" message={answer.error ? (lostAnswer(answer.error) ? notConfirmedText(answer.error) : 'Not saved: ' + answer.error.message) : undefined} />
      {shown.length === 0 ? (
        <p className="border-t border-border px-4 py-4 text-small text-muted-foreground sm:px-5">Its first time is still ahead{i.next ? <>: <DateText value={i.next.expected_date} /></> : ''}.</p>
      ) : (
        <ul data-testid="income-days">
          {shown.map((d) => {
            const came = d.arrivals.filter((a) => a.state === 'confirmed')
            return (
              <li key={d.income_id + d.scheduled_date} data-day={d.scheduled_date} className="@container border-t border-border px-4 py-3 sm:px-5">
                <div className="flex items-start gap-3 @max-[14rem]:flex-wrap sm:items-center">
                  <DayBlock date={d.expected_date} />
                  <div className="flex min-w-0 flex-1 flex-wrap @max-[14rem]:min-w-full items-center gap-x-4 gap-y-1">
                    <div className="min-w-[min(9rem,100%)] flex-1">
                      <p className="text-small font-semibold">{headline(d)}</p>
                      <p className="text-xs text-muted-foreground">
                        Expected <DateText value={d.expected_date} />
                        {d.split && ' · ' + partOf(d)}
                        {came.length === 1 && daysBetween(d.expected_date, came[0]!.date) !== 0 && ', came ' + plural(Math.abs(daysBetween(d.expected_date, came[0]!.date)), 'day') + (came[0]!.date > d.expected_date ? ' later' : ' earlier')}
                        {d.decision !== null && ' · you said so'}
                      </p>
                      {came.length === 1 && (
                        <p className="text-xs text-muted-foreground">
                          <Arrival a={came[0]!} undo={undo(d)} busy={!online || answer.isPending} />
                        </p>
                      )}
                    </div>
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <DifferentChip day={d} />
                      {d.state !== 'arrived' && <DayState day={d} />}
                      <span className="text-sm">
                        {came.length === 0 && d.amount_kind === 'about' && <About />}
                        {d.state !== 'skipped' && <Money amount={(came.length > 0 ? d.arrived : d.amount).amount} currency={d.amount.currency} className={came.length === 0 ? 'text-muted-foreground' : undefined} />}
                      </span>
                    </span>
                  </div>
                  <ActionsMenu id={'income-day-' + d.income_id + d.scheduled_date} name={d.name + ', ' + d.expected_date} actions={actionsOf(d)} className="-my-2 max-sm:-mr-2 @max-[14rem]:my-0 @max-[14rem]:ml-auto" />
                </div>
                {came.length > 1 && (
                  <ul className="mt-1.5 ml-12 space-y-1 @max-[14rem]:ml-0">
                    {came.map((a, n) => (
                      <li key={a.transaction_id ?? n} className="text-xs text-muted-foreground">
                        <Arrival a={a} part undo={undo(d)} busy={!online || answer.isPending} />
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {list.length > 7 && (
        <div className="border-t border-border px-4 py-2 sm:px-5">
          <Button variant="ghost" size="sm" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : 'Show all ' + list.length}
          </Button>
        </div>
      )}
    </Card>
  )
}

/** The two alerts about income, as they are set now. */
function Alerts({ enabled }: { enabled: boolean }) {
  const kinds = useAlertKinds(enabled).data?.filter((k) => k.kind === 'income_late' || k.kind === 'income_different')
  if (!kinds?.length) return null
  return (
    <Section
      title="Alerts"
      action={
        <Link to="/settings/alerts" className={cardLinkClass}>
          Alert settings
        </Link>
      }
    >
      <ul className="divide-y divide-border text-small">
        {kinds.map((k) => (
          <li key={k.kind} className="flex items-start justify-between gap-3 py-2 first:pt-0 last:pb-0">
            <span className="min-w-0">
              <span className="font-medium">{k.title}</span>
              {k.value !== null && <span className="block text-xs text-muted-foreground">more than {k.unit === 'percent' ? k.value + ' %' : plural(k.value, 'day')}</span>}
            </span>
            <Chip icon={k.enabled ? Bell : BellOff}>{k.enabled ? 'On' : 'Off'}</Chip>
          </li>
        ))}
      </ul>
    </Section>
  )
}

/** What goes out of the days from now to the next salary: the estimate's own first group, under the name it has on the Outlook. */
function GoesOut({ c, today }: { c: EstimateCurrency; today: string }) {
  const [first, second] = c.stretches
  const arrived = useArrived(today)(c.currency)
  if (!first || !second || first.items.length === 0) return null
  const name = groupName(first, second.starts_with, today, arrived)
  return (
    <Section
      title={name.title}
      action={
        <Link to="/outlook" className={cardLinkClass}>
          Outlook
        </Link>
      }
    >
      <p className="-mt-3 mb-2 text-xs text-muted-foreground">What goes out {name.until ?? 'of these days, to ' + shortDay(first.to, today)}</p>
      <ul className="divide-y divide-border text-small">
        {first.items.map((p) => (
          <li key={p.occurrence_id} className="flex flex-wrap justify-between gap-x-3 py-2 last:pb-0">
            <span className="min-w-0">
              {p.name}{' '}
              <span className="text-xs text-muted-foreground">
                due {shortDay(p.due_date, today)}
                {p.state === 'overdue' && ', overdue'}
                {p.paid_from?.income_id && p.salary_date && ', paid from ' + p.paid_from.income_name + ', ' + shortDay(p.salary_date, today)}
              </span>
            </span>
            <Amount amount={p.amount.amount} currency={p.amount.currency} className="font-medium tabular-nums" />
          </li>
        ))}
      </ul>
    </Section>
  )
}

function Entered({ i, when }: { i: IncomeEntry; when: string }) {
  const rows: [string, ReactNode][] = [
    [
      isSplit(i) ? 'The whole salary' : 'Usual amount',
      <>
        {i.amount_kind === 'about' && 'about '}
        <Amount amount={i.amount.amount} currency={i.amount.currency} />
        {i.amount_kind === 'exact' && ', exact'}
      </>,
    ],
    ['Comes', when.replace(/, or the (Friday before|Monday after)$/, '')],
    ...(isSplit(i) || i.schedule.kind === 'last_working_day' ? [] : ([['Not a working day', WEEKEND_CHOICES[i.schedule.weekend]]] as [string, ReactNode][])),
    ['Account', i.account ? i.account.name + ', ' + i.account.institution : i.account_id ? 'Not shown to you' : 'None'],
    ['Payer', i.payer_name ?? (i.payer_key ? 'Known' : 'Not known yet')],
    ['Next', i.next ? <DateText value={i.next.expected_date} /> : 'Nothing more'],
    ['First time', <DateText value={i.start_date} />],
    ...(i.end_date ? ([['Last time', <DateText value={i.end_date} />]] as [string, ReactNode][]) : []),
    ['Starts a stretch', i.starts_stretch ? 'Yes' : 'No'],
  ]
  return (
    <Section title="What you entered">
      <dl className="divide-y divide-border text-small">
        {rows.map(([k, v]) => (
          <div key={k} className="flex flex-wrap justify-between gap-x-3 gap-y-0.5 py-2 first:pt-0 last:pb-0">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="font-medium [overflow-wrap:anywhere]">{v}</dd>
          </div>
        ))}
      </dl>
      {i.notes && <p className="mt-3 border-t border-border pt-3 text-small whitespace-pre-line [overflow-wrap:anywhere]">{i.notes}</p>}
    </Section>
  )
}

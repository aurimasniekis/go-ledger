import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Ban, Check, Equal, History, Scale, Search } from 'lucide-react'
import { StatusPill } from '@/components/chips'
import { ChoiceList } from '@/components/choice-list'
import { FormError } from '@/components/form-error'
import { Amount, DateText } from '@/components/formatted'
import { Money } from '@/components/money'
import { SheetContent } from '@/components/sheet'
import { GuardedSheet } from '@/components/sheet-guard'
import { Skeleton } from '@/components/skeleton'
import { FailedState } from '@/components/state-panels'
import { useToast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { WaitingNote } from '@/components/waiting-note'
import { amountBetween, compareAmounts } from '@/lib/amounts'
import { apiFetch, ApiError } from '@/lib/api'
import { holds, useMe, useSession } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { useGhost } from '@/lib/ghost'
import { DESKTOP, useMediaQuery } from '@/lib/media'
import { usePagedList } from '@/lib/paged'
import { useReportingZone } from '@/lib/reporting-zone'
import { NotSent, lostAnswer, mayBeSaved, notConfirmedText, useSave } from '@/lib/saves'
import type { Page } from '@/lib/types'
import { cn } from '@/lib/utils'
import { bankDataKey } from '@/features/bank-data/api'
import { TxMark } from '@/features/bank-data/tx-mark'
import type { BankTransaction } from '@/features/bank-data/types'
import type { ListedCommitment } from '@/features/commitments/types'
import { monthLabel } from '@/features/month/month'
import { useLoadAll } from '@/features/organisation/api'
import { createMatch, readMatches, refreshMatches, useCommitmentLite, useMatchesOf, useOccurrence } from './api'
import { canTakePayment, daysApart, decidedBefore, nearest, paymentOf, shiftDay, stillDue, whyNot, type Payment } from './choose'
import { amountText, useAccountNames } from './review-queue'
import type { OccurrenceLite, PaymentMatch } from './types'

/** What is known when it opens: the occurrence, the payment, or both (a pair that was turned down before). */
export interface ChooseStart {
  occurrenceId?: string
  payment?: Payment
}

interface Press {
  occurrence: OccurrenceLite
  payment: Payment
  name: string
  over: boolean
}
type Pair = { occurrenceId: string; payment: Payment; name: string }

const KEPT = ' Nothing was saved; what you chose is still here.'

/** The server's refusals in the words of this dialog. */
function refusalText(e: unknown): string {
  if (lostAnswer(e)) return notConfirmedText(e, 'It may be saved. Press the button again: Ledger first looks whether it was, so it is never matched twice.')
  if (!(e instanceof ApiError)) return e instanceof Error ? e.message : 'The request failed.'
  const said: Partial<Record<string, string>> = {
    transaction_over_allocated: 'this payment was assigned to something else meanwhile. Choose another one.',
    transaction_not_countable: 'the bank has not booked this payment, or no longer reports it.',
    transaction_not_debit: 'this is money that came in, so it cannot pay anything.',
    occurrence_overpaid: 'this pays more than is still due. If that is right, say so below and save again.',
    duplicate_match: 'Ledger has an open match or suggestion for this pair already. See it in Review.',
    occurrence_cancelled: 'this due date was cancelled, so nothing can pay it.',
    forbidden: 'your account may not change payment matches.',
  }
  const why =
    said[e.code] ??
    (e.field === 'amount.currency' ? 'the payment is in another currency, and amounts are never converted.' : e.field === 'occurrence_id' ? 'this due date no longer exists.' : e.field === 'transaction_id' ? 'this payment is no longer in Ledger.' : e.message)
  return 'Not saved: ' + why.replace(/([^.!?])$/, '$1.') + KEPT
}

/**
 * Choosing the payment by hand (C-HAND-1, C-HAND-2), also one that was rejected or unmatched before: which payment, or
 * which commitment and due date, then what it means, then the save. It makes a new confirmed match; the earlier decision
 * stays in the history. Nothing chosen is lost by a refusal, and a try whose answer was lost is looked up before another
 * one is sent.
 */
export function ChooseSheet({ start, trigger, onClose }: { start: ChooseStart; trigger?: HTMLElement | null; onClose: () => void }) {
  useGhost() // titles made from the bank's text hide their amounts
  const qc = useQueryClient()
  const toast = useToast()
  const online = useOnline()
  const zone = useReportingZone()
  const me = useSession().data?.user_id
  const [payment, setPayment] = useState(start.payment)
  const [occurrenceId, setOccurrenceId] = useState(start.occurrenceId)
  const [commitment, setCommitment] = useState<{ id: string; name: string }>()
  const [find, setFind] = useState('')
  /** The row chosen last, which has the focus again after Back. */
  const [last, setLast] = useState<string>()
  const occ = useOccurrence(occurrenceId ?? '', !!occurrenceId)
  const of = useCommitmentLite(occ.data?.commitment_id)
  const name = of.data?.name ?? commitment?.name ?? 'This commitment'
  const o = occ.data
  const step = !start.occurrenceId && !commitment ? 'commitment' : !occurrenceId ? 'date' : !payment ? 'payment' : 'check'

  const pair = useMatchesOf({ transaction_id: payment?.id ?? '' }, step === 'check')
  const mine = pair.data?.filter((m) => m.occurrence_id === occurrenceId) ?? []
  const other = pair.data?.find((m) => m.state === 'confirmed' && m.occurrence_id !== occurrenceId)
  const otherOcc = useOccurrence(other?.occurrence_id ?? '', !!other)
  const otherName = useCommitmentLite(otherOcc.data?.commitment_id)
  const standing = (pair.data ?? []).map((m) => (m === other ? { ...m, commitment_name: otherName.data?.name, due_date: otherOcc.data?.due_date } : m))

  /** A try that got no answer: what became of it is read before anything else is sent. */
  const lost = useRef<Pair | null>(null)
  const [unanswered, setUnanswered] = useState<Pair | null>(null)
  const remember = (p: Pair | null) => {
    lost.current = p
    setUnanswered(p)
  }
  const refresh = () => Promise.all([refreshMatches(qc), qc.invalidateQueries({ queryKey: bankDataKey })])
  const standsFor = async (p: Pair) => (await readMatches({ transaction_id: p.payment.id, occurrence_id: p.occurrenceId })).find((m) => m.state === 'confirmed')
  const save = useSave<PaymentMatch, Press>({
    what: 'The match',
    late: 'itself',
    mutationFn: async ({ occurrence, payment, name, over }) => {
      const now: Pair = { occurrenceId: occurrence.id, payment, name }
      const before = lost.current
      if (before) {
        let stored: PaymentMatch | undefined
        try {
          stored = await standsFor(before)
        } catch {
          throw new NotSent('Not sent: Ledger could not look whether your earlier try was saved. What you chose is still here; try again.')
        }
        if (stored) {
          remember(null)
          if (before.payment.id === payment.id && before.occurrenceId === occurrence.id) return stored
          throw new NotSent('Not sent: your earlier try was saved after all, so ' + before.payment.title + ' of ' + before.payment.date + ' pays ' + before.name + ' now.')
        }
      }
      try {
        return await createMatch({ transactionId: payment.id, occurrenceId: occurrence.id, amount: payment.amount, allowOverpayment: over })
      } catch (e) {
        const unknown = mayBeSaved(e)
        if (unknown) remember(now)
        // Looked up at once: it may be stored, and only its answer was lost. Or the earlier try arrived after it was looked for.
        if (unknown || (before && e instanceof ApiError && e.code === 'duplicate_match')) {
          const stored = await standsFor(now).catch(() => undefined)
          if (stored) return stored
        }
        throw e
      }
    },
    onSuccess: async (saved, { occurrence, payment, name }) => {
      remember(null)
      await refresh()
      toast({
        title: 'Payment matched',
        description:
          payment.title + ', ' + amountText(payment.amount) + (saved.counts_as_evidence ? ', counts as payment for ' : ', is matched to ') + name + ', ' + monthLabel(occurrence.month) + '. To take it back, use Unmatch in the Confirmed list.',
      })
      if (here.current) onClose()
    },
    // What was refused may have changed elsewhere: the dialog shows what stands now.
    onError: () => void refresh(),
  })
  // A save can be answered after the dialog was closed: it then leaves the one that is open now alone.
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => void (here.current = false)
  }, [])
  const pending = save.isPending
  const error = save.error

  // ---------- what it means ----------
  const due = o && stillDue(o)
  const side = payment && due ? compareAmounts(payment.amount, due) : undefined
  const over = side === 1 || (error instanceof ApiError && error.code === 'occurrence_overpaid')
  // The yes is to these two amounts: with others it is asked again.
  const asked = payment && due ? payment.id + ' ' + payment.amount.amount + ' ' + due.amount : ''
  const [yes, setYes] = useState('')
  const [missed, setMissed] = useState(false)
  const box = useRef<HTMLInputElement>(null)
  const blocked =
    step !== 'check' || !payment || !o || !pair.data
      ? undefined
      : o.cancelled_at
        ? 'This due date was cancelled, so nothing can pay it.'
        : o.amount.currency !== payment.amount.currency
          ? 'The payment is in ' + payment.amount.currency + ' and this is due in ' + o.amount.currency + '. Amounts are never converted.'
          : whyNot(payment, standing, o.id)
  // A lost try that turned out to be stored: nothing is left to save.
  const landed = step === 'check' && !!unanswered && unanswered.payment.id === payment?.id && unanswered.occurrenceId === o?.id && mine.some((m) => m.state === 'confirmed')
  const ready = !!payment && !!o && !!pair.data && !blocked

  const submit = () => {
    if (pending || !online || !ready) return
    if (over && yes !== asked) {
      setMissed(true)
      box.current?.focus()
      return
    }
    save.mutate({ occurrence: o, payment, name, over })
  }

  // ---------- moving between the steps ----------
  const body = useRef<HTMLDivElement>(null)
  const shown = useRef(step)
  const go = (change: () => void) => {
    save.reset()
    setMissed(false)
    setYes('')
    change()
  }
  const canGoBack = step === 'check' ? !(start.payment && start.occurrenceId) : step === 'date'
  const back = () =>
    go(() => {
      if (step === 'date') {
        setLast(commitment?.id)
        setCommitment(undefined)
      } else if (start.occurrenceId) {
        setLast(payment?.id)
        setPayment(undefined)
      } else {
        setLast(occurrenceId)
        setOccurrenceId(undefined)
      }
    })
  useEffect(() => {
    if (shown.current === step) return
    shown.current = step
    const el = body.current
    ;(el?.querySelector<HTMLElement>('[data-last]') ?? el?.querySelector<HTMLElement>('input') ?? el)?.focus()
  }, [step])

  const title = step === 'payment' ? 'Choose the payment' : step === 'commitment' ? 'Which commitment did it pay?' : step === 'date' ? 'Which due date did it pay?' : start.payment && start.occurrenceId ? 'Match it after all' : 'Check the match'
  return (
    <GuardedSheet onClose={onClose} save={save.tracked}>
      <SheetContent
        title={title}
        description={
          step === 'payment' ? (
            o && (
              <>
                {name}, due <DateText value={o.due_date} />. Still due: <Amount amount={due!.amount} currency={due!.currency} />
              </>
            )
          ) : step === 'check' ? (
            'Nothing is saved until you press the button.'
          ) : (
            payment && (
              <>
                {step === 'date' && name + '. '}
                {payment.title}, <DateText value={payment.date} />, <Amount amount={payment.amount.amount} currency={payment.amount.currency} />
              </>
            )
          )
        }
        focusInstead={() => {
          const to = trigger?.isConnected && !(trigger as HTMLButtonElement).disabled ? trigger : document.getElementById('main')
          to?.focus({ preventScroll: true })
          return !!to
        }}
        form={step === 'check' ? { 'aria-label': title, onSubmit: (e) => { e.preventDefault(); submit() } } : undefined}
        footer={
          step === 'check' ? (
            <>
              {canGoBack && !landed && (
                <Button type="button" variant="outline" disabled={pending} onClick={back}>
                  Back
                </Button>
              )}
              {landed ? (
                <Button type="button" onClick={onClose}>
                  Done
                </Button>
              ) : (
                <Button type="submit" aria-disabled={pending || undefined} disabled={!online || !ready}>
                  {pending ? 'Saving…' : 'Match this payment'}
                </Button>
              )}
            </>
          ) : step === 'date' ? (
            <Button type="button" variant="outline" onClick={back}>
              Back
            </Button>
          ) : undefined
        }
      >
        <div ref={body} tabIndex={-1} className="space-y-4 focus:outline-none" data-testid="choose" data-step={step}>
          {step === 'payment' && (o ? <Payments o={o} find={find} onFind={setFind} last={last} onChoose={(p) => go(() => setPayment(p))} /> : occ.isError ? <FailedState bare title="Due date not loaded" error={occ.error} onRetry={() => void occ.refetch()} /> : <Rows />)}
          {step === 'commitment' && payment && <Commitments currency={payment.amount.currency} onChoose={(c) => go(() => setCommitment(c))} />}
          {step === 'date' && commitment && payment && <Dates commitmentId={commitment.id} payment={payment} last={last} onChoose={(id) => go(() => setOccurrenceId(id))} />}
          {step === 'check' &&
            payment &&
            (occ.isError && !o ? (
              <FailedState bare title="Due date not loaded" error={occ.error} onRetry={() => void occ.refetch()} />
            ) : pair.isError && !pair.data ? (
              <FailedState bare title="Earlier matches not loaded" error={pair.error} onRetry={() => void pair.refetch()} />
            ) : !o || !pair.data ? (
              <Rows />
            ) : (
              <>
                <FormError message={error && !landed ? refusalText(error) : undefined} />
                <Facts o={o} name={name} payment={payment} />
                {landed ? (
                  <Note icon={Check} tone="good" testid="landed" status>
                    Your try was saved after all: this payment pays it now.
                  </Note>
                ) : blocked ? (
                  <Note icon={Ban} tone="error" testid="blocked">
                    {blocked}{' '}
                    {(mine.some((m) => m.state === 'suggested') || !!other) && (
                      <Link to="/matches" search={other ? { occurrence: other.occurrence_id, view: 'confirmed' } : { occurrence: o.id }} className="font-medium text-link underline underline-offset-4">
                        See it in Review
                      </Link>
                    )}
                  </Note>
                ) : (
                  <Meaning o={o} payment={payment} side={side} />
                )}
                {!blocked && !landed && over && (
                  <div className="space-y-1">
                    <label className="flex min-h-11 items-start gap-2.5 rounded-xl border border-border-control p-3 text-sm font-medium has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring">
                      <input
                        ref={box}
                        type="checkbox"
                        className="mt-0.5 size-4 shrink-0 accent-primary"
                        checked={yes === asked}
                        disabled={pending}
                        aria-invalid={missed || undefined}
                        aria-describedby={missed ? 'choose-over-missed' : undefined}
                        onChange={(e) => {
                          setYes(e.target.checked ? asked : '')
                          setMissed(false)
                        }}
                      />
                      Yes, this payment really is more than what is due.
                    </label>
                    {missed && (
                      <p id="choose-over-missed" role="alert" className="text-small font-medium text-status-error">
                        Tick this first, or go back and choose another payment.
                      </p>
                    )}
                  </div>
                )}
                {!landed && decidedBefore(mine, me, zone) && (
                  <Note icon={History} testid="before">
                    {decidedBefore(mine, me, zone)} That stays in the history, beside this new match.
                  </Note>
                )}
                {!online && <p className="text-small text-muted-foreground">You are offline. What you chose stays here: save it once the connection is back.</p>}
                <WaitingNote show={save.isPaused} />
              </>
            ))}
        </div>
      </SheetContent>
    </GuardedSheet>
  )
}

function Note({ icon: Icon, tone, testid, status, children }: { icon: typeof Ban; tone?: 'error' | 'good' | 'warn'; testid?: string; status?: boolean; children: ReactNode }) {
  return (
    <div data-testid={testid} role={status ? 'status' : undefined} className={cn('flex items-start gap-2.5 rounded-xl p-3 text-small', tone === 'error' ? 'bg-status-error-bg' : tone === 'good' ? 'bg-status-paid-bg' : tone === 'warn' ? 'bg-status-stale-bg' : 'bg-muted')}>
      <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', tone === 'error' ? 'text-status-error' : tone === 'good' ? 'text-status-paid' : tone === 'warn' ? 'text-status-stale' : 'text-muted-foreground')} />
      <p className="min-w-0 flex-1 break-words">{children}</p>
    </div>
  )
}

/** The two sides of the match, one above the other: what is due, and what the bank reports. */
function Facts({ o, name, payment }: { o: OccurrenceLite; name: string; payment: Payment }) {
  const account = useAccountNames().get(payment.accountId)
  const paid = o.payment?.paid_amount
  const due = stillDue(o)
  const line = (term: string, title: string, under: ReactNode, amount: { amount: string; currency: string }) => (
    <div className="@container p-3 sm:px-4">
      <dt className="text-label font-semibold tracking-wider text-muted-foreground uppercase">{term}</dt>
      <dd className="mt-1 flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <span className="min-w-[min(8rem,100%)] flex-1">
          <span className="block font-semibold break-words">{title}</span>
          <span className="block text-small break-words text-muted-foreground">{under}</span>
        </span>
        <Money amount={amount.amount} currency={amount.currency} wrapCode fit className="ml-auto max-w-full shrink-0 font-semibold" />
      </dd>
    </div>
  )
  return (
    <dl className="divide-y divide-border rounded-card border border-border bg-surface">
      {line(
        'Still due',
        name,
        <>
          Due <DateText value={o.due_date} />
          {paid && compareAmounts(paid, { ...paid, amount: '0' }) === 1 && (
            <>
              {' · '}
              <Amount amount={paid.amount} currency={paid.currency} /> of <Amount amount={o.amount.amount} currency={o.amount.currency} /> is paid
            </>
          )}
        </>,
        due,
      )}
      {line(
        'The bank payment',
        payment.title,
        <>
          <DateText value={payment.date} />
          {account && ' · ' + account}
          {payment.text && <span className="block">{payment.text}</span>}
        </>,
        payment.amount,
      )}
    </dl>
  )
}

/** What saving does, in words: equal, or how far apart and what follows from it. */
function Meaning({ o, payment, side }: { o: OccurrenceLite; payment: Payment; side: -1 | 0 | 1 | undefined }) {
  const due = stillDue(o)
  const between = amountBetween(payment.amount, due)
  if (side === 0 || !between) return <Note icon={Equal} tone="good" testid="meaning">The amounts are equal. It then reads as paid.</Note>
  const far = <Amount amount={between.amount} currency={between.currency} className="font-semibold" />
  return (
    <Note icon={Scale} tone="warn" testid="meaning">
      {side === -1 ? (
        <>The payment is {far} less than what is due. It then reads as partly paid, unless the commitment’s tolerance covers the difference.</>
      ) : (
        <>
          The payment is {far} more than what is still due. It then reads as paid.
          {!!o.payment?.manual_evidence_count && ' If it is a payment you recorded by hand, take that record back first, or it counts twice.'}
        </>
      )}
    </Note>
  )
}

const Rows = () => (
  <div role="status" className="space-y-2">
    <span className="sr-only">Loading…</span>
    {[0, 1, 2, 3].map((i) => (
      <Skeleton key={i} className="h-14 w-full" />
    ))}
  </div>
)

/** ↑ and ↓ move between the rows that can be chosen, and up into the search field. */
function onArrows(e: KeyboardEvent<HTMLElement>) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  const stops = [...e.currentTarget.querySelectorAll<HTMLElement>('input[type="search"], button[data-row]')]
  const to = stops[stops.indexOf(document.activeElement as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1)]
  if (!to) return
  e.preventDefault()
  to.focus()
  to.scrollIntoView({ block: 'nearest' })
}

/** One thing to choose. What cannot be chosen is no button, and says why. */
function Row({ id, last, mark, title, under, note, why, amount, aside, onChoose }: { id: string; last?: boolean; mark?: ReactNode; title: ReactNode; under: ReactNode; note?: ReactNode; why?: string; amount: { amount: string; currency: string }; aside?: ReactNode; onChoose: () => void }) {
  const inner = (
    <>
      {mark}
      <span className="min-w-0 flex-1 basis-24">
        <span className="block font-semibold break-words">{title}</span>
        <span className="block text-small break-words text-muted-foreground">{under}</span>
        {note && (
          <span className="mt-0.5 flex items-start gap-1 text-small">
            <History aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 break-words">{note}</span>
          </span>
        )}
        {why && (
          <span className="mt-0.5 flex items-start gap-1 text-small">
            <Ban aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 break-words">{why}</span>
          </span>
        )}
      </span>
      <span className="ml-auto flex max-w-full shrink-0 flex-col items-end gap-0.5">
        <Money amount={amount.amount} currency={amount.currency} wrapCode fit className={cn('max-w-full', !why && 'font-semibold')} />
        {aside}
      </span>
    </>
  )
  const shape = '@container flex w-full flex-wrap items-start gap-x-3 gap-y-1 px-3 py-2.5 text-left text-sm'
  return (
    <li data-choice={id} data-unavailable={why ? '' : undefined}>
      {why ? (
        <div className={cn(shape, 'text-muted-foreground')}>{inner}</div>
      ) : (
        <button type="button" data-row="" data-last={last ? '' : undefined} onClick={onChoose} className={cn(shape, 'hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring')}>
          {inner}
        </button>
      )}
    </li>
  )
}
const LIST = 'divide-y divide-border overflow-hidden rounded-card border border-border bg-surface'

/** How many of each side of the due date are read and put in order at a time: many, so that the same amount leads although small purchases are nearer. */
const BATCH = 100
/** How many of them are shown at first, and added by each "Load more". */
const SHOWN = 40

/** The bank's outgoing transactions in the occurrence's currency, nearest first, with what was decided about each before. */
function Payments({ o, find, onFind, last, onChoose }: { o: OccurrenceLite; find: string; onFind: (s: string) => void; last?: string; onChoose: (p: Payment) => void }) {
  const grants = useMe().data?.grants
  const canSearch = holds(grants, 'banking:read')
  const desktop = useMediaQuery(DESKTOP)
  const me = useSession().data?.user_id
  const zone = useReportingZone()
  const accounts = useAccountNames()
  const before = useMatchesOf({ occurrence_id: o.id })
  const q = useSettled(find.trim())
  const due = stillDue(o)
  const common = { direction: 'out', currency: o.amount.currency, q: q || undefined, limit: String(BATCH) }
  const key = [...bankDataKey, 'transactions', 'choose']
  // The API lists by date from one end, so the nearest come from both sides of the due date.
  const until = usePagedList<BankTransaction>(key, '/api/v1/transactions', { ...common, 'date[lte]': o.due_date })
  const after = usePagedList<BankTransaction>(key, '/api/v1/transactions', { ...common, 'date[gte]': shiftDay(o.due_date, 1), order: 'oldest' })
  const sides = [until, after]
  const failed = sides.find((s) => s.isError && !s.data)
  const loading = sides.some((s) => !s.data)
  const more = sides.filter((s) => s.hasNextPage)
  const fetching = sides.some((s) => s.isFetchingNextPage)
  // Each batch is put in order by itself, so that what is loaded later never moves what is there.
  const batches = Math.ceil(Math.max(...sides.map((s) => s.data?.length ?? 0)) / BATCH)
  const of = new Map<string, BankTransaction>(sides.flatMap((s) => s.data ?? []).map((t) => [t.id, t]))
  const list = Array.from({ length: batches }, (_, i) => nearest(sides.flatMap((s) => (s.data ?? []).slice(i * BATCH, (i + 1) * BATCH)).map(paymentOf), due, o.due_date)).flat()
  // After Back the chosen row is there again, however far down it was.
  const [asked, setAsked] = useState({ q, rows: SHOWN })
  const rows = Math.max(asked.q === q ? asked.rows : SHOWN, list.findIndex((p) => p.id === last) + 1)
  const shown = list.slice(0, rows)
  const rest = list.length > rows || more.length > 0
  const loadMore = () => {
    setAsked({ q, rows: rows + SHOWN })
    if (rows + SHOWN > list.length) more.forEach((s) => void s.fetchNextPage())
  }
  const waiting = before.data?.some((m) => m.state === 'suggested')
  return (
    <div onKeyDown={onArrows} className="space-y-3">
      {canSearch ? (
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" data-autofocus={desktop ? '' : undefined} aria-label="Find a payment" placeholder="Find by shop or bank text" className="pl-9" maxLength={60} autoComplete="off" value={find} onChange={(e) => onFind(e.target.value)} />
        </div>
      ) : (
        <p className="text-small text-muted-foreground">Bank text is hidden for your role (banking:read), so there is no search.</p>
      )}
      {waiting && (
        <p className="text-small">
          Ledger suggests a payment for this.{' '}
          <Link to="/matches" search={{ occurrence: o.id }} className="font-medium text-link underline underline-offset-4">
            Review the suggestion
          </Link>
        </p>
      )}
      {failed ? (
        <FailedState bare title="Payments not loaded" error={failed.error} onRetry={() => sides.forEach((s) => void s.refetch())} />
      ) : loading ? (
        <Rows />
      ) : list.length === 0 ? (
        <p role="status" className="py-4 text-center text-small text-muted-foreground">
          {q ? 'No payment in ' + o.amount.currency + ' has this text.' : 'The bank reports no outgoing payment in ' + o.amount.currency + '.'}
        </p>
      ) : (
        <>
          <p role="status" className="text-small text-muted-foreground">
            {rest ? 'The ' + shown.length + ' nearest payments in ' + o.amount.currency + '.' : (shown.length === 1 ? '1 payment' : shown.length + ' payments') + ' in ' + o.amount.currency + ', nearest first.'}
          </p>
          <ul aria-label="Bank payments" className={LIST}>
            {shown.map((p) => {
              const t = of.get(p.id)!
              const elsewhere = t.matches?.find((m) => m.state === 'suggested' && m.occurrence_id !== o.id)
              return (
                <Row
                  key={p.id}
                  id={p.id}
                  last={p.id === last}
                  mark={<TxMark t={t} />}
                  title={p.title}
                  under={
                    <>
                      <DateText value={p.date} />
                      {accounts.get(p.accountId) && ' · ' + accounts.get(p.accountId)}
                      {p.text && <span className="line-clamp-1">{p.text}</span>}
                    </>
                  }
                  note={decidedBefore((before.data ?? []).filter((m) => m.transaction_id === p.id), me, zone) ?? (elsewhere?.commitment_name && 'Suggested for ' + elsewhere.commitment_name + '.')}
                  why={whyNot(p, t.matches ?? [], o.id)}
                  amount={p.amount}
                  aside={compareAmounts(p.amount, due) === 0 && <span className="inline-flex items-center gap-1 text-label font-medium text-status-paid"><Check aria-hidden className="size-3.5" />Same amount</span>}
                  onChoose={() => onChoose(p)}
                />
              )
            })}
          </ul>
          {rest && (
            <Button type="button" variant="outline" disabled={fetching} onClick={loadMore}>
              {fetching ? 'Loading…' : 'Load more'}
            </Button>
          )}
          {sides.some((s) => s.isFetchNextPageError) && <p role="alert" className="text-small text-status-error">More payments could not be loaded. Try again.</p>}
        </>
      )}
    </div>
  )
}

/** The text once typing has stopped for a moment. */
function useSettled(text: string): string {
  const [settled, setSettled] = useState(text)
  useEffect(() => {
    const t = setTimeout(() => setSettled(text), 300)
    return () => clearTimeout(t)
  }, [text])
  return settled
}

const said = (text: string, alert?: boolean) => (
  <p role={alert ? 'alert' : 'status'} className="px-2 py-4 text-center text-small text-muted-foreground">
    {text}
  </p>
)

function Commitments({ currency, onChoose }: { currency: string; onChoose: (c: { id: string; name: string }) => void }) {
  const list = usePagedList<ListedCommitment>(['commitments', 'choose'], '/api/v1/commitments', { currency, limit: '100' })
  useLoadAll(list)
  const all = [...(list.data ?? [])].sort((a, b) => a.name.localeCompare(b.name))
  return (
    <>
      <ChoiceList
        label="Find a commitment"
        placeholder="Find a commitment"
        groups={[{ choices: all.map((c) => ({ id: c.id, name: c.name, note: <Money amount={c.amount.amount} currency={c.amount.currency} /> })) }]}
        chosen={[]}
        onChoose={(c) => onChoose({ id: c.id, name: c.name })}
        state={list.isError && !list.data ? said('Commitments not loaded. Close and try again.', true) : list.isPending ? said('Loading…') : all.length === 0 ? said('You have no commitment in ' + currency + '.') : undefined}
      />
      <p className="text-small text-muted-foreground">Only commitments in {currency}: amounts are never converted.</p>
    </>
  )
}

/** Half a year each way: the API reads at most 366 days at once. */
const AROUND = 180
const FIRST = 6

/** The due dates of one commitment, the nearest to the payment first. */
function Dates({ commitmentId, payment, last, onChoose }: { commitmentId: string; payment: Payment; last?: string; onChoose: (id: string) => void }) {
  const [all, setAll] = useState(false)
  const range = { commitment_id: commitmentId, 'due_date[gte]': shiftDay(payment.date, -AROUND), 'due_date[lte]': shiftDay(payment.date, AROUND), limit: '100' }
  const q = useQuery({
    queryKey: ['occurrences', 'choose', range],
    queryFn: async ({ signal }) => {
      const out: OccurrenceLite[] = []
      let cursor: string | null = null
      do {
        const page: Page<OccurrenceLite> = await apiFetch<Page<OccurrenceLite>>('/api/v1/occurrences?' + new URLSearchParams({ ...range, ...(cursor ? { cursor } : {}) }).toString(), { signal })
        out.push(...page.items)
        cursor = page.next_cursor
      } while (cursor)
      return out
    },
  })
  if (q.isError && !q.data) return <FailedState bare title="Due dates not loaded" error={q.error} onRetry={() => void q.refetch()} />
  if (!q.data) return <Rows />
  const sorted = [...q.data].sort((a, b) => daysApart(a.due_date, payment.date) - daysApart(b.due_date, payment.date))
  if (sorted.length === 0) return said('It has no due date within half a year of this payment.')
  const shown = all || sorted.slice(0, FIRST).every((x) => x.id !== last) && !!last ? sorted : sorted.slice(0, FIRST)
  return (
    <div onKeyDown={onArrows} className="space-y-3">
      <p className="text-small text-muted-foreground">Nearest to the payment first.</p>
      <ul aria-label="Due dates" className={LIST}>
        {shown.map((o) => (
          <Row
            key={o.id}
            id={o.id}
            last={o.id === last}
            title={<DateText value={o.due_date} />}
            under={<StatusPill status={(o.payment?.status ?? 'upcoming') as never} timing={(o.payment?.timing ?? null) as never} size="xs" />}
            why={canTakePayment(o) ? undefined : o.cancelled_at ? 'This due date was cancelled.' : 'It is paid already.'}
            amount={stillDue(o).amount.match(/^0+(\.0*)?$/) ? o.amount : stillDue(o)}
            aside={canTakePayment(o) && compareAmounts(stillDue(o), payment.amount) === 0 && <span className="inline-flex items-center gap-1 text-label font-medium text-status-paid"><Check aria-hidden className="size-3.5" />Same amount</span>}
            onChoose={() => onChoose(o.id)}
          />
        ))}
      </ul>
      {shown.length < sorted.length && (
        <Button type="button" variant="outline" onClick={() => setAll(true)}>
          Show more dates
        </Button>
      )}
    </div>
  )
}

/**
 * The button that opens the dialog, with the dialog. `when` is for the button alone: a list read again behind the dialog
 * never takes away what was chosen in it. `link` is the quieter look beside other actions.
 */
export function ChooseButton({ when = true, start, children, link, offline, describedBy, className }: { when?: boolean; start: ChooseStart; children: ReactNode; link?: boolean; offline?: boolean; describedBy?: string; className?: string }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return (
    <>
      {when && (
        <Button ref={button} type="button" size="sm" variant={link ? 'ghost' : 'outline'} className={cn(link && 'text-link', className)} disabled={offline} aria-describedby={offline ? describedBy : undefined} aria-haspopup="dialog" onClick={() => setOpen(true)}>
          {children}
        </Button>
      )}
      {open && <Opened start={start} button={button} onClose={() => setOpen(false)} />}
    </>
  )
}
const Opened = ({ button, ...p }: { start: ChooseStart; button: { current: HTMLButtonElement | null }; onClose: () => void }) => {
  const [trigger] = useState(() => button.current)
  return <ChooseSheet {...p} trigger={trigger} />
}

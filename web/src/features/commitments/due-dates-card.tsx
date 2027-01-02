import { useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { CalendarX2, Landmark, PenLine, TriangleAlert } from 'lucide-react'
import { Section } from '@/components/card'
import { StatusPill } from '@/components/chips'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Amount, DateText } from '@/components/formatted'
import { Money } from '@/components/money'
import { PendingAtBank } from '@/components/pending-at-bank'
import { Skeleton } from '@/components/skeleton'
import { FailedState } from '@/components/state-panels'
import { StatusBadge } from '@/components/status-badge'
import { useToast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { ApiError } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import type { PaymentEvidence } from '@/features/month/types'
import { commitmentKey, getCommitment, patchCommitment } from './api'
import { dueDatesKey, useDueDates, usePaymentsToReview, type DueDateItem } from './due-dates'
import { offersPriceChange } from './price'
import { PriceDialog, type PriceTarget } from './price-dialog'
import type { Commitment } from './types'

/** How many due dates stand open at first. */
const FIRST = 6

const plural = (n: number, one: string) => n + ' ' + one + (n === 1 ? '' : 's')

/** What paid a due date, one line for each payment: when, by what, and the amount when there are several. */
function PaidBy({ e, several, link }: { e: PaymentEvidence; several: boolean; link: boolean }) {
  const bank = e.kind === 'bank_transaction'
  const text = e.bank?.purged_at ? 'bank data deleted' : e.bank?.bank_text_redacted ? 'bank payment' : e.bank?.description || 'bank payment'
  const Icon = bank ? Landmark : PenLine
  return (
    <span className="flex min-w-0 items-start gap-1.5">
      <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {bank ? 'Paid ' : 'Recorded by hand, paid '}
        <DateText value={e.date} />
        {several && (
          <>
            {', '}
            <Amount amount={e.amount.amount} currency={e.amount.currency} />
          </>
        )}
        {bank && ' · '}
        {!bank ? null : link && e.bank?.transaction_id ? (
          <Link to="/transactions/$id" params={{ id: e.bank.transaction_id }} className="rounded-sm text-link underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            {text}
          </Link>
        ) : (
          text
        )}
        {e.pending && (
          <>
            {' · '}
            <PendingAtBank />
          </>
        )}
        {!e.counted && ', not counted: another currency'}
      </span>
    </span>
  )
}

function DueDateRow({ i, review, link, children }: { i: DueDateItem; review: boolean; link: boolean; children?: ReactNode }) {
  const evidence = i.evidence ?? []
  const override = i.payment.override?.applied ? i.payment.override : undefined
  return (
    <li data-testid="due-date" data-due={i.due_date} className="flex items-start gap-3 py-3">
      <div className="@container flex min-w-0 flex-1 flex-wrap items-start gap-x-3 gap-y-1">
        <div className="min-w-[min(10rem,100%)] flex-1 space-y-0.5 text-small text-muted-foreground">
          <p className="text-sm font-semibold text-foreground">
            <Link to="/month" search={{ month: i.month }} aria-label={'Due ' + i.due_date + ', open in the monthly view'} className="rounded-sm hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              <DateText value={i.due_date} />
            </Link>
          </p>
          {evidence.map((e) => (
            <PaidBy key={e.kind + e.id} e={e} several={evidence.length > 1} link={link} />
          ))}
          {i.payment.status === 'partially_paid' && (
            <p>
              <Amount amount={i.payment.paid_amount.amount} currency={i.payment.paid_amount.currency} /> of <Amount amount={i.amount.amount} currency={i.amount.currency} /> paid
            </p>
          )}
          {i.commitment_amount && (
            <p data-testid="price-line">
              Now <Amount amount={i.commitment_amount.amount} currency={i.commitment_amount.currency} />; this date still expects <Amount amount={i.amount.amount} currency={i.amount.currency} />.
            </p>
          )}
          {override && <p className="[overflow-wrap:anywhere]">Marked {override.status} by you: {override.reason}</p>}
          {i.deferral && (
            <p>
              Planned for <DateText value={i.deferral.planned_date} />
            </p>
          )}
          {!evidence.length && !override && !i.deferral && i.payment.timing === 'not_recorded' && <p>Before this commitment was created</p>}
          {review && (
            <p>
              <Link to="/matches" search={{ occurrence: i.id }} className="inline-flex items-center gap-1 font-medium text-status-error underline-offset-4 hover:underline">
                <TriangleAlert aria-hidden className="size-3.5" />
                Its payment needs review
              </Link>
            </p>
          )}
          {children}
        </div>
        <div className="ml-auto flex max-w-full flex-col items-end gap-1 text-right">
          <Money amount={i.amount.amount} currency={i.amount.currency} size="row" fit alignEnd wrapCode className="text-small" />
          <StatusPill status={i.payment.status} timing={i.payment.timing} size="xs" className="h-auto min-h-5 whitespace-normal" />
        </div>
      </div>
    </li>
  )
}

/**
 * A commitment's due dates with what paid each (C-SCHED-2): the one paid last first, then all of them, newest first. What a
 * change of schedule left over is named above the list, with the way to remove it: only what the person names goes.
 */
export function DueDates({ commitment: c, canWrite, dirty }: { commitment: Commitment; canWrite: boolean; /** Something is typed in the form below: a removal would move the version on under it. */ dirty: boolean }) {
  const q = useDueDates(c.id)
  const grants = useMe().data?.grants
  const toReview = usePaymentsToReview((q.data?.pages[0]?.items.length ?? 0) > 0)
  const link = holds(grants, 'connections:read')
  const [all, setAll] = useState(false)
  const [asking, setAsking] = useState<DueDateItem[]>()
  const [pricing, setPricing] = useState<PriceTarget | null>(null)
  const online = useOnline()
  const items = q.data?.pages.flatMap((p) => p.items) ?? []
  const last = q.data?.pages[0]?.last_paid
  const left = items.filter((i) => i.left_over || i.left_over_from)
  const shown = all ? items : items.slice(0, FIRST)
  return (
    <Section title={<span id="due-dates" className="scroll-mt-4">Due dates</span>}>
      {!q.data ? (
        q.isError ? (
          <FailedState bare polite title="Due dates not loaded" error={q.error} onRetry={() => void q.refetch()} />
        ) : (
          <div role="status" className="space-y-3">
            <span className="sr-only">Loading the due dates…</span>
            {[0, 1, 2].map((n) => (
              <Skeleton key={n} className="h-12 w-full" />
            ))}
          </div>
        )
      ) : items.length === 0 ? (
        <p className="text-small text-muted-foreground" data-testid="no-due-dates">
          None yet. Ledger makes the due dates of a month when that month is first looked at.
        </p>
      ) : (
        <div className="space-y-4">
          {q.isError && <StatusBadge status="stale" label="Could not refresh; showing what was loaded last" />}
          <div className="rounded-xl bg-muted px-3" data-testid="last-paid">
            <h3 className="pt-3 text-label font-semibold tracking-wider text-muted-foreground uppercase">Paid last</h3>
            {last ? (
              <ul>
                <DueDateRow i={last} review={toReview.has(last.id)} link={link} />
              </ul>
            ) : (
              <p className="pt-1 pb-3 text-small text-muted-foreground">No payment is recorded for any of them.</p>
            )}
          </div>
          {left.length > 0 && <LeftOver items={left} canWrite={canWrite} dirty={dirty} onAsk={setAsking} />}
          <div>
            <h3 className="text-label font-semibold tracking-wider text-muted-foreground uppercase">All, newest first</h3>
            <ul aria-label="Due dates" className="divide-y divide-border">
              {shown.map((i) => (
                <DueDateRow key={i.id} i={i} review={toReview.has(i.id)} link={link}>
                  {(i.left_over || i.left_over_from) && <p className="font-medium text-status-overdue">{i.left_over ? 'No longer in the schedule' : 'Not in the new schedule'}</p>}
                  {canWrite && offersPriceChange(i) && (
                    <div className="pt-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="max-lg:h-11"
                        // Saving moves the commitment's version on under what is typed below.
                        disabled={dirty || !online}
                        aria-label={'The price changed, for the due date ' + i.due_date}
                        onClick={(e) => setPricing({ id: i.id, commitmentId: c.id, name: c.name, trigger: e.currentTarget })}
                      >
                        The price changed…
                      </Button>
                    </div>
                  )}
                </DueDateRow>
              ))}
            </ul>
            <div className="flex flex-wrap items-center gap-2 empty:hidden">
              {items.length > shown.length && (
                <Button type="button" variant="outline" size="sm" onClick={() => setAll(true)}>
                  Show {q.hasNextPage ? 'more' : 'all ' + items.length}
                </Button>
              )}
              {all && q.hasNextPage && (
                <Button type="button" variant="outline" size="sm" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
                  {q.isFetchingNextPage ? 'Loading…' : 'Show older ones'}
                </Button>
              )}
              {q.isFetchNextPageError && <p role="alert" className="text-small text-status-error">Older due dates could not be loaded. Try again.</p>}
            </div>
          </div>
        </div>
      )}
      <PriceDialog target={pricing} onClose={() => setPricing(null)} focusAfter={() => document.getElementById('due-dates')} />
      <RemoveLeftOver commitment={c} items={asking} onClose={() => setAsking(undefined)} />
    </Section>
  )
}

/** The due dates a change of schedule left behind: still owed until they are paid or removed, and since when they can be. */
function LeftOver({ items, canWrite, dirty, onAsk }: { items: DueDateItem[]; canWrite: boolean; dirty: boolean; onAsk: (items: DueDateItem[]) => void }) {
  const online = useOnline()
  const now = items.filter((i) => i.left_over)
  const later = items.filter((i) => !i.left_over)
  const from = later[0]?.left_over_from
  const date = (i: DueDateItem, n: number, of: DueDateItem[]) => (
    <span key={i.id}>
      {n > 0 && (n === of.length - 1 ? ' and ' : ', ')}
      <span className="font-semibold whitespace-nowrap">
        <DateText value={i.due_date} />
      </span>
    </span>
  )
  return (
    <div data-testid="left-over" className="flex items-start gap-3 rounded-xl bg-status-overdue-bg p-3 text-small">
      <CalendarX2 aria-hidden className="mt-0.5 size-4 shrink-0 text-status-overdue" />
      <div className="min-w-0 flex-1 space-y-2">
        {now.length > 0 && (
          <>
            <p>
              {now.map(date)} {now.length === 1 ? 'is' : 'are'} not paid and no longer in the schedule. Ledger keeps {now.length === 1 ? 'it' : 'them'} as owed until you pay or remove {now.length === 1 ? 'it' : 'them'}.
            </p>
            {canWrite && (
              <div className="flex flex-wrap gap-2">
                {now.length > 1 && (
                  <Button type="button" size="sm" variant="outline" className="bg-surface" disabled={dirty || !online} onClick={() => onAsk(now)}>
                    Remove all {now.length}…
                  </Button>
                )}
                {now.map((i) => (
                  <Button key={i.id} type="button" size="sm" variant="outline" className="bg-surface" disabled={dirty || !online} onClick={() => onAsk([i])}>
                    <span>
                      Remove <DateText value={i.due_date} />…
                    </span>
                  </Button>
                ))}
              </div>
            )}
            {canWrite && dirty && <p>Save or undo what you changed below first.</p>}
            {canWrite && !online && <p>Not available offline.</p>}
          </>
        )}
        {later.length > 0 && from && (
          <p data-testid="left-over-later">
            {later.map(date)} {later.length === 1 ? 'is' : 'are'} not in the new schedule, which applies from <span className="whitespace-nowrap"><DateText value={from} /></span>. Until then {later.length === 1 ? 'it is' : 'they are'} owed; from that day you can remove {later.length === 1 ? 'it' : 'them'} here.
          </p>
        )}
      </div>
    </div>
  )
}

/** Asks before the named due dates go: removing has no Undo. A change elsewhere is read first and asked about again. */
function RemoveLeftOver({ commitment: c, items, onClose }: { commitment: Commitment; items?: DueDateItem[]; onClose: () => void }) {
  const qc = useQueryClient()
  const toast = useToast()
  // What was asked about stays in the question while the dialog closes.
  const [held, setHeld] = useState<DueDateItem[]>([])
  if (items && items !== held) setHeld(items)
  const n = held.length
  const dates = held.map((i) => i.due_date).join(', ')
  const reread = () => Promise.all(['commitments', 'occurrences', 'outlook', 'estimate', 'left-overs'].map((k) => qc.invalidateQueries({ queryKey: [k] })))
  return (
    <ConfirmDialog
      open={!!items}
      onOpenChange={(o) => !o && onClose()}
      title={n === 1 ? 'Remove the due date ' + dates + '?' : 'Remove ' + plural(n, 'due date') + '?'}
      description={
        <>
          {n === 1 ? 'It is' : dates + ': they are'} not paid and no longer in the schedule of {c.name}. {n === 1 ? 'It leaves' : 'They leave'} the monthly view and the outlook, and {n === 1 ? 'is' : 'are'} no longer overdue. Paid due dates stay. There is no Undo.
        </>
      }
      confirmLabel={n === 1 ? 'Remove it' : 'Remove them'}
      check="It is not known whether this was removed: look at the due dates before you try again."
      reread={reread}
      version={c.version}
      standing={async () => {
        const now = await getCommitment(c.id)
        qc.setQueryData(commitmentKey(c.id), now)
        await qc.invalidateQueries({ queryKey: dueDatesKey(c.id) })
        void reread()
        const list = qc.getQueryData<{ pages: { items: DueDateItem[] }[] }>([...dueDatesKey(c.id), 'pages'])?.pages.flatMap((p) => p.items) ?? []
        const still = held.filter((h) => list.some((i) => i.id === h.id))
        if (still.length === 0) return { done: n === 1 ? 'This due date is already removed.' : 'These due dates are already removed.' }
        const open = held.filter((h) => list.some((i) => i.id === h.id && i.left_over))
        if (open.length < n) return { version: now.version, changed: 'Not removed: ' + (n === 1 ? 'this due date is' : 'one of these due dates is') + ' not left over any more. It was paid, removed, or is in the schedule again. Cancel and look at the list.' }
        return { version: now.version, changed: 'Not removed: this commitment changed meanwhile. The ' + (n === 1 ? 'due date is' : 'due dates are') + ' still left over; press again to remove ' + (n === 1 ? 'it' : 'them') + '.' }
      }}
      destructive
      onConfirm={async () => {
        try {
          qc.setQueryData(commitmentKey(c.id), await patchCommitment(c.id, c.version, { remove_occurrences: held.map((i) => i.id) }))
        } catch (e) {
          if (e instanceof ApiError && e.code === 'occurrence_not_left_over') {
            void reread()
            throw new Error('Not removed: ' + (n === 1 ? 'this due date is' : 'one of these due dates is') + ' not left over any more. Cancel and look at the list.', { cause: e })
          }
          throw e
        }
        toast({ title: n === 1 ? 'Removed: due ' + dates : 'Removed ' + plural(n, 'due date'), description: n === 1 ? undefined : dates })
        await reread()
      }}
    />
  )
}

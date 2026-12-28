import { useId, useRef, useState, useEffect } from 'react'
import { Money } from '@/components/money'
import { AmountInput } from '@/components/amount-input'
import type { QueryKey } from '@tanstack/react-query'
import { SheetCancel, useSheetUnsaved } from '@/components/sheet-guard'
import { useOptimisticSave } from '@/lib/optimistic-save'
import { mayBeSaved, NotSent } from '@/lib/saves'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/status-badge'
import { ApiError } from '@/lib/api'
import { Amount, DateText } from '@/components/formatted'
import { isIsoDate, namedAmount } from '@/lib/format'
import { ghostOn, useGhost } from '@/lib/ghost'
import { ReplacedRecords } from './replaced-records'
import { isZeroAmount } from './month'
import { monthKey, recordPayment } from './api'
import type { ManualPayment, MonthItem } from './types'


export interface PaymentPanelProps {
  month: string
  asOf: string
  /** Occurrences that can take a payment (not paid). */
  items: MonthItem[]
  initialId: string
  /** The occurrence as it was when the form opened, for when a refetch drops it from items. */
  initialItem: MonthItem
  /** Show the occurrence select (the header entry point); a form opened from a row stays on that row. */
  chooser: boolean
  onClose: () => void
  onSaved: (p: ManualPayment, item: MonthItem) => void
  /**
   * 'inline' (the Monthly view) has its own heading and frame; 'sheet' sits in a Sheet, whose title names it, so it has
   * neither and puts focus on the amount.
   */
  variant?: 'inline' | 'sheet'
  /** Other screens' queries the payment changes (Home: the outlook and the attention counts); refetched before it counts as saved. */
  invalidate?: QueryKey[]
}

/**
 * The form of the screen's primary action: record a manual payment (C3). The
 * payment counts only once the server has answered: while the request is out
 * the panel says "Not confirmed yet", and a failure says it was not saved and
 * keeps what was typed. Nothing is changed optimistically.
 */
export function PaymentPanel(p: PaymentPanelProps) {
  const [id, setId] = useState(p.initialId)
  const current = p.items.find((i) => i.id === id)
  // Remember the occurrence the form started on: if a refetch drops it (it was
  // paid elsewhere) the form says so and refuses to save, instead of silently
  // switching to another commitment.
  const [known, setKnown] = useState(current ?? p.items.find((i) => i.id === p.initialId) ?? p.initialItem)
  if (current && current !== known) setKnown(current)
  const item = (current ?? known)!
  const gone = !current
  // The suggested amount is the outstanding amount as the server computed it.
  const [amount, setAmount] = useState(item.payment.outstanding_amount.amount)
  const [suggested, setSuggested] = useState(amount)
  // The day the form opened with: a later reload of the page does not count as something the person entered.
  const [openedOn] = useState(p.asOf)
  const [paidOn, setPaidOn] = useState(openedOn)
  const heading = useRef<HTMLHeadingElement>(null)
  const amountInput = useRef<HTMLInputElement>(null)
  const sheet = p.variant === 'sheet'
  const uid = useId()
  // Under the page title when opened from the header (h2); inside the occurrences section when opened from a row (h3).
  const Heading = p.chooser ? 'h2' : 'h3'
  // In Ghost mode the Sheet does not start on the amount, which would show it: the person goes there to see or change it.
  const ghost = useGhost()
  useEffect(() => (!sheet ? heading.current?.focus() : ghostOn() ? undefined : amountInput.current?.focus()), [sheet])

  // Not optimistic: no `apply`, so nothing is shown as recorded until the server has confirmed it (phase "pending" = "Not confirmed yet").
  const save = useOptimisticSave<{ amount: string; paid_on: string }, ManualPayment>({
    queryKey: monthKey(p.month),
    alsoInvalidate: p.invalidate,
    // Named, so that a notice after the Sheet has closed says which one.
    what: `The payment for ${item.commitment_name || item.commitment_id} due ${item.due_date}`,
    mutationFn: (v) =>
      gone ? Promise.reject(new NotSent('This occurrence is no longer unpaid.')) : recordPayment(item.id, { amount: v.amount, currency: item.amount.currency, paid_on: v.paid_on }),
    onSaved: (saved) => p.onSaved(saved, item),
    messages: { saved: (s) => `Payment recorded: ${namedAmount(s.amount.amount)} ${s.amount.currency}. Undo is in the notification.`, failed: () => '' },
  })
  const [dateError, setDateError] = useState<string | null>(null)
  const pending = save.phase === 'pending'
  const err = save.error instanceof ApiError ? save.error : null
  useSheetUnsaved(save.phase !== 'saved' && (id !== p.initialId || amount.trim() !== suggested || paidOn.trim() !== openedOn), save.tracked)
  const fieldError = (f: string) => (err?.field === f || err?.field === `${f}.amount` ? err.message : undefined)

  return (
    <form
      noValidate
      aria-labelledby={sheet ? undefined : `${uid}-h`}
      aria-label={sheet ? 'Record a payment' : undefined}
      className={sheet ? 'space-y-4' : 'space-y-3 rounded-md border border-border-control bg-surface p-4'}
      onSubmit={(e) => {
        e.preventDefault()
        // Checked here, before anything is sent: a malformed date is never "saved".
        if (!isIsoDate(paidOn.trim())) {
          setDateError('Enter the date as YYYY-MM-DD, for example 2026-11-21.')
          return
        }
        setDateError(null)
        save.save({ amount: amount.trim(), paid_on: paidOn.trim() })
      }}
    >
      {!sheet && (
        <Heading id={`${uid}-h`} ref={heading} tabIndex={-1} className="font-semibold">
          Record a payment
        </Heading>
      )}
      {!sheet && (
        <p className="text-sm text-muted-foreground">
          This records a payment you made. It is saved only when the server confirms it, and you can undo it afterwards.
        </p>
      )}
      {/* A small summary of the occurrence: name and status, then the due date and the amount (Money). */}
      <div data-testid="panel-occurrence" className="grid gap-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm">
        <p className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 font-medium break-words">{item.commitment_name || item.commitment_id}</span>
          <StatusBadge status={item.payment.status} timing={item.payment.timing} />
        </p>
        <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-muted-foreground">
          <span>
            Due <DateText value={item.due_date} />
          </span>
          <Money amount={item.amount.amount} currency={item.amount.currency} size="row" className="text-foreground" />
        </p>
      </div>
      <ReplacedRecords occurrenceId={item.id} />
      {item.payment.timing === 'not_recorded' && (
        <p className="text-sm text-muted-foreground">
          Due before this commitment was created: not counted in the overdue or outstanding totals.
        </p>
      )}
      {item.payment.status === 'paid' && !isZeroAmount(item.payment.shortfall_amount.amount) && (
        <p className="text-sm text-muted-foreground">
          Paid within the commitment&apos;s tolerance; <Amount amount={item.payment.shortfall_amount.amount} currency={item.payment.shortfall_amount.currency} /> short.
        </p>
      )}
      <div className={sheet ? 'grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3' : 'grid gap-3 sm:grid-cols-3'}>
        {p.chooser && <label className={sheet ? 'grid min-w-0 gap-1 text-sm' : 'grid min-w-0 gap-1 text-sm sm:col-span-3'}>
          Occurrence
          <select
            className="h-9 w-full min-w-0 rounded-md border border-border-control bg-surface px-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            value={item.id}
            disabled={pending}
            onChange={(e) => {
              setId(e.target.value)
              const next = p.items.find((i) => i.id === e.target.value)
              if (next) {
                setAmount(next.payment.outstanding_amount.amount)
                setSuggested(next.payment.outstanding_amount.amount)
              }
            }}
          >
            {gone && (
              <option value={item.id} disabled>
                {item.commitment_name || item.commitment_id}, due {item.due_date} (no longer unpaid)
              </option>
            )}
            {p.items.map((i) => (
              <option key={i.id} value={i.id}>
                {i.commitment_name || i.commitment_id}, due {i.due_date} ({namedAmount(i.amount.amount)} {i.amount.currency})
              </option>
            ))}
          </select>
        </label>}
        <label className="grid min-w-0 gap-1 text-sm">
          Amount paid ({item.amount.currency})
          <AmountInput
            ref={amountInput}
            data-autofocus={sheet && !ghost ? '' : undefined}
            className="h-9 w-full min-w-0 rounded-md border border-border-control bg-surface px-2 tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            value={amount}
            disabled={pending}
            onChange={(e) => setAmount(e.target.value)}
            aria-invalid={fieldError('amount') ? true : undefined}
            aria-describedby={fieldError('amount') ? `${uid}-amount-err` : undefined}
          />
          {fieldError('amount') && <span id={`${uid}-amount-err`}>{fieldError('amount')}</span>}
        </label>
        <div className="grid min-w-0 content-start gap-1">
          <label className="grid min-w-0 gap-1 text-sm">
            Paid on (YYYY-MM-DD)
            <input
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder="YYYY-MM-DD"
              maxLength={10}
              pattern="\d{4}-\d{2}-\d{2}"
              className="h-9 w-full min-w-0 rounded-md border border-border-control bg-surface px-2 tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              value={paidOn}
              disabled={pending}
              onChange={(e) => {
                setPaidOn(e.target.value)
                setDateError(null)
              }}
              aria-invalid={dateError || err?.field === 'paid_on' ? true : undefined}
              aria-describedby={dateError ? `${uid}-paid-on-fmt` : err?.field === 'paid_on' ? `${uid}-paid-on-err` : undefined}
            />
            {dateError && <span id={`${uid}-paid-on-fmt`}>{dateError}</span>}
            {err?.field === 'paid_on' && <span id={`${uid}-paid-on-err`}>{err.message}</span>}
          </label>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={pending || gone}>
          {pending ? 'Saving…' : 'Save payment'}
        </Button>
        <SheetCancel variant="ghost" onCancel={p.onClose} busy={pending}>
          Cancel
        </SheetCancel>
        {pending && (
          <span role="status">
            <StatusBadge status="pending" label="Not confirmed yet" />
          </span>
        )}
      </div>
      {gone && (
        <div role="alert" className="space-y-1">
          <StatusBadge status="error" label="Occurrence changed" />
          <p>
            {item.commitment_name || item.commitment_id}, due {item.due_date}, is no longer unpaid (it may have been paid elsewhere), so
            nothing can be saved for it. {p.chooser ? 'Pick another occurrence or cancel.' : 'Cancel, then record the payment from another row.'}
          </p>
        </div>
      )}
      {save.phase === 'failed' && (
        <div role="alert" className="space-y-1">
          <StatusBadge status="error" label={mayBeSaved(save.error) ? 'Payment not confirmed' : 'Payment not saved'} />
          <p>{save.error?.message}</p>
          <p className="text-sm text-muted-foreground">
            {mayBeSaved(save.error)
              ? 'The payment was sent, so it may be recorded. Check its payments before you save it again. What you typed is still here.'
              : 'Nothing was recorded. What you typed is still here; fix it or try again.'}
          </p>
        </div>
      )}
    </form>
  )
}

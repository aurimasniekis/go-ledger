// "The price changed…" (ADR-0129, C-PRICE-3 and 4): what one due date expects, changed by the person, for that date
// alone or for it and the ones after it. Payments and bank data are never written.
import { useEffect, useId, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AmountInput } from '@/components/amount-input'
import { Amount, DateText } from '@/components/formatted'
import { GuardedDialog, SheetCancel, useSheetUnsaved } from '@/components/sheet-guard'
import { Skeleton } from '@/components/skeleton'
import { FailedState } from '@/components/state-panels'
import { StatusBadge } from '@/components/status-badge'
import { useToast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { DialogContent } from '@/components/ui/dialog'
import { isZeroAmount } from '@/features/month/month'
import { useOnline } from '@/lib/connection'
import { isVersionConflict } from '@/lib/optimistic-save'
import { MAY_BE_SAVED, mayBeSaved, Unanswered, useSave } from '@/lib/saves'
import { cn } from '@/lib/utils'
import type { Money } from '@/features/month/types'
import { getCommitment, patchCommitment, useCommitment } from './api'
import { PAUSE, useSettled } from './edit-preview'
import { todayIso } from './form-model'
import { dateUndo, dueDateKey, followingUndo, getDueDate, laterDueDates, previewExpectedAmount, restoreExpectedAmount, setExpectedAmount, useReloadPrices, type DueDate } from './price'
import type { Commitment } from './types'

export interface PriceTarget {
  /** The due date's identifier. */
  id: string
  commitmentId: string
  name: string
  /** What opened the dialog: focus goes back there. */
  trigger?: HTMLElement | null
}

export function PriceDialog({ target, onClose, focusAfter }: { target: PriceTarget | null; onClose: () => void; /** Where focus goes when the opener is gone. */ focusAfter?: () => HTMLElement | null }) {
  // What was asked about stays in the dialog while it closes.
  const [held, setHeld] = useState(target)
  if (target && target !== held) setHeld(target)
  return (
    <GuardedDialog open={!!target} onClose={onClose}>
      {held && (
        <DialogContent
          title={'The price changed: ' + held.name}
          description="Change what this due date expects. Your payments and the bank's records stay as they are."
          focusInstead={() => {
            for (const el of [held.trigger, focusAfter?.()]) {
              if (el && el.isConnected) {
                el.focus()
                return true
              }
            }
            return false
          }}
        >
          {target && <Loaded key={target.id} target={target} onClose={onClose} />}
        </DialogContent>
      )}
    </GuardedDialog>
  )
}

function Loaded({ target, onClose }: { target: PriceTarget; onClose: () => void }) {
  const date = useQuery({ queryKey: dueDateKey(target.id), queryFn: () => getDueDate(target.id), refetchOnMount: 'always' })
  const commitment = useCommitment(target.commitmentId)
  const failed = (!date.data && date.error) || (!commitment.data && commitment.error)
  if (failed)
    return (
      <FailedState
        bare
        polite
        title="This due date could not be loaded"
        error={failed}
        onRetry={() => {
          void date.refetch()
          void commitment.refetch()
        }}
      />
    )
  // Not from the cache alone: the amount the field opens with must be the one the server holds now.
  if (!date.data || !commitment.data || (!date.isFetchedAfterMount && !date.isError))
    return (
      <div role="status" className="space-y-3">
        <span className="sr-only">Loading the due date…</span>
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    )
  return <PriceForm date={date.data} commitment={commitment.data} name={target.name} onClose={onClose} />
}

type Scope = 'date' | 'following'
interface Ask {
  amount: Money
  scope: Scope
  version: number
  commitmentVersion: number
}

const DECIMAL = /^\d+(\.\d+)?$/
const valid = (v: string) => DECIMAL.test(v) && !/^0+(\.0+)?$/.test(v)
const money = (m: Money) => <Amount amount={m.amount} currency={m.currency} />

/** What the amount in the field would leave of the date, in one sentence. */
function outcome(after: DueDate) {
  const p = after.payment
  if (p.status === 'paid') return <>After saving, this date is <strong>Paid</strong>.{!isZeroAmount(p.overpaid_amount.amount) && <> {money(p.overpaid_amount)} more than it expects was paid.</>}</>
  if (p.status === 'partially_paid') return <>After saving, this date is <strong>partly paid</strong>: {money(p.outstanding_amount)} is still to pay.</>
  return <>After saving, {money(p.outstanding_amount)} is still to pay for this date.</>
}

function PriceForm({ date, commitment: c, name, onClose }: { date: DueDate; commitment: Commitment; name: string; onClose: () => void }) {
  const uid = useId()
  const online = useOnline()
  const toast = useToast()
  const qc = useQueryClient()
  const reload = useReloadPrices()
  const currency = date.amount.currency
  const paid = date.payment.paid_amount
  const sameCurrency = c.amount.currency === currency
  // What was paid, else what the commitment says now.
  const [first] = useState(() => (!isZeroAmount(paid.amount) ? paid.amount : sameCurrency ? c.amount.amount : date.amount.amount))
  const [typed, setTyped] = useState(first)
  const [scope, setScope] = useState<Scope>('date')
  const [problem, setProblem] = useState<string>()
  /** The press found that a paid date would not stay paid, which the screen had not said yet. */
  const [look, setLook] = useState(false)
  const value = typed.trim()
  const amount = { amount: value, currency }
  const [settled, settle] = useSettled(value, PAUSE / 2)
  const previewOf = (v: string) => ({
    queryKey: ['expected-amount-preview', date.id, date.version, v],
    queryFn: ({ signal }: { signal: AbortSignal }) => previewExpectedAmount(date.id, date.version, { amount: v, currency }, signal),
    staleTime: 60_000,
  })
  const preview = useQuery({ ...previewOf(settled), enabled: valid(settled) && online })
  const shown = settled === value && preview.data ? preview.data : undefined
  // The date moved on since it was read: it is read again, and the check runs on what it is now.
  const movedOn = isVersionConflict(preview.error)
  useEffect(() => {
    if (movedOn) void qc.invalidateQueries({ queryKey: dueDateKey(date.id) })
  }, [movedOn, date.id, qc])
  // The later dates that are paid now and would not be with this amount.
  const later = useQuery({
    queryKey: ['expected-amount-preview', 'following', date.id, date.version, settled],
    enabled: scope === 'following' && valid(settled) && online,
    queryFn: async ({ signal }) => {
      const dates = await laterDueDates(c.id, date.due_date, signal)
      const paidNow = dates.filter((d) => d.payment.status === 'paid')
      const after = await Promise.all(paidNow.map((d) => previewExpectedAmount(d.id, d.version, { amount: settled, currency }, signal)))
      return after.filter((d) => d.payment.status !== 'paid').map((d) => d.due_date)
    },
  })

  const [unanswered] = useState(() => new Unanswered())
  const save = useSave({
    what: 'The new amount for ' + name + ', due ' + date.due_date,
    late: 'itself',
    networkMode: 'always',
    mutationFn: async (v: Ask) => {
      if (v.scope === 'date') {
        const saved = await unanswered.save<DueDate>(
          { version: v.version, values: { amount: v.amount } },
          () => setExpectedAmount(date.id, v.version, v.amount),
          () => getDueDate(date.id),
        )
        return { saved, undo: dateUndo(date.id, date.amount, v.amount, reload, toast) }
      }
      const dates = await laterDueDates(c.id, date.due_date)
      const named = [{ id: date.id, before: date.amount }, ...dates.map((d) => ({ id: d.id, before: d.amount }))]
      // A date still ahead: nothing before it is reached by the change of the commitment.
      const effectiveFrom = date.due_date > todayIso() && v.amount.amount !== c.amount.amount ? date.due_date : undefined
      const body = { amount: v.amount, apply_amount_to_occurrences: named.map((d) => d.id), ...(effectiveFrom ? { effective_from: effectiveFrom } : {}) }
      await unanswered.save<Commitment>(
        { version: v.commitmentVersion, values: { amount: v.amount } },
        () => patchCommitment(c.id, v.commitmentVersion, body),
        () => getCommitment(c.id),
      )
      return { saved: undefined, undo: followingUndo({ commitmentId: c.id, was: c.amount, now: v.amount, dates: named, effectiveFrom }, reload) }
    },
    onSuccess: async ({ undo }, v) => {
      await reload()
      onClose()
      toast({
        title: 'Expected amount changed for ' + name,
        description: (
          <>
            {v.scope === 'date' ? 'Due ' : 'From '}
            <DateText value={date.due_date} />: {money(v.amount)}
          </>
        ),
        undo,
      })
    },
    // What stands now is read, so that the next press is made on it.
    onError: () => void reload(),
  })
  const restore = useSave({
    what: 'The earlier amount for ' + name + ', due ' + date.due_date,
    late: 'itself',
    networkMode: 'always',
    mutationFn: () => restoreExpectedAmount(date.id, date.version),
    onSuccess: async (saved) => {
      await reload()
      onClose()
      toast({
        title: 'Earlier amount restored for ' + name,
        description: (
          <>
            Due <DateText value={saved.due_date} />: {money(saved.amount)}
          </>
        ),
        undo: date.amount_change?.this_date_only ? dateUndo(date.id, saved.amount, date.amount, reload, toast) : undefined,
      })
    },
    onError: () => void reload(),
  })
  const pending = save.isPending || restore.isPending
  useSheetUnsaved(value !== first, save.tracked)
  useSheetUnsaved(false, restore.tracked)
  const [checking, setChecking] = useState(false)

  const submit = async () => {
    if (pending || checking || !online) return
    setProblem(undefined)
    setLook(false)
    if (!valid(value)) return setProblem('Enter an amount greater than zero as a plain decimal, for example 12.50.')
    if (scope === 'date' && value === date.amount.amount) return setProblem('This date already expects that amount.')
    if (!shown) {
      // Saved before the screen said what it does: a paid date is never made unpaid unseen.
      settle()
      setChecking(true)
      let after: DueDate | undefined
      try {
        after = await qc.fetchQuery({ ...previewOf(value), networkMode: 'always' })
      } catch {
        // The save answers for itself.
      } finally {
        setChecking(false)
      }
      if (date.payment.status === 'paid' && after && after.payment.status !== 'paid') return setLook(true)
    }
    restore.reset()
    save.mutate({ amount, scope, version: date.version, commitmentVersion: c.version })
  }

  const p = date.payment
  const error = save.error ?? restore.error
  const becomesUnpaid = !!shown && p.status === 'paid' && shown.payment.status !== 'paid'
  const choice = (s: Scope, label: string, note: string) => (
    <label className={cn('flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg border p-3', scope === s ? 'border-primary' : 'border-border')}>
      <input type="radio" name={uid + '-scope'} className="mt-0.5 size-4 shrink-0 accent-primary" checked={scope === s} disabled={pending} onChange={() => setScope(s)} />
      <span>
        <span className="block font-medium">{label}</span>
        <span className="block text-muted-foreground">{note}</span>
      </span>
    </label>
  )
  return (
    <form
      noValidate
      aria-label="New expected amount"
      className="space-y-4 text-small"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-lg border border-border bg-surface px-3 py-2">
        <dt className="text-muted-foreground">Due</dt>
        <dd className="text-right">
          <DateText value={date.due_date} />
        </dd>
        <dt className="text-muted-foreground">Expected</dt>
        <dd className="text-right">{money(date.amount)}</dd>
        <dt className="text-muted-foreground">Paid</dt>
        <dd className="text-right">{money(paid)}</dd>
        {sameCurrency && c.amount.amount !== date.amount.amount && (
          <>
            <dt className="text-muted-foreground">The commitment now says</dt>
            <dd className="text-right">{money(c.amount)}</dd>
          </>
        )}
      </dl>
      <label className="grid gap-1 font-medium">
        New amount ({currency})
        <AmountInput
          data-autofocus=""
          autoComplete="off"
          className="h-11 w-full min-w-0 rounded-md border border-border-control bg-surface px-2 font-normal tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:h-9"
          value={typed}
          disabled={pending}
          onChange={(e) => {
            setTyped(e.target.value)
            setProblem(undefined)
            setLook(false)
          }}
          aria-invalid={problem ? true : undefined}
          aria-describedby={uid + '-effect' + (problem ? ' ' + uid + '-problem' : '')}
        />
      </label>
      {problem && (
        <p id={uid + '-problem'} role="alert" className="font-medium text-status-error">
          {problem}
        </p>
      )}
      {sameCurrency ? (
        <fieldset className="space-y-2">
          <legend className="sr-only">Which dates</legend>
          {choice('date', 'Only this date', 'The commitment and the other dates stay as they are.')}
          {choice('following', 'This date and the following ones', 'The commitment takes this amount too.')}
        </fieldset>
      ) : (
        <p className="text-muted-foreground">The commitment is in {c.amount.currency} now, so only this date can be changed.</p>
      )}
      <div id={uid + '-effect'} role="status" data-testid="price-effect" className="space-y-1">
        {shown ? (
          <p className={cn(becomesUnpaid && 'font-medium text-status-overdue')}>
            {becomesUnpaid && 'It is Paid now. '}
            {outcome(shown)}
          </p>
        ) : !online ? (
          <p className="text-muted-foreground">Offline: nothing can be checked or saved.</p>
        ) : preview.isError && settled === value ? (
          <p className="text-muted-foreground">What this amount does to the date could not be checked.</p>
        ) : valid(value) ? (
          <p className="text-muted-foreground">Checking what this does…</p>
        ) : null}
        {scope === 'following' && settled === value && !!later.data?.length && (
          <p className="font-medium text-status-overdue">
            Also paid now and not after saving:{' '}
            {later.data.map((d, n) => (
              <span key={d}>
                {n > 0 && ', '}
                <DateText value={d} />
              </span>
            ))}
            .
          </p>
        )}
        {scope === 'following' && later.isError && <p className="text-muted-foreground">The later dates could not be checked.</p>}
        {look && <p className="font-medium text-status-overdue">Not saved yet. Press Save amount again if that is what you mean.</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={pending || checking || !online}>
          {save.isPending ? 'Saving…' : 'Save amount'}
        </Button>
        <SheetCancel variant="ghost" onCancel={onClose} busy={pending}>
          Cancel
        </SheetCancel>
        {pending && (
          <span role="status">
            <StatusBadge status="pending" label="Not confirmed yet" />
          </span>
        )}
      </div>
      {error && (
        <div role="alert" className="space-y-1">
          <StatusBadge status="save_failed" label={mayBeSaved(error) ? 'Not confirmed' : 'Not saved'} />
          {isVersionConflict(error) ? (
            <p>This changed since you opened it. What is shown above is the latest; check it and press again.</p>
          ) : (
            <>
              <p>{error.message}</p>
              <p className="text-muted-foreground">{mayBeSaved(error) ? MAY_BE_SAVED + ' What you typed is still here.' : 'Nothing changed. What you typed is still here.'}</p>
            </>
          )}
        </div>
      )}
      {date.amount_change && (
        <div className="space-y-1.5 border-t border-border pt-3">
          <p className="text-muted-foreground">You changed this date's amount. It expected {money(date.amount_change.previous_amount)} before.</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending || !online}
            onClick={() => {
              save.reset()
              restore.mutate()
            }}
          >
            {restore.isPending ? 'Restoring…' : 'Restore the earlier amount'}
          </Button>
        </div>
      )}
    </form>
  )
}

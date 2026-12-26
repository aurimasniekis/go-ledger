import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/status-badge'
import { SheetCancel, useSheetUnsaved } from '@/components/sheet-guard'
import { Amount, DateText } from '@/components/formatted'
import { MAY_BE_SAVED, mayBeSaved, StoredBefore, Unanswered, useSave } from '@/lib/saves'
import { getOverride, setStatusOverride, type OverrideResult } from './api'
import type { MonthItem } from './types'

/**
 * "Mark paid…" (ADR-0031, D7): a status you set over what the payments show, with a reason. It is offered only when the
 * occurrence has payment evidence (the server refuses a paid override without it). Nothing changes until the server has
 * answered; the toast that follows offers Undo, and the row then carries the "Set by you" chip and the dashed border.
 */
export function OverrideForm({ item, offline, onClose, onSaved }: { item: MonthItem; offline?: boolean; onClose: () => void; onSaved: (version: number) => void | Promise<void> }) {
  const uid = useId()
  const [reason, setReason] = useState('')
  const [missing, setMissing] = useState(false)
  const p = item.payment
  /** The saves that got no answer, and the version one of them made (ADR-0116, point 8). */
  const [unanswered] = useState(() => new Unanswered())
  const [made, setMade] = useState(0)
  const version = Math.max(item.version, made)
  const save = useSave({
    what: 'The status',
    // onSaved says it, in the page's notification.
    late: 'itself',
    networkMode: 'always',
    mutationFn: () => {
      const body = { status: 'paid' as const, reason: reason.trim() }
      return unanswered.save<OverrideResult>({ version, values: body }, () => setStatusOverride(item.id, version, body), () => getOverride(item.id), (now) => setMade(now.version))
    },
    onSuccess: (saved) => onSaved(saved.version),
  })
  const pending = save.isPending
  useSheetUnsaved(reason.trim() !== '', save.tracked)
  const submit = () => {
    if (!reason.trim()) setMissing(true)
    else if (!pending) save.mutate()
  }
  return (
    <form
      noValidate
      aria-label="Mark paid"
      className="space-y-4 text-small"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <p>
        <span className="font-medium">{item.commitment_name || item.commitment_id}</span>, due <DateText value={item.due_date} />, <Amount amount={item.amount.amount} currency={item.amount.currency} />. The payments counted so far:{' '}
        <Amount amount={p.paid_amount.amount} currency={p.paid_amount.currency} />
        {p.unconverted_currencies.length > 0 ? <> (payments in {p.unconverted_currencies.join(', ')} are not counted)</> : null}.
      </p>
      <p className="text-muted-foreground">
        Marking it paid settles it although the counted payments do not cover it. The payments and bank facts stay as they are, and Undo override brings back the status they show.
      </p>
      <label className="grid gap-1">
        Reason (required)
        <textarea
          data-autofocus=""
          rows={3}
          maxLength={500}
          className="rounded-md border border-border-control bg-surface px-2 py-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          value={reason}
          disabled={pending}
          onChange={(e) => {
            setReason(e.target.value)
            setMissing(false)
          }}
          aria-invalid={missing || undefined}
          aria-describedby={missing ? uid + '-missing' : undefined}
        />
        {missing && <span id={uid + '-missing'}>Say why it is paid, for example "paid in cash, receipt in the folder".</span>}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={pending || offline}>
          {pending ? 'Saving…' : 'Mark paid'}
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
      {save.isError && (
        <div role="alert" className="space-y-1">
          <StatusBadge status="save_failed" label={mayBeSaved(save.error) ? 'Not confirmed' : save.error instanceof StoredBefore ? 'Reason not saved' : 'Not marked paid'} />
          <p>{save.error.message}</p>
          {!(save.error instanceof StoredBefore) && <p className="text-muted-foreground">
            {mayBeSaved(save.error) ? MAY_BE_SAVED + ' Your reason is still here.' : 'Nothing changed. Your reason is still here; try again or cancel.'}
          </p>}
        </div>
      )}
    </form>
  )
}

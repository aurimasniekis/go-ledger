import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/status-badge'
import { useSheetUnsaved } from '@/components/sheet-guard'
import { Amount, DateText } from '@/components/formatted'
import { ApiError } from '@/lib/api'
import { setStatusOverride } from './api'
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
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const p = item.payment
  useSheetUnsaved(reason.trim() !== '', pending)
  const submit = async () => {
    if (!reason.trim()) {
      setMissing(true)
      return
    }
    setPending(true)
    setError(null)
    try {
      const saved = await setStatusOverride(item.id, item.version, { status: 'paid', reason: reason.trim() })
      await onSaved(saved.version)
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : 'The request failed.')
      setPending(false)
    }
  }
  return (
    <form
      noValidate
      aria-label="Mark paid"
      className="space-y-4 text-small"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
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
        <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
          Cancel
        </Button>
        {pending && (
          <span role="status">
            <StatusBadge status="pending" label="Not saved yet" />
          </span>
        )}
      </div>
      {error && (
        <div role="alert" className="space-y-1">
          <StatusBadge status="save_failed" label="Not marked paid" />
          <p>{error}</p>
          <p className="text-muted-foreground">Nothing changed. Your reason is still here; try again or cancel.</p>
        </div>
      )}
    </form>
  )
}

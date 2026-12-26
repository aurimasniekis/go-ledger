import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Undo2 } from 'lucide-react'
import { SAVE_PENDING } from '@/components/held-height'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/status-badge'
import { Amount, DateText } from '@/components/formatted'
import { ApiError } from '@/lib/api'
import { useFocusRestore } from '@/lib/focus'
import { useOptimisticSave } from '@/lib/optimistic-save'
import { mayBeSaved, maybeSavedText } from '@/lib/saves'
import { ProvenanceMarker, ReplacedMarker } from '@/features/month/provenance'
import { useManualPayments } from '@/features/month/api'
import type { ManualPayment } from '@/features/month/types'
import { confirmReplacing, matchesKey, refreshMatches } from './api'
import { UndoRefused } from '@/components/toast'
import { takeBack } from './undo'
import type { PaymentMatch } from './types'
import type { Said } from './asked'

/** The manual records of the match's occurrence that this bank payment could be: not replaced already, same currency. Empty while unknown. */
export function useReplaceableRecords(m: PaymentMatch, enabled: boolean): ManualPayment[] {
  const q = useManualPayments(m.occurrence_id, enabled)
  return (q.data ?? []).filter((p) => !p.replaced_by_match_id && p.amount.currency === m.amount.currency)
}

/** The manual records a confirmed match replaced and that are still replaced (restored ones are taken out). */
export function replacedIds(m: PaymentMatch): string[] {
  const ids = new Set<string>()
  for (const e of m.history) {
    for (const id of e.replaced_manual_payment_ids ?? []) ids.add(id)
    for (const id of e.restored_manual_payment_ids ?? []) ids.delete(id)
  }
  return [...ids]
}

/** Refusals that repeating cannot change: the records or the match are not what the form was built on. */
export const FINAL_REPLACE_CODES = ['manual_payment_not_replaceable', 'manual_payment_other_occurrence', 'validation_failed']
/** Our own sentence for the refusals of confirm-replacing; undefined for any other error. */
export function replaceRefusal(code: string | undefined): string | undefined {
  switch (code) {
    case 'occurrence_overpaid':
      return 'The records you did not choose, plus this payment, would pay more than the amount due. Choose every record this payment covers, or allow the overpayment.'
    case 'manual_payment_not_replaceable':
      return 'One of the chosen records was deleted or is already replaced by another bank payment, so it cannot be replaced again. The list has been reloaded.'
    case 'manual_payment_other_occurrence':
      return 'One of the chosen records belongs to a different payment than this match. The list has been reloaded.'
    case 'validation_failed':
      return 'The server did not accept this choice of records. The list has been reloaded; choose again.'
    default:
      return undefined
  }
}

export const REPLACE_EXPLAIN =
  'This bank transaction is the payment you recorded by hand. Ledger confirms the match and your manual record is replaced by it: the record is kept in history and no longer counted, so the payment counts once, from the bank. You can undo this right after, and unmatching later brings your record back.'

export interface ReplaceManualProps {
  match: PaymentMatch
  records: ManualPayment[]
  offline?: boolean
  offlineNoteId?: string
  primary?: boolean
  /** Called once the server has confirmed (never before). */
  onSaved: (saved: PaymentMatch, replaced: ManualPayment[]) => void
  /** Called with our own sentence for a final refusal; the card keeps showing it even if the refetch unmounts this form. */
  onRefused?: (sentence: string) => void
  /** Called when the person starts this action (opens the form): the card clears an earlier refusal. */
  onStart?: () => void
  /** Called as soon as the server has answered, before the lists are loaded again. */
  onAnswered?: (saved: PaymentMatch) => void
  /** Sends the request so that the review queue remembers it while it is out or unanswered (asked.tsx). */
  send?: (request: () => Promise<PaymentMatch>) => Promise<PaymentMatch>
  /** Told while this form itself says what became of its request. */
  onSaying?: (saying: boolean) => void
  /** What the review queue says of a try whose answer was lost; `first` words it beside the refusal of a later one. */
  lost?: Said & { read: boolean; first: Said }
  /** The person has dismissed what this form said about a try. */
  onDismiss?: () => void
}

/**
 * "This is the payment I recorded" (D45): a button and its form, rendered inside the card's action row. The save is not
 * optimistic: until the server answers the card says "Not confirmed yet", and a refusal says nothing changed (a lost answer or a 5xx, that it may be saved).
 */
export function ReplaceManual({ match: m, records, offline, offlineNoteId, primary, onSaved, onRefused, onStart, onAnswered, send, onSaying, lost, onDismiss }: ReplaceManualProps) {
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const first = useRef<HTMLInputElement>(null)
  const focus = useFocusRestore()
  const qc = useQueryClient()
  const save = useOptimisticSave<{ ids: string[]; allowOverpayment?: boolean }, PaymentMatch>({
    what: 'The confirmation of a payment match',
    queryKey: matchesKey,
    mutationFn: async (v) => {
      try {
        const request = async () => {
          const saved = await confirmReplacing(m.id, { version: m.version, manualPaymentIds: v.ids, allowOverpayment: v.allowOverpayment })
          onAnswered?.(saved)
          return saved
        }
        return await (send ? send(request) : request())
      } catch (e) {
        // A final refusal means the records changed under us: other cards offering the same record are stale too.
        if (e instanceof ApiError && FINAL_REPLACE_CODES.includes(e.code ?? '')) {
          setOpen(false)
          onRefused?.(replaceRefusal(e.code) ?? e.message)
          void qc.invalidateQueries({ queryKey: ['occurrences'] })
        }
        throw e
      }
    },
    onSaved: (saved, v) => {
      void refreshMatches(qc)
      setOpen(false)
      onSaved(saved, records.filter((r) => v.ids.includes(r.id)))
    },
    messages: { saved: () => 'Saved: the match is confirmed and your manual record is replaced.', failed: () => '' },
  })
  const pending = save.phase === 'pending'
  const failed = save.phase === 'failed'
  const err = save.error instanceof ApiError ? save.error : null
  const final = failed && FINAL_REPLACE_CODES.includes(err?.code ?? '')
  const overpaid = failed && err?.code === 'occurrence_overpaid' && !save.vars?.allowOverpayment
  useEffect(() => {
    if (open) first.current?.focus()
  }, [open])
  const saying = open && (pending || failed)
  useEffect(() => onSaying?.(saying), [saying, onSaying])
  useEffect(() => () => onSaying?.(false), [onSaying])
  /** At the press, so that the card never says it beside the form for a moment. */
  const sendPicked = (go: () => void) => {
    onSaying?.(true)
    go()
  }
  const close = () => {
    setOpen(false)
    save.discard()
    focus.restore()
  }
  const show = () => {
    onStart?.()
    focus.remember()
    save.discard()
    setPicked(records.length === 1 ? [records[0]!.id] : [])
    setOpen(true)
  }
  const none = picked.length === 0
  return (
    <>
      <Button size="sm" variant={primary ? 'default' : 'outline'} className="h-auto min-h-8 whitespace-normal py-1 text-left aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        disabled={!!offline || open} aria-describedby={offline ? offlineNoteId : undefined} onClick={show}>
        This is the payment I recorded
      </Button>
      {open && (
        <form
          noValidate
          aria-label="This is the payment I recorded"
          className="w-full basis-full space-y-2 rounded-md border border-border-control p-3"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !pending) {
              e.stopPropagation()
              close()
            }
          }}
          onSubmit={(e) => {
            e.preventDefault()
            if (pending || offline || none) return
            sendPicked(() => save.save({ ids: picked }))
          }}
        >
          <p className="text-muted-foreground">{REPLACE_EXPLAIN}</p>
          <fieldset className="min-w-0 space-y-1">
            <legend className="font-medium">Which of your manual records is this payment?</legend>
            {records.map((r, i) => (
              <label key={r.id} className="flex min-w-0 items-start gap-2">
                <input ref={i === 0 ? first : undefined} type="checkbox" className="mt-1 size-4 shrink-0" disabled={pending} checked={picked.includes(r.id)}
                  onChange={(e) => !pending && setPicked((p) => (e.target.checked ? [...p, r.id] : p.filter((x) => x !== r.id)))} />
                <span className="min-w-0">
                  <Amount className="font-mono" amount={r.amount.amount} currency={r.amount.currency} /> paid on <DateText value={r.paid_on} />
                  {r.note ? <span className="block break-words text-xs text-muted-foreground">{r.note}</span> : null}
                </span>
              </label>
            ))}
          </fieldset>
          {none && <p className="text-xs">Choose at least one record. A record you leave out keeps counting as a payment of its own.</p>}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" className="h-auto min-h-8 whitespace-normal py-1 text-left aria-disabled:opacity-50" aria-disabled={pending || none || undefined} disabled={!!offline} aria-describedby={offline ? offlineNoteId : undefined}>
              {pending ? 'Confirming…' : 'Confirm and replace my record'}
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-auto min-h-8 py-1" aria-disabled={pending || undefined} onClick={() => { if (!pending) close() }}>Cancel</Button>
            {pending && <span role="status" {...SAVE_PENDING}><StatusBadge status="pending" label="Not confirmed yet" /></span>}
          </div>
          {pending && <p {...SAVE_PENDING} className="text-xs text-muted-foreground">Waiting for the server. Not confirmed yet: the card still shows a suggestion and your record as counted.</p>}
          {failed && (
            <div role="alert" className="space-y-2">
              <StatusBadge status={lost?.status === 'stale' ? 'stale' : 'save_failed'} label={lost?.label ?? (mayBeSaved(save.error) ? 'Not confirmed' : 'Not saved')} />
              <p>
                {mayBeSaved(save.error)
                  ? lost?.read ? lost.pre + lost.post : maybeSavedText(save.error?.message)
                  : lost
                    ? `${replaceRefusal(err?.code) ?? save.error?.message} This try was refused. ${lost.first.pre}${lost.first.post}`
                    : `${replaceRefusal(err?.code) ?? save.error?.message} Nothing was saved: the match and your records are unchanged.`}
              </p>
              <div className="flex flex-wrap gap-2">
                {!overpaid && !final && err?.code !== 'version_conflict' && <Button type="button" size="sm" className="h-auto min-h-8 py-1" onClick={() => sendPicked(() => save.retry())}>Try again</Button>}
                {overpaid && save.vars && <Button type="button" size="sm" variant="outline" className="h-auto min-h-8 whitespace-normal py-1" onClick={() => save.save({ ...save.vars!, allowOverpayment: true })}>Allow overpayment and try again</Button>}
                <Button type="button" size="sm" variant="ghost" className="h-auto min-h-8 py-1" onClick={() => { save.discard(); onDismiss?.(); first.current?.focus() }}>Dismiss</Button>
              </div>
            </div>
          )}
        </form>
      )}
    </>
  )
}

/**
 * What was just saved by "This is the payment I recorded": the confirmed bank match, which manual records it replaced and
 * that they are kept, with its Undo (unconfirm, ADR-0045). The Undo is itself confirmed by the server.
 */
export function ReplacedNotice({ saved, replaced, where, onDone }: { saved: PaymentMatch; replaced: ManualPayment[]; where: string; onDone: () => void }) {
  const qc = useQueryClient()
  const box = useRef<HTMLDivElement>(null)
  /** A press got no answer that says what became of it: a later refusal does not say the match stays confirmed. */
  const [unsure, setUnsure] = useState(false)
  const undo = useMutation({
    meta: { what: 'The Undo of a confirmed match' },
    mutationFn: async () => {
      try {
        // An earlier try that went through is found here: the server then answers with the suggestion.
        await takeBack({ ...saved, undo: 'unconfirm' }, 'Undone right after confirming as the recorded payment')
      } catch (e) {
        if (!(e instanceof UndoRefused) && mayBeSaved(e)) setUnsure(true)
        throw e
      }
    },
    onSettled: () => void refreshMatches(qc),
  })
  useEffect(() => box.current?.focus(), [undo.isSuccess])
  const undoFinal = undo.error instanceof UndoRefused
  const unconfirmed = !!undo.error && !undoFinal && (unsure || mayBeSaved(undo.error))
  const records = (
    <ul className="space-y-1">
      {replaced.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {undo.isSuccess ? <ProvenanceMarker kind="manual" /> : <ReplacedMarker />}
          <span><Amount className="font-mono" amount={r.amount.amount} currency={r.amount.currency} /> paid on <DateText value={r.paid_on} /></span>
        </li>
      ))}
    </ul>
  )
  return (
    <div ref={box} tabIndex={-1} role="status" data-testid="replaced-notice" className="space-y-2 rounded-md border border-border-control bg-surface p-3 text-sm">
      {undo.isSuccess ? (
        <>
          <p>
            <span className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-sm font-medium text-muted-foreground">
              <Undo2 aria-hidden className="size-4" />
              Undone
            </span>{' '}
            The match for {where} is a suggestion again, and your manual {replaced.length === 1 ? 'record counts' : 'records count'} as payment again:
          </p>
          {records}
          <Button variant="ghost" size="sm" onClick={onDone}>Dismiss</Button>
        </>
      ) : (
        <>
          <p>
            <StatusBadge timing={null} status="paid" label="Saved" /> Match confirmed for {where}: <Amount amount={saved.amount.amount} currency={saved.amount.currency} /> of the bank transaction of{' '}
            {saved.transaction ? <Amount amount={saved.transaction.amount.amount} currency={saved.transaction.amount.currency} /> : 'a purged bank transaction'} now pays this occurrence.
          </p>
          <p className="flex flex-wrap items-center gap-2">
            Paid by <ProvenanceMarker kind="bank" /> <span className="text-muted-foreground">(bank: {saved.transaction?.provider ?? saved.purged_evidence?.provider})</span>
          </p>
          <p>Your manual {replaced.length === 1 ? 'record' : 'records'} {replaced.length === 1 ? 'was' : 'were'} replaced by it. {replaced.length === 1 ? 'It is' : 'They are'} kept in history and no longer counted, so the payment counts once:</p>
          {records}
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" className="h-auto min-h-8 whitespace-normal py-1 text-left aria-disabled:opacity-50" aria-disabled={undo.isPending || undoFinal || undefined} onClick={() => { if (!undo.isPending && !undoFinal) undo.mutate() }}>
              {undo.isPending ? 'Undoing…' : 'Undo: bring my record back'}
            </Button>
            <Button variant="ghost" size="sm" aria-disabled={undo.isPending || undefined} onClick={() => { if (!undo.isPending) onDone() }}>Dismiss</Button>
            {undo.isPending && <span {...SAVE_PENDING}><StatusBadge status="pending" label="Not confirmed yet" /></span>}
          </div>
        </>
      )}
      {undo.isError && (
        <p role="alert">
          {unconfirmed ? (
            <>
              <StatusBadge status="save_failed" label="Undo not confirmed" /> {maybeSavedText(undo.error.message, 'The match may be a suggestion again and your record may count again: check before you try again.')}
            </>
          ) : undoFinal ? (
            <>
              <StatusBadge status="save_failed" label={unsure ? 'Undo no longer offered' : 'Undo not saved'} /> {undo.error.message}
              {!unsure && ' Unmatch on the Confirmed list brings your record back too, but it closes this pair for good.'}
            </>
          ) : (
            <>
              <StatusBadge status="save_failed" label="Undo not saved" /> The match stays confirmed and your record stays replaced. {undo.error.message} Unmatch on the Confirmed list brings your record back too, but it closes this pair for good.
            </>
          )}
        </p>
      )}
    </div>
  )
}

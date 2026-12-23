import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { BadgeCheck, Globe, HandCoins, Landmark, OctagonX, Repeat, Server, Sparkles, TriangleAlert, Undo2, Unlink, Wrench, type LucideIcon } from 'lucide-react'
import { SAVE_PENDING } from '@/components/held-height'
import { Button } from '@/components/ui/button'
import { IconBox, Section } from '@/components/card'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { DateText } from '@/components/formatted'
import { Kbd } from '@/components/kbd'
import { Money } from '@/components/money'
import { RelativeTime } from '@/components/relative-time'
import { StatusBadge } from '@/components/status-badge'
import { UndoRefused, useToast } from '@/components/toast'
import { ApiError } from '@/lib/api'
import { holds, useMe, useSession } from '@/lib/auth'
import { formatAmount } from '@/lib/format'
import { isVersionConflict } from '@/lib/optimistic-save'
import { usePagedList } from '@/lib/paged'
import { cn } from '@/lib/utils'
import { bankDataKey } from '@/features/bank-data/api'
import { accountTitle } from '@/features/bank-data/accounts-page'
import type { BankAccountEntry } from '@/features/bank-data/types'
import { deletePayment, recordPayment } from '@/features/month/api'
import { monthLabel } from '@/features/month/month'
import { actorPhrase, wasUnmatched } from './explain'
import { matchAction, matchesKey, useCommitmentLite, useCommitmentName, useOccurrence } from './api'
import { MatchCard, OFFLINE_NOTE_ID, shortRef, type MatchCardProps } from './match-card'
import { replacedIds } from './replace-manual'
import type { Decision } from './stable-queue'
import type { MatchTransaction, PaymentMatch } from './types'

/** The commitment kind's icon in front of a review card (the same set as the Monthly view's rows). */
const KIND_ICON: Record<string, LucideIcon> = { server: Server, domain: Globe, subscription: Repeat, service: Wrench, debt_repayment: HandCoins }
const kindIcon = (kind: string | null | undefined) => (kind && KIND_ICON[kind]) || Repeat

/** "−34.00 GBP": a signed amount as plain text, for a toast title (never parsed, the server's decimal is grouped as text). */
export const amountText = (a: { amount: string; currency: string }) => formatAmount(a.amount) + ' ' + a.currency

/** Who the bank says the transaction was with, as the provider reported it; nothing when the text is hidden (no banking:read). */
export function bankWords(t: MatchTransaction, redacted: boolean): string | null {
  if (redacted) return null
  return t.counterparty || t.description || null
}

const NUMBER_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']
const numberWord = (n: number) => NUMBER_WORDS[n] ?? String(n)

/**
 * Account names for the transaction rows, read only with connections:read (bank data is administrator data). Shares
 * the cache of the Accounts screen. A row without a name just leaves the account out.
 */
function useAccountNames(): ReadonlyMap<string, string> {
  const me = useMe()
  const allowed = holds(me.data?.grants, 'connections:read')
  const q = usePagedList<BankAccountEntry>([...bankDataKey, 'accounts'], '/api/v1/bank-accounts', {}, { enabled: allowed })
  const out = new Map<string, string>()
  for (const a of q.data ?? []) out.set(a.id, accountTitle(a))
  return out
}

/** The frame of one card in the review queue: J and K move focus between these, and the focused one is current. */
function ReviewCard({ labelledBy, current, onFocus, tone, busy, attrs, children }: { labelledBy: string; current: boolean; onFocus: () => void; tone?: 'error' | 'done'; busy?: boolean; attrs: Record<string, string | undefined>; children: ReactNode }) {
  return (
    <article
      {...attrs}
      data-review-card=""
      tabIndex={-1}
      aria-labelledby={labelledBy}
      aria-current={current ? 'true' : undefined}
      aria-busy={busy || undefined}
      onFocus={onFocus}
      className={cn(
        'min-w-0 grow scroll-mt-4 rounded-card border border-border p-4 outline-none',
        tone === 'done' ? 'bg-muted' : 'bg-surface shadow-card',
        tone === 'error' && 'border-l-4 border-l-status-error',
        current && 'ring-2 ring-primary',
      )}
    >
      {children}
    </article>
  )
}

/** One bank transaction in a review card, as the provider reported it: description, then date · account · booking state · id, and the amount. */
function TxLine({ m, account, children }: { m: PaymentMatch; account?: string; children?: ReactNode }) {
  const t = m.transaction!
  const when = t.booking_date ?? t.value_date ?? t.date
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-start gap-3">
      {children}
      {/* The amount moves under the text when both do not fit (a phone at 200 % text). */}
      <span className="min-w-[min(8rem,100%)] flex-1">
        {m.bank_text_redacted ? (
          <span className="block text-small text-muted-foreground">Bank description hidden: it needs the banking:read grant.</span>
        ) : (
          <span className="block font-semibold break-words" data-testid="bank-text">{[t.counterparty, t.description].filter(Boolean).join(' · ') || 'No description from the bank.'}</span>
        )}
        <span className="block text-small text-muted-foreground">
          <DateText value={when} />
          {account && <> · {account}</>}
          {' · '}
          {t.booking_status === 'booked' ? 'booked' : <StatusBadge status="pending" label="Pending at the bank" />}
          {' · id '}
          <span className="font-mono" data-testid="bank-ref" title={t.id}>
            <span aria-hidden>{shortRef(t.id)}</span>
            <span className="sr-only">{t.id}</span>
          </span>
        </span>
      </span>
      <Money amount={t.amount.amount} currency={t.amount.currency} wrapCode className="ml-auto max-w-full shrink-0 font-semibold" />
    </span>
  )
}

export interface GroupProps extends Pick<MatchCardProps, 'offline' | 'onSaved' | 'onHold' | 'onAnswered'> {
  /** The suggestions waiting for one occurrence, in the server's order. */
  matches: PaymentMatch[]
  /** Ids kept on the page only because their save failed (the list no longer has them). */
  kept: ReadonlySet<string>
  current: boolean
  onFocus: () => void
  /** Suggestions for the same occurrence on other cards of this view (they arrived after this card did). */
  elsewhere?: number
  /** Told which matches "Reject both" saved. */
  onRejected?: (rejected: PaymentMatch[]) => void
}

/**
 * The suggestions for one occurrence (spec v2 6.5): the commitment, its due date and amount, and every bank transaction
 * that could pay it. Several are a radio group, so the person chooses the one that is the payment; the chosen one's
 * reason, notes and actions follow. Nothing changes until the server confirms a decision.
 */
export function OccurrenceCard({ matches, kept, offline, onSaved, onHold, current, onFocus, elsewhere = 0, onRejected, onAnswered }: GroupProps) {
  const uid = useId()
  const first = matches[0]!
  const occ = useOccurrence(first.occurrence_id)
  const commitment = useCommitmentLite(occ.data?.commitment_id)
  const accounts = useAccountNames()
  const [chosen, setChosen] = useState(first.id)
  // While the chosen match's save is out, the whole card is inert (C-UI-S6-2): no other choice, no Reject both, no keys.
  const [busy, setBusy] = useState(false)
  // And the other way round: while Reject both is saving, Confirm selected and C do nothing.
  const [rejecting, setRejecting] = useState(false)
  const inert = busy || rejecting
  const selected = matches.find((m) => m.id === chosen) ?? first
  const n = matches.length
  const name = commitment.data?.name ?? (occ.isError || commitment.isError ? 'Unnamed commitment' : 'Loading commitment…')
  return (
    <ReviewCard labelledBy={uid + '-h'} current={current} onFocus={onFocus} busy={inert} attrs={{ 'data-occurrence-id': first.occurrence_id }}>
      <div className="flex min-w-0 items-start gap-3">
        <IconBox icon={kindIcon(commitment.data?.kind)} size="md" className="max-sm:hidden" />
        <div className="min-w-0 flex-1 space-y-3">
          <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
            <p className="min-w-0 text-heading font-semibold break-words">
              <span id={uid + '-h'}>{name}</span>
              {occ.data && (
                <span>
                  {' · due '}
                  <DateText value={occ.data.due_date} />
                  {' · '}
                  <Money amount={occ.data.amount.amount} currency={occ.data.amount.currency} size="inline" />
                </span>
              )}
            </p>
            {n + elsewhere > 1 && (
              <span data-chip className="-my-0.5 inline-flex h-6 shrink-0 items-center gap-1 rounded-chip bg-status-stale-bg px-2 text-label font-semibold text-status-stale">
                <TriangleAlert aria-hidden className="size-3.5" />
                {n + elsewhere} compete
              </span>
            )}
          </header>
          {n > 1 && (
            // One line, as the render has it; the reasoning about duplicates and reversals is one click away (design review R1).
            <div className="-mt-2 text-small text-muted-foreground" data-testid="competing">
              <p className="inline">{numberWord(n)} bank transactions could pay this. Confirm the one that is the payment. </p>
              <details className="inline group">
                <summary className="inline cursor-pointer font-medium text-link underline-offset-4 hover:underline">Why?</summary>
                <span className="block">The bank reported them separately, so Ledger cannot tell a second payment from a duplicate or a reversal. The others stay unmatched until you reject them.</span>
              </details>
            </div>
          )}
          {n > 1 ? (
            <fieldset className="min-w-0 space-y-2">
              <legend className="sr-only">Bank transactions that could pay {name}</legend>
              {matches.map((m) => (
                <label
                  key={m.id}
                  data-match-option={m.id}
                  className={cn(
                    'flex cursor-pointer rounded-xl border p-3 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring',
                    m.id === selected.id ? 'border-primary bg-secondary/40' : 'border-transparent bg-muted',
                  )}
                >
                  <TxLine m={m} account={accounts.get(m.transaction!.account_id)}>
                    <input type="radio" name={uid + '-pick'} value={m.id} checked={m.id === selected.id} disabled={inert} onChange={() => { if (!inert) setChosen(m.id) }} className="mt-1 size-4 shrink-0 accent-primary" />
                  </TxLine>
                </label>
              ))}
            </fieldset>
          ) : (
            <div data-match-option={first.id} className="flex rounded-xl bg-muted p-3">
              <TxLine m={first} account={accounts.get(first.transaction!.account_id)} />
            </div>
          )}
          <MatchCard
            key={selected.id}
            layout="choice"
            match={selected}
            kept={kept.has(selected.id)}
            competing={n}
            offline={offline}
            onSaved={onSaved}
            onAnswered={onAnswered}
            onHold={onHold}
            onPending={setBusy}
            locked={rejecting}
            confirmLabel={n > 1 ? 'Confirm selected' : 'Confirm'}
            hideReject={n > 1}
            extraActions={n > 1 ? <RejectAll matches={matches} kept={kept} name={commitment.data?.name} month={occ.data?.month} offline={offline} busy={busy} onPending={setRejecting} onRejected={onRejected} /> : undefined}
          />
        </div>
      </div>
    </ReviewCard>
  )
}

/**
 * "Reject both": none of the competing transactions is the payment. A reject is final (ADR-0035: the pair is never
 * suggested again), so it opens a short form first, as a single Reject does; each reject is its own save, in order.
 */
function RejectAll({ matches: all, kept, name, month, offline, busy, onPending, onRejected }: { matches: PaymentMatch[]; kept: ReadonlySet<string>; name?: string; month?: string; offline?: boolean; busy?: boolean; onPending?: (pending: boolean) => void; onRejected?: (rejected: PaymentMatch[]) => void }) {
  // A match held on the page after a failed save may have changed elsewhere: it is settled on its own, never rejected here (C-UI-S6-2).
  const matches = all.filter((m) => !kept.has(m.id))
  const qc = useQueryClient()
  const toast = useToast()
  const uid = useId()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const label = matches.length === 1 ? 'Reject the other' : matches.length === 2 ? 'Reject both' : 'Reject all ' + matches.length
  const where = [name ?? 'this commitment', month ? monthLabel(month) : ''].filter(Boolean).join(', ')
  const run = useMutation({
    mutationFn: async () => {
      let done = 0
      try {
        for (const m of matches) {
          await matchAction(m.id, { action: 'reject', version: m.version, ...(reason.trim() ? { reason: reason.trim() } : {}) })
          done++
        }
        // Recorded once at the end: recording each one would leave the other decidable while its reject is still out.
        onRejected?.(matches)
      } catch (e) {
        onRejected?.(matches.slice(0, done))
        throw Object.assign(e instanceof Error ? e : new Error('The request failed.'), { done })
      }
      return done
    },
    onSuccess: (done) => {
      setOpen(false)
      toast({ title: 'Rejected ' + done + ' suggestions for ' + where, description: 'Final: these pairs will not be suggested again.' })
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: matchesKey })
      void qc.invalidateQueries({ queryKey: ['occurrences'] })
    },
  })
  useEffect(() => {
    if (open) field.current?.focus()
  }, [open])
  useEffect(() => {
    onPending?.(run.isPending)
  }, [run.isPending, onPending])
  useEffect(() => () => onPending?.(false), [onPending])
  const close = () => {
    setOpen(false)
    setReason('')
    run.reset()
    opener.current?.focus()
  }
  const failed = run.error as (Error & { done?: number }) | null
  return (
    <>
      <Button ref={opener} size="sm" variant="outline" className="h-auto min-h-8 whitespace-normal py-1 text-left aria-disabled:cursor-not-allowed aria-disabled:opacity-50" data-key="x" aria-keyshortcuts="X" aria-expanded={open} aria-controls={open ? uid : undefined}
        aria-disabled={busy || undefined} disabled={!!offline || matches.length === 0} aria-describedby={offline ? OFFLINE_NOTE_ID : undefined} onClick={() => { if (busy) return; if (open) close(); else setOpen(true) }}>
        {label}…
        <span aria-hidden className="max-lg:hidden"><Kbd>X</Kbd></span>
      </Button>
      {open && (
        <form id={uid} noValidate aria-label={label} className="order-last basis-full space-y-2 rounded-xl border border-border-control p-3"
          onKeyDown={(e) => { if (e.key === 'Escape' && !run.isPending) { e.stopPropagation(); close() } }}
          onSubmit={(e) => { e.preventDefault(); if (!run.isPending && !offline && !busy && matches.length > 0) run.mutate() }}>
          <p className="text-muted-foreground">None of these transactions is the payment for {where}. Each pair stays closed: automatic matching will not suggest it again. This is final.</p>
          <label className="grid min-w-0 gap-1">
            Reason (optional)
            <input ref={field} maxLength={500} autoComplete="off" readOnly={run.isPending} value={reason} onChange={(e) => setReason(e.target.value)}
              className="h-auto min-h-9 w-full min-w-0 rounded-md border border-border-control bg-surface px-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50" aria-disabled={run.isPending || busy || undefined}>{run.isPending ? 'Saving…' : label + ' now'}</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => { if (!run.isPending) close() }}>Cancel</Button>
            {run.isPending && <span role="status" {...SAVE_PENDING}><StatusBadge status="pending" label="Not saved yet" /></span>}
          </div>
          {failed && (
            <p role="alert" className="text-small">
              <StatusBadge status="save_failed" label="Not all saved" /> {failed.done ? 'Rejected ' + failed.done + ' of ' + matches.length + '; the rest were not saved. ' : 'Nothing was saved. '}
              {isVersionConflict(failed) ? 'A match changed elsewhere; the list has been reloaded.' : failed.message}
            </p>
          )}
        </form>
      )}
    </>
  )
}

/**
 * A confirmed match whose bank transaction the bank no longer reports (needs_review, spec v2 6.5 F2). It comes first in
 * the queue, in the error tone, with its three ways out: look at the transaction, Unmatch (final, confirmed first), or
 * keep the occurrence paid with a manual record (the Monthly view's record-payment path, with Undo).
 */
export function LostMatchCard({ match: m, offline, current, onFocus, onDecided }: { match: PaymentMatch; offline: boolean; current: boolean; onFocus: () => void; onDecided?: (saved: PaymentMatch) => void }) {
  const uid = useId()
  const qc = useQueryClient()
  const toast = useToast()
  const me = useMe()
  const grants = me.data?.grants
  const occ = useOccurrence(m.occurrence_id)
  const name = useCommitmentName(occ.data?.commitment_id)
  const [unmatching, setUnmatching] = useState(false)
  const t = m.transaction!
  const when = t.booking_date ?? t.value_date ?? t.date
  const what = bankWords(t, m.bank_text_redacted)
  const label = name.data ?? (occ.isError || name.isError ? 'This commitment' : 'Loading commitment…')
  const where = [name.data ?? 'this commitment', occ.data ? monthLabel(occ.data.month) : ''].filter(Boolean).join(', ')
  const pay = occ.data?.payment
  const manual = (pay?.manual_evidence_count ?? 0) > 0
  const paid = pay?.status === 'paid'
  const write = holds(grants, 'commitments:write')
  // Keep records at most one payment (C-UI-S6-2). From the press it stays off until the occurrence, loaded again, has
  // moved past the version it was pressed on (the record, or its Undo, moves it on); the server refuses a second record
  // on that version anyway (If-Match). It is never offered on top of a manual record: that one is changed instead.
  const [pressedOn, setPressedOn] = useState<number | null>(null)
  const settled = pressedOn === null || (occ.data?.version ?? 0) > pressedOn
  const canKeep = write && !!occ.data && !occ.data.cancelled_at && !paid && !manual
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: matchesKey })
    void qc.invalidateQueries({ queryKey: ['occurrences'] })
  }
  const keep = useMutation({
    mutationFn: (version: number) => recordPayment(m.occurrence_id, { amount: m.amount.amount, currency: m.amount.currency, paid_on: when }, version),
    onSuccess: (saved) => {
      toast({
        // One line in the title (C-UI-S6-3); what was recorded goes in the description.
        title: 'Payment recorded',
        description: <>{where} paid {amountText(m.amount)} on <span className="whitespace-nowrap">{when}</span>. Your manual record counts as the payment.</>,
        undo: async () => {
          try {
            await deletePayment(saved)
          } catch (e) {
            const status = e instanceof ApiError ? e.status : 0
            if (status === 404) throw new UndoRefused('The record is no longer there: it was deleted elsewhere. Nothing else changed.')
            if (isVersionConflict(e)) throw new UndoRefused('The record changed elsewhere since you made it, so it was not deleted. Change it from the Monthly view.')
            throw e
          } finally {
            invalidate()
          }
        },
      })
    },
    // A conflict means the occurrence moved on (perhaps a record already exists): the lock lifts when it reloads, and
    // the card says nothing was recorded (no "Recorded…" line: that follows a success only). Any other failure recorded
    // nothing, so Keep comes back at once.
    onError: (e) => {
      if (!isVersionConflict(e)) setPressedOn(null)
    },
    onSettled: invalidate,
  })
  const press = () => {
    if (keep.isPending || !settled || !occ.data) return
    setPressedOn(occ.data.version)
    keep.mutate(occ.data.version)
  }
  return (
    <ReviewCard labelledBy={uid + '-h'} current={current} onFocus={onFocus} tone="error" attrs={{ 'data-match-id': m.id, 'data-state': m.state, 'data-needs-review': '' }}>
      <div className="flex min-w-0 items-start gap-3">
        <IconBox icon={Unlink} size="md" className="bg-status-error-bg text-status-error max-sm:hidden" />
        <div className="min-w-0 flex-1 space-y-3">
          <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
            <h2 id={uid + '-h'} className="min-w-0 text-heading font-semibold break-words">{label} · confirmed match lost its bank transaction</h2>
            <span data-chip className="inline-flex h-6 shrink-0 items-center gap-1 rounded-chip bg-status-error-bg px-2 text-label font-semibold text-status-error">
              <OctagonX aria-hidden className="size-3.5" />
              Needs review
            </span>
          </header>
          <p className="text-small text-muted-foreground">
            The bank no longer reports {what ? <span className="font-medium text-foreground">{what}</span> : 'this transaction'} (<Money amount={t.amount.amount} currency={t.amount.currency} size="inline" />, <DateText value={when} />)
            {t.superseded_by ? ', it was replaced by another transaction' : ''}.{' '}
            {m.counts_as_evidence
              ? label + ' shows as paid because of this match.'
              : manual && paid
                ? 'This match no longer counts as payment; your manual record of the payment does.'
                : manual
                  ? 'This match no longer counts as payment. Your manual record counts toward ' + (name.data ?? 'the commitment') + ', but it is not fully paid.'
                  : 'This match no longer counts as payment, so ' + (name.data ?? 'the commitment') + ' is not paid by it and may show as unpaid or overdue.'}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {holds(grants, 'connections:read') && (
              <Button asChild size="sm" variant="outline">
                <Link to="/transactions/$id" params={{ id: t.id }}>Open transaction</Link>
              </Button>
            )}
            <Button size="sm" variant="outline" className="text-status-error" disabled={offline} aria-describedby={offline ? OFFLINE_NOTE_ID : undefined} onClick={() => setUnmatching(true)}>
              Unmatch…
            </Button>
            {canKeep && (keep.isPending || settled) && (
              <Button size="sm" variant="ghost" className="text-link aria-disabled:cursor-not-allowed aria-disabled:opacity-50" disabled={offline} aria-disabled={keep.isPending || undefined} aria-describedby={offline ? OFFLINE_NOTE_ID : undefined}
                onClick={press}>
                {keep.isPending ? 'Saving…' : 'Keep, it was paid'}
              </Button>
            )}
            {keep.isPending && <span role="status" {...SAVE_PENDING}><StatusBadge status="pending" label="Not saved yet" /></span>}
            {canKeep && keep.isSuccess && !settled && <span role="status" {...SAVE_PENDING} className="text-small text-muted-foreground">Recorded. Loading the occurrence again…</span>}
          </div>
          {write && manual && !paid && !m.counts_as_evidence && occ.data && !occ.data.cancelled_at && (
            <p className="text-small text-muted-foreground" data-testid="keep-partial">
              This occurrence already has a manual record of a payment, so Keep is not offered: it would add the full amount on top. Change that record in the{' '}
              <Link to="/month" search={{ month: occ.data.month }} className="font-medium text-link underline-offset-4 hover:underline">Monthly view</Link>.
            </p>
          )}
          {keep.isError && (
            <p role="alert" className="text-small">
              <StatusBadge status="save_failed" label="Not saved" /> {isVersionConflict(keep.error) ? 'The occurrence changed since it loaded (a payment may already be recorded).' : keep.error.message} Nothing was recorded.
            </p>
          )}
        </div>
      </div>
      <ConfirmDialog
        open={unmatching}
        onOpenChange={setUnmatching}
        title={'Unmatch ' + (name.data ?? 'this match') + '?'}
        description={
          'The match was wrong or the payment is gone. The occurrence is no longer paid by this transaction, and the pair stays closed: automatic matching will not suggest it again. This is final.' +
          (replacedIds(m).length > 0 ? ' The manual records it replaced count again.' : '')
        }
        confirmLabel="Unmatch now"
        onConfirm={async () => {
          try {
            const saved = await matchAction(m.id, { action: 'unmatch', version: m.version })
            onDecided?.(saved)
          } finally {
            invalidate()
          }
          toast({ title: 'Unmatched: ' + where, description: 'Final. If it was paid, record the payment in the Monthly view.' })
        }}
      />
    </ReviewCard>
  )
}

/** Unconfirm (ADR-0045) as a toast's or row's Undo: a refusal that can never succeed drops the Undo and says why. */
export async function undoConfirmation(m: PaymentMatch): Promise<PaymentMatch> {
  try {
    return await matchAction(m.id, { action: 'unconfirm', version: m.version })
  } catch (e) {
    const code = e instanceof ApiError ? e.code : ''
    if (code === 'match_undo_window_closed') throw new UndoRefused('Undo is no longer possible: something else changed this match or occurrence since. The match stays confirmed; Unmatch in the Confirmed list is final.')
    if (code === 'match_undo_not_decider') throw new UndoRefused('Only the person who confirmed this match can undo it. The match stays confirmed.')
    if (code === 'invalid_match_state') throw new UndoRefused('This match was not a suggestion before, so it cannot go back to one. Use Unmatch in the Confirmed list (final).')
    if (isVersionConflict(e)) throw new UndoRefused('Something else changed this match since you saved it, so the undo was not applied and is no longer offered here. The match stays as it is now; reload the list to see its current state.')
    throw e
  }
}

/** True when the signed-in person confirmed this match at this screen and nothing came after: Undo may still work (the server decides). */
export function mayUndo(m: PaymentMatch, me: string | undefined): boolean {
  const d = m.decided_by
  return m.state === 'confirmed' && !!me && d?.kind === 'user' && d.user_id === me && (d.via ?? 'session') === 'session' && m.history.at(-1)?.action === 'confirmed'
}

const decidedVerb = (m: PaymentMatch) => (m.state === 'confirmed' ? 'Confirmed' : m.state === 'reversed' ? 'Reversed' : wasUnmatched(m) ? 'Unmatched' : 'Rejected')

/** "Oct 2026": a month in three letters, to tell two decisions on one commitment apart in a short list. */
const shortMonth = (month: string) => monthLabel(month).replace(/^(\S{3})\S*/, '$1')

/** The commitment a decided match pays, by name; withMonth adds the occurrence's month ("Rent · Oct 2026"). */
export function MatchName({ m, withMonth }: { m: PaymentMatch; withMonth?: boolean }) {
  const occ = useOccurrence(m.occurrence_id)
  const name = useCommitmentName(occ.data?.commitment_id)
  return (
    <>
      {name.data ?? (occ.isError || name.isError ? 'Unnamed commitment' : 'Loading…')}
      {withMonth && occ.data && <span className="font-normal text-muted-foreground"> · {shortMonth(occ.data.month)}</span>}
    </>
  )
}

/**
 * The last decisions on any match (spec v2 6.5, right column): who decided and when, newest first, with Undo on a
 * confirmation the signed-in person made here while the server allows it. Rejects are final and offer nothing. Opened
 * for one occurrence (from the Monthly view), it lists that occurrence's decisions only, as the rest of the page does.
 */
export function RecentlyDecided({ offline, occurrence }: { offline: boolean; occurrence?: string }) {
  const me = useSession().data?.user_id
  const qc = useQueryClient()
  const toast = useToast()
  const q = usePagedList<PaymentMatch>([...matchesKey, 'recent'], '/api/v1/payment-matches', { state: ['confirmed', 'rejected', 'reversed'], order: '-updated_at', limit: '5', occurrence_id: occurrence })
  const items = (q.data ?? []).slice(0, 5)
  return (
    <Section title="Recently decided" className="text-sm">
      {q.isError ? (
        <p className="text-small text-muted-foreground">Could not load the latest decisions. Nothing was changed.</p>
      ) : q.isPending ? (
        <p className="text-small text-muted-foreground">Loading…</p>
      ) : items.length === 0 ? (
        <p className="text-small text-muted-foreground">Nothing decided yet.</p>
      ) : (
        <ul className="divide-y divide-border" aria-label="Recently decided matches">
          {items.map((m) => (
            <li key={m.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0" data-recent={m.id}>
              <div className="min-w-0 flex-1">
                <p className="font-semibold break-words"><MatchName m={m} withMonth /></p>
                <p className="text-small text-muted-foreground">
                  {decidedVerb(m)} by {actorPhrase(m.decided_by, me)}
                  {m.decided_at && <> · <RelativeTime value={m.decided_at} /></>}
                </p>
              </div>
              {mayUndo(m, me) && (
                <Button size="sm" variant="ghost" className="shrink-0 text-link" disabled={offline}
                  onClick={async () => {
                    try {
                      await undoConfirmation(m)
                      toast({ title: 'Undone: the match is a suggestion again', description: 'It waits under To review; the occurrence is no longer paid by this transaction.' })
                    } catch (e) {
                      toast({ title: 'Not undone', tone: 'error', description: e instanceof Error ? e.message : 'The request failed.' })
                    } finally {
                      void qc.invalidateQueries({ queryKey: matchesKey })
                      void qc.invalidateQueries({ queryKey: ['occurrences'] })
                    }
                  }}>
                  <Undo2 aria-hidden className="size-4" />
                  Undo<span className="sr-only"> this confirmation</span>
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

/**
 * A card that was decided, or is no longer waiting, in the place where it was (ADR-0101, point 12). It has no decision
 * control, so a second press on the same spot hits nothing; Undo sits at the top, away from where Confirm and Reject
 * of the restored card come back. The toast announces the result, so nothing here is a live region.
 */
export function DecidedCard({ matches, decision, offline, current, onFocus, others }: { matches: PaymentMatch[]; decision?: Decision; offline: boolean; current: boolean; onFocus: () => void; others: number }) {
  const uid = useId()
  const box = useRef<HTMLDivElement>(null)
  const me = useSession().data?.user_id
  const qc = useQueryClient()
  const toast = useToast()
  const first = matches[0]!
  const occ = useOccurrence(first.occurrence_id)
  const name = useCommitmentName(occ.data?.commitment_id)
  const [undoing, setUndoing] = useState(false)
  const [refused, setRefused] = useState(false)
  // The button that was pressed is gone: keyboard focus stays on this card.
  // Looked at again a moment later: a closing confirmation dialog (Unmatch) drops the focus after this card is drawn.
  useEffect(() => {
    const take = () => {
      // The app's dialog sends the focus to the main region when its opener is gone.
      const at = document.activeElement
      if (at === document.body || at?.id === 'main') box.current?.querySelector<HTMLElement>('[data-review-card]')?.focus({ preventScroll: true })
    }
    take()
    const later = setTimeout(take, 0)
    return () => clearTimeout(later)
  }, [])
  const saved = decision?.saved
  const word = !decision ? 'No longer waiting' : decision.kind === 'confirmed' ? 'Confirmed' : saved && wasUnmatched(saved) ? 'Unmatched' : 'Rejected'
  const canUndo = !!saved && !decision.replaced && !refused && mayUndo(saved, me)
  const undo = async () => {
    if (undoing || offline) return
    setUndoing(true)
    try {
      await undoConfirmation(saved!)
      toast({ title: 'Undone: the match is a suggestion again', description: 'It waits under To review; the occurrence is no longer paid by this transaction.' })
    } catch (e) {
      if (e instanceof UndoRefused) setRefused(true)
      toast({ title: 'Not undone', tone: 'error', description: e instanceof Error ? e.message : 'The request failed.' })
    } finally {
      setUndoing(false)
      void qc.invalidateQueries({ queryKey: matchesKey })
      void qc.invalidateQueries({ queryKey: ['occurrences'] })
    }
  }
  return (
    <div ref={box} className="flex grow flex-col">
      <ReviewCard labelledBy={uid + '-h'} current={current} onFocus={onFocus} tone="done" attrs={{ 'data-decided': '', 'data-occurrence-id': first.occurrence_id }}>
        <div className="space-y-2 text-small text-muted-foreground">
          <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
            <p id={uid + '-h'} className="min-w-0 text-body font-semibold break-words">
              {word}: {name.data ?? (occ.isError || name.isError ? 'Unnamed commitment' : 'Loading…')}
              {occ.data && <> · due <DateText value={occ.data.due_date} /></>}
            </p>
            {canUndo && (
              <Button size="sm" variant="ghost" className="shrink-0 text-link aria-disabled:opacity-50" disabled={offline} aria-disabled={undoing || undefined} onClick={() => void undo()}>
                <Undo2 aria-hidden className="size-4" />
                {undoing ? 'Undoing…' : 'Undo'}
                <span className="sr-only"> this confirmation</span>
              </Button>
            )}
          </div>
          {matches.map((m) => (
            <p key={m.id} className="break-words">
              {bankWords(m.transaction!, m.bank_text_redacted) ?? 'Bank transaction'}
              {', '}
              <Money amount={m.transaction!.amount.amount} currency={m.transaction!.amount.currency} size="inline" />
            </p>
          ))}
          {!decision && <p>It was decided or changed elsewhere. Nothing was done from this card.</p>}
          {others > 0 && <p>{others === 1 ? 'Another suggestion' : numberWord(others) + ' other suggestions'} for this payment {others === 1 ? 'is' : 'are'} further down the list.</p>}
          <p aria-hidden className="max-lg:hidden">
            <Kbd>J</Kbd> goes to the next card to decide.
          </p>
        </div>
      </ReviewCard>
    </div>
  )
}

/** The three rules of the matches screen (spec v2 6.5, right column). */
export function HowMatchesWork() {
  const rules: [LucideIcon, ReactNode][] = [
    [Sparkles, 'A suggestion is never a payment until you confirm it. Only confirmed matches count as payment.'],
    [Landmark, 'A confirmed match makes the bank transaction the evidence of payment. The bank facts stay as the bank reported them.'],
    [Undo2, 'Undo works while nothing later depends on it. Unmatch and Reject are final.'],
  ]
  return (
    <Section title="How matches become payments" className="text-sm">
      <ul className="space-y-2.5">
        {rules.map(([Icon, text], i) => (
          <li key={i} className="flex gap-2 text-small text-muted-foreground">
            <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-link" />
            <span>{text}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 flex gap-2 text-small text-muted-foreground">
        <BadgeCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-link" />
        <span>
          A payment the bank does not show can be{' '}
          <Link to="/month" className="font-medium text-link underline-offset-4 hover:underline">recorded by hand in the Monthly view</Link>.
        </span>
      </p>
    </Section>
  )
}

/** Keys never fire inside a text field, a dialog, a menu or the notifications. */
const SKIP = 'input:not([type="radio"]), textarea, select, [contenteditable="true"], [role="dialog"], [role="alertdialog"], [data-toast], [role="menu"]'

/**
 * The review queue's keys (spec v2 6.5, AUDIT-ANSWERS 3): J and K move focus between cards; on a card, ↑ and ↓ change
 * its chosen transaction; C and X press the focused card's visible Confirm and Reject buttons (data-key), so a key
 * does exactly what its button does and nothing on a pending or disabled card. Off in text fields and dialogs.
 */
export function useReviewKeys(root: RefObject<HTMLElement | null>, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.repeat) return
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key
      if (!['j', 'k', 'c', 'x', 'ArrowUp', 'ArrowDown'].includes(k)) return
      const target = e.target instanceof HTMLElement ? e.target : null
      if (target?.closest(SKIP)) return
      const box = root.current
      if (!box) return
      const cards = [...box.querySelectorAll<HTMLElement>('[data-review-card]')]
      if (cards.length === 0) return
      // A card's notice sits beside it in the same list item.
      const card = target?.closest<HTMLElement>('[data-review-card]') ?? target?.closest('[role="listitem"]')?.querySelector<HTMLElement>('[data-review-card]') ?? null
      const at = card && box.contains(card) ? cards.indexOf(card) : -1
      if (k === 'j' || k === 'k') {
        e.preventDefault()
        // J and K go to the next card still to decide, past the decided ones.
        const rest = at < 0 ? cards : k === 'j' ? cards.slice(at + 1) : cards.slice(0, at).reverse()
        const next = rest.find((c) => !c.hasAttribute('data-decided'))
        next?.focus()
        next?.scrollIntoView?.({ block: 'nearest' })
        return
      }
      if (at < 0) return
      // A card whose save is out takes no key at all (C-UI-S6-2): its buttons say "Saving…" and nothing else may start.
      if (card!.getAttribute('aria-busy') === 'true') return
      if (k === 'c' || k === 'x') {
        const b = card!.querySelector<HTMLButtonElement>('[data-key="' + k + '"]')
        if (!b || b.disabled || b.getAttribute('aria-disabled') === 'true' || b.getAttribute('aria-expanded') === 'true') return
        e.preventDefault()
        b.click()
        return
      }
      // ↑/↓ on the card itself; a focused radio moves its group on its own.
      if (target !== card) return
      const radios = [...card!.querySelectorAll<HTMLInputElement>('input[type="radio"]')]
      if (radios.length < 2) return
      e.preventDefault()
      const i = Math.max(0, radios.findIndex((r) => r.checked))
      radios[k === 'ArrowDown' ? Math.min(radios.length - 1, i + 1) : Math.max(0, i - 1)]!.click()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [root, enabled])
}

/** The key hints of the header (desktop only): each names a key that a visible button also offers. */
export function KeyHints() {
  return (
    <p className="flex items-center gap-1.5 text-small text-muted-foreground max-lg:hidden">
      <span className="sr-only">Keys: J and K move between cards still to decide, C confirms, X rejects.</span>
      <span aria-hidden className="flex items-center gap-1.5">
        <Kbd>J</Kbd>
        <Kbd>K</Kbd> move <Kbd>C</Kbd> confirm <Kbd>X</Kbd> reject
      </span>
    </p>
  )
}

import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BadgeCheck, Globe, HandCoins, Landmark, Link2, OctagonX, Repeat, Server, Sparkles, TriangleAlert, Undo2, Unlink, Wrench, type LucideIcon } from 'lucide-react'
import { SAVE_PENDING } from '@/components/held-height'
import { Button } from '@/components/ui/button'
import { IconBox, Section } from '@/components/card'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { DateText, TextWithAmounts } from '@/components/formatted'
import { Kbd } from '@/components/kbd'
import { Money } from '@/components/money'
import { RelativeTime } from '@/components/relative-time'
import { StatusBadge } from '@/components/status-badge'
import { STICKY, useToast } from '@/components/toast'
import { apiFetch, ApiError } from '@/lib/api'
import { changedSince, kindOfUnsaved, lostAnswer, mayBeSaved, maybeSavedText, useSave } from '@/lib/saves'
import { useLeaveGuard } from '@/components/leave-guard'
import { holds, useMe, useSession } from '@/lib/auth'
import { formatAmount } from '@/lib/format'
import { useLetterKeys } from '@/lib/letter-keys'
import { isVersionConflict } from '@/lib/optimistic-save'
import { usePagedList } from '@/lib/paged'
import { cn } from '@/lib/utils'
import { bankDataKey } from '@/features/bank-data/api'
import { accountTitle } from '@/features/bank-data/accounts-page'
import type { BankAccountEntry } from '@/features/bank-data/types'
import { recordPayment } from '@/features/month/api'
import { paymentUndo } from '@/features/month/undo'
import { monthLabel } from '@/features/month/month'
import { actorPhrase, wasUnmatched } from './explain'
import { GROUP_MAX, matchAction, matchPath, matchQuery, matchesKey, refreshMatches, rejectGroup, useCommitmentLite, useCommitmentName, useDecidedMatch, useOccurrence } from './api'
import { MatchCard, OFFLINE_NOTE_ID, shortRef, type MatchCardProps } from './match-card'
import { ReplaceManual, replacedIds, useReplaceableRecords } from './replace-manual'
import { ChooseButton } from './choose-sheet'
import { AskedNotes, perhapsOwn, said, useStands, type Asked, type Send } from './asked'
import { canChooseAgain } from './choose'
import type { Decision } from './stable-queue'
import type { MatchTransaction, PaymentMatch, ReviewReason } from './types'
import { REJECT_UNDO_RULE, undoOffer } from './undo'
import { UndoButton } from './undo-button'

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
export function useAccountNames(): ReadonlyMap<string, string> {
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
        // The page's own ground: a decided card steps back in both themes (muted is lighter than a card in the dark one).
        tone === 'done' ? 'flex flex-col bg-background' : 'bg-surface shadow-card',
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
    <span className="@container flex min-w-0 flex-1 flex-wrap items-start gap-3">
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
      <Money amount={t.amount.amount} currency={t.amount.currency} wrapCode fit className="ml-auto max-w-full shrink-0 font-semibold" />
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
  send: Send
  /** Decisions sent from this card's place that are out or unanswered (asked.tsx). */
  asked: readonly Asked[]
  onDismissAsked: (id: string) => void
}

/**
 * The suggestions for one occurrence (spec v2 6.5): the commitment, its due date and amount, and every bank transaction
 * that could pay it. Several are a radio group, so the person chooses the one that is the payment; the chosen one's
 * reason, notes and actions follow. Nothing changes until the server confirms a decision.
 */
export function OccurrenceCard({ matches, kept, offline, onSaved, onHold, current, onFocus, elsewhere = 0, onRejected, onAnswered, send, asked, onDismissAsked }: GroupProps) {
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
  // The "Reject both" form is saying what became of its request.
  const [formSays, setFormSays] = useState(false)
  // Also a try of a card that was built again since: nothing else is decided here until it has its answer.
  const inert = busy || rejecting || asked.some((a) => a.out)
  const selected = matches.find((m) => m.id === chosen) ?? first
  const n = matches.length
  // A competitor that arrives with a later page must not push this card's buttons down: its chip then takes no room.
  const [competed] = useState(n + elsewhere > 1)
  const toSay = formSays ? [] : asked.filter((a) => a.out || !a.read)
  // The matches of one "Reject both" are said together, above; anything else about the chosen one, under its actions.
  const together = toSay.filter((a) => a.group && toSay.some((b) => b !== a && b.group === a.group))
  const beside = toSay.filter((a) => together.includes(a) || a.match.id !== selected.id)
  // A form that had the focus is gone with the transaction that left: the card takes it.
  useEffect(() => {
    if (asked.length === 0 || (document.activeElement && document.activeElement !== document.body)) return
    document.getElementById(uid + '-h')?.closest<HTMLElement>('[data-review-card]')?.focus({ preventScroll: true })
  }, [n, asked.length, uid])
  const name = commitment.data?.name ?? (occ.isError || commitment.isError ? 'Unnamed commitment' : 'Loading commitment…')
  return (
    <ReviewCard labelledBy={uid + '-h'} current={current} onFocus={onFocus} busy={inert} attrs={{ 'data-occurrence-id': first.occurrence_id }}>
      <div className="flex min-w-0 items-start gap-3">
        <IconBox icon={kindIcon(commitment.data?.kind)} size="md" className="max-sm:hidden" />
        <div className="min-w-0 flex-1 space-y-3">
          <header className="@container flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
            <p className="min-w-0 text-heading font-semibold break-words">
              <span id={uid + '-h'}>{name}</span>
              {occ.data && (
                <span>
                  {' · due '}
                  <DateText value={occ.data.due_date} />
                  {' · '}
                  <Money amount={occ.data.amount.amount} currency={occ.data.amount.currency} size="inline" fit />
                </span>
              )}
            </p>
            {n + elsewhere > 1 && (
              <span data-chip className={cn('inline-flex h-6 shrink-0 items-center gap-1 rounded-chip bg-status-stale-bg px-2 text-label font-semibold text-status-stale', competed ? '-my-0.5' : 'absolute -top-3 right-4')}>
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
          {/* Said here too, so that another transaction is not confirmed without knowing of it. */}
          {/* "Reject both" says in its own form what became of its request. */}
          {beside.length > 0 && <AskedNotes list={beside} named onDismiss={onDismissAsked} />}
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
            locked={rejecting || asked.some((a) => a.out)}
            send={send}
            asked={asked.find((a) => a.match.id === selected.id)}
            askedSaid={formSays || together.some((a) => a.match.id === selected.id)}
            onDismissAsked={onDismissAsked}
            confirmLabel={n > 1 ? 'Confirm selected' : 'Confirm'}
            hideReject={n > 1}
            extraActions={n > 1 ? <RejectAll matches={matches} kept={kept} name={commitment.data?.name} month={occ.data?.month} offline={offline} busy={busy || (!rejecting && asked.some((a) => a.out))} send={send} asked={asked} onSaying={setFormSays} onPending={setRejecting} onSaved={onSaved} onAnswered={onAnswered} onRejected={onRejected} /> : undefined}
          />
        </div>
      </div>
    </ReviewCard>
  )
}

/**
 * "Reject both": none of the competing transactions is the payment. One request rejects them as one decision, all or
 * none (ADR-0045, second amendment), after a short form that can take a reason, and one Undo brings them all back.
 */
function RejectAll({ matches: all, kept, name, month, offline, busy, onPending, onSaying, onRejected, onSaved, onAnswered, send, asked }: Pick<GroupProps, 'matches' | 'kept' | 'offline' | 'onRejected' | 'onSaved' | 'onAnswered' | 'send' | 'asked'> & { name?: string; month?: string; busy?: boolean; onPending?: (pending: boolean) => void; onSaying: (saying: boolean) => void }) {
  const lost = asked.filter((a) => a.lost && !a.out)
  const letters = useLetterKeys()
  // A match held on the page after a failed save may have changed elsewhere: it is settled on its own, never rejected here (C-UI-S6-2).
  const waiting = all.filter((m) => !kept.has(m.id))
  const matches = waiting.slice(0, GROUP_MAX)
  const qc = useQueryClient()
  const toast = useToast()
  const me = useSession().data?.user_id
  const uid = useId()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const n = matches.length
  const label = n === 1 ? 'Reject the other' : n === 2 ? 'Reject both' : n < waiting.length ? 'Reject the first ' + n : 'Reject all ' + n
  const where = [name ?? 'this commitment', month ? monthLabel(month) : ''].filter(Boolean).join(', ')
  // What was shown at the press: a save that waits for the network runs the latest render's function, with these.
  interface Press { matches: PaymentMatch[]; why?: string; name?: string; month?: string; where: string }
  const run = useSave<PaymentMatch[], Press>({
    what: 'The rejection',
    mutationFn: async ({ matches, why }) => {
      const n = matches.length
      return send(matches, 'reject', async () => {
        if (n > 1) {
          const saved = await rejectGroup(matches.map(({ id, version }) => ({ id, version })), why)
          onRejected?.(saved)
          return saved
        }
        const one = matches[0]!
        const saved = await matchAction(one.id, { action: 'reject', version: one.version, reason: why })
        onAnswered?.(saved, 'reject', one)
        return [saved]
      })
    },
    onSuccess: (saved, { matches, name, month, where }) => {
      setOpen(false)
      if (matches.length === 1) return onSaved(saved[0]!, 'reject', matches[0]!, { name, month })
      toast({ title: 'Rejected ' + saved.length + ' suggestions for ' + where, description: 'They will not be suggested again. You can still choose one yourself.', undoNote: REJECT_UNDO_RULE, ...undoOffer(saved[0]!, qc, toast, undefined, where) })
    },
    onError: (e, { where }) => {
      // One of them changed elsewhere, so the server rejected none. The list loads again and may leave this form without
      // its reason to be there: the notification says it, and stays until it is dismissed.
      if (!(e instanceof ApiError) || e.status !== 409) return
      const card = opener.current?.closest<HTMLElement>('[data-review-card]')
      setOpen(false)
      setReason('')
      // After a try that got no answer, the refusal says nothing about that one (ADR-0116, point 7).
      const current = e.reconciliation?.current as PaymentMatch | undefined
      const perhaps = perhapsOwn(current?.state ? current : undefined, 'reject', me) ? ', perhaps by it' : ''
      if (asked.some((a) => a.lost)) toast({ title: 'Check: ' + where, tone: 'info', duration: STICKY, description: 'Your first try was not confirmed as saved, and these suggestions changed since' + perhaps + '. Check what the list shows before you decide.' })
      else toast({ title: 'Not rejected: ' + where, tone: 'error', duration: STICKY, description: 'One of these suggestions changed elsewhere, so none was rejected. The list has been loaded again: look at it before you decide.' })
      card?.focus({ preventScroll: true })
    },
    onSettled: () => void refreshMatches(qc),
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
  const failed = run.error instanceof ApiError && run.error.status === 409 ? null : run.error
  // Rejected ones leave the list and their card says it (DecidedCard); until then this form does.
  const saying = open && (run.isPending || !!failed)
  useEffect(() => onSaying(saying), [saying, onSaying])
  useEffect(() => () => onSaying(false), [onSaying])
  const leaveDialog = useLeaveGuard(open && (reason.trim() !== '' || run.isPending || (!!failed && mayBeSaved(failed))), () => kindOfUnsaved([run.tracked]), run.tracked.drop)
  return (
    <>
      <Button ref={opener} size="sm" variant="outline" className="h-auto min-h-8 whitespace-normal py-1 text-left aria-disabled:cursor-not-allowed aria-disabled:opacity-50" data-key={letters ? 'x' : undefined} aria-keyshortcuts={letters ? 'X' : undefined} aria-expanded={open} aria-controls={open ? uid : undefined}
        aria-disabled={busy || undefined} disabled={!!offline || matches.length === 0} aria-describedby={offline ? OFFLINE_NOTE_ID : undefined} onClick={(e) => { if (busy || e.detail > 1) return; if (open) close(); else { run.reset(); setOpen(true) } }}>
        {label}…
        {letters && <span aria-hidden className="max-lg:hidden"><Kbd>X</Kbd></span>}
      </Button>
      {open && (
        <form id={uid} noValidate aria-label={label} className="order-last basis-full space-y-2 rounded-xl border border-border-control p-3"
          onKeyDown={(e) => { if (e.key === 'Escape' && !run.isPending) { e.stopPropagation(); close() } }}
          onSubmit={(e) => { e.preventDefault(); if (run.isPending || offline || busy || matches.length === 0) return; onSaying(true); run.mutate({ matches, why: reason.trim() || undefined, name, month, where }) }}>
          <p className="text-muted-foreground">None of these transactions is the payment for {where}. Automatic matching will not suggest them again. {REJECT_UNDO_RULE}</p>
          <label className="grid min-w-0 gap-1">
            Reason (optional)
            <input ref={field} maxLength={500} autoComplete="off" readOnly={run.isPending} value={reason} onChange={(e) => setReason(e.target.value)}
              className="h-auto min-h-9 w-full min-w-0 rounded-md border border-border-control bg-surface px-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50" aria-disabled={run.isPending || busy || undefined}>{run.isPending ? 'Saving…' : label + ' now'}</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => { if (!run.isPending) close() }}>Cancel</Button>
            {run.isPending && <span role="status" {...SAVE_PENDING}><StatusBadge status="pending" label="Not confirmed yet" /></span>}
          </div>
          {failed && (
            <div role="alert" className="space-y-1 text-small">
              {lost.length > 0 ? (
                <>
                  {!mayBeSaved(failed) && <p>{failed.message.replace(/[.\s]+$/, '')}. This try was refused.</p>}
                  <AskedNotes list={lost} first={!mayBeSaved(failed)} named={lost.length > 1} plain />
                </>
              ) : (
                <p>
                  <StatusBadge status="save_failed" label={mayBeSaved(failed) ? 'Not confirmed' : 'Not saved'} /> {mayBeSaved(failed) ? maybeSavedText(failed.message) : `${failed.message} Nothing was saved: ${n === 1 ? 'it was not rejected' : 'none was rejected'}.`}
                </p>
              )}
            </div>
          )}
        </form>
      )}
      {leaveDialog}
    </>
  )
}

/** What the card of a match that needs review is called, by what the bank did (ADR-0128). */
const LOST_TITLE: Record<ReviewReason, string> = {
  pending_dropped: 'the bank dropped the pending payment',
  amount_changed: 'the bank booked another amount',
  already_paid: 'a dropped payment came back, and this is paid already',
  transaction_not_usable: 'confirmed match lost its bank transaction',
}

/**
 * A confirmed match that needs a person (needs_review, spec v2 6.5 F2, ADR-0128). It comes first in the queue, in the
 * error tone, with what the bank did in words and the ways out that answer it: for one the bank no longer reports, look at
 * the transaction, Unmatch (no Undo, confirmed first), or keep the occurrence paid with a manual record (the Monthly
 * view's record-payment path, with Undo); for another amount, accept or correct it; for one that is paid already, say
 * whether it is that payment or a second one.
 */
export function LostMatchCard({ match: m, offline, current, onFocus, onDecided, onUnanswered }: { match: PaymentMatch; offline: boolean; current: boolean; onFocus: () => void; onDecided?: (saved: PaymentMatch) => void; /** An Unmatch from this card got no answer: the card that may replace it says so. */ onUnanswered?: () => void }) {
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
  const invalidate = () => void refreshMatches(qc)
  const keep = useMutation({
    meta: { what: 'The recorded payment' },
    mutationFn: (version: number) => recordPayment(m.occurrence_id, { amount: m.amount.amount, currency: m.amount.currency, paid_on: when }, version),
    onSuccess: (saved) => {
      toast({
        // One line in the title (C-UI-S6-3); what was recorded goes in the description.
        title: 'Payment recorded',
        description: <>{where} paid <TextWithAmounts text={amountText(m.amount)} /> on <span className="whitespace-nowrap">{when}</span>. Your manual record counts as the payment.</>,
        undo: paymentUndo(saved, invalidate, toast),
      })
    },
    // A conflict means the occurrence moved on (perhaps a record already exists): the lock lifts when it reloads, and
    // the card says nothing was recorded (no "Recorded…" line: that follows a success only). Any other failure brings
    // Keep back at once: the server refuses a second record on a version that has one.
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
  const why = m.review_reason ?? 'transaction_not_usable'
  const gone = why === 'pending_dropped' || why === 'transaction_not_usable'
  const records = useReplaceableRecords(m, why === 'already_paid' && write && manual)
  /** Confirming it again: the booked amount is right, or both were paid. */
  const again = useSave<PaymentMatch, boolean>({
    what: 'The confirmation of a payment match',
    mutationFn: (allowOverpayment) => matchAction(m.id, { action: 'confirm', version: m.version, allowOverpayment }),
    onSuccess: async (saved) => {
      onDecided?.(saved)
      await refreshMatches(qc)
      toast({ title: 'Payment confirmed', description: where + ': ' + amountText(saved.amount) + ' of it counts as payment.' })
    },
    onError: invalidate,
  })
  /** Confirming takes the amount that counts now, never the booked one: the button says which. */
  const keepLabel = 'Keep ' + amountText(m.amount)
  const overpaid = again.error instanceof ApiError && again.error.code === 'occurrence_overpaid'
  const busy = again.isPending
  const confirmAgain = (label: string, both: boolean) => (
    <Button size="sm" variant={why === 'already_paid' ? 'outline' : 'default'} className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50" disabled={offline} aria-disabled={busy || undefined} aria-describedby={offline ? OFFLINE_NOTE_ID : undefined} onClick={() => { if (!busy) again.mutate(both) }}>
      {busy ? 'Saving…' : <TextWithAmounts text={label} />}
    </Button>
  )
  const payment = (
    <>
      {what ? <span className="font-medium text-foreground">{what}</span> : 'this payment'} (<Money amount={t.amount.amount} currency={t.amount.currency} size="inline" fit />, <DateText value={when} />)
    </>
  )
  return (
    <ReviewCard labelledBy={uid + '-h'} current={current} onFocus={onFocus} tone="error" attrs={{ 'data-match-id': m.id, 'data-state': m.state, 'data-needs-review': '', 'data-review-reason': why }}>
      <div className="flex min-w-0 items-start gap-3">
        <IconBox icon={Unlink} size="md" className="bg-status-error-bg text-status-error max-sm:hidden" />
        <div className="min-w-0 flex-1 space-y-3">
          <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
            <h2 id={uid + '-h'} className="min-w-0 text-heading font-semibold break-words">{label} · {LOST_TITLE[why]}</h2>
            <span data-chip className="inline-flex h-6 shrink-0 items-center gap-1 rounded-chip bg-status-error-bg px-2 text-label font-semibold text-status-error">
              <OctagonX aria-hidden className="size-3.5" />
              Needs review
            </span>
          </header>
          <p className="text-small text-muted-foreground">
            {why === 'amount_changed' ? (
              <>
                You confirmed {what ? <span className="font-medium text-foreground">{what}</span> : 'this payment'} while it was pending. The bank booked <Money amount={t.amount.amount.replace(/^-/, '')} currency={t.amount.currency} size="inline" fit /> on <DateText value={when} />, not the amount it was pending with. <Money amount={m.amount.amount} currency={m.amount.currency} size="inline" fit /> of it counts for {name.data ?? 'this commitment'} now.
              </>
            ) : why === 'already_paid' ? (
              <>
                The bank dropped {payment} and now reports it again. Meanwhile {manual ? 'you recorded the payment by hand' : 'another payment was confirmed'}, so this one does not count: nothing is paid twice until you say so.
              </>
            ) : (
              <>
                {why === 'pending_dropped' ? 'The bank never booked ' : 'The bank no longer reports '}{payment}
                {why === 'pending_dropped' ? ' and no longer reports it' : t.superseded_by ? ', it was replaced by another transaction' : ''}.{' '}
                {!!m.suggested_instead?.length && 'The booked payment may have come as a new entry: Ledger suggests ' + (m.suggested_instead.length === 1 ? 'one' : m.suggested_instead.length) + ' for the same due date. '}
              </>
            )}
            {!gone ? null : m.counts_as_evidence
              ? label + ' shows as paid because of this match.'
              : manual && paid
                ? 'This match no longer counts as payment; your manual record of the payment does.'
                : manual
                  ? 'This match no longer counts as payment. Your manual record counts toward ' + (name.data ?? 'the commitment') + ', but it is not fully paid.'
                  : 'This match no longer counts as payment, so ' + (name.data ?? 'the commitment') + ' is not paid by it and may show as unpaid or overdue.'}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {why === 'amount_changed' && write && confirmAgain(keepLabel, overpaid)}
            {why === 'amount_changed' && write && (
              <Button asChild size="sm" variant="outline">
                <Link to="/matches" search={{ occurrence: m.occurrence_id, view: 'confirmed' }}>Correct the amount</Link>
              </Button>
            )}
            {why === 'already_paid' && write && records.length > 0 && (
              <ReplaceManual match={m} records={records} offline={offline} offlineNoteId={OFFLINE_NOTE_ID} primary onSaved={(saved, replaced) => {
                onDecided?.(saved)
                toast({ title: 'Payment confirmed', description: where + ' is paid by the bank payment. Your ' + (replaced.length === 1 ? 'record of it is' : 'records of it are') + ' kept in history.' })
              }} />
            )}
            {why === 'already_paid' && write && confirmAgain('Both were paid', true)}
            {why === 'pending_dropped' && !!m.suggested_instead?.length && (
              <Button asChild size="sm">
                <Link to="/matches" search={{ occurrence: m.occurrence_id }}>See what is suggested</Link>
              </Button>
            )}
            {gone && write && holds(grants, 'connections:read') && (
              <ChooseButton when={!paid && !!occ.data && !occ.data.cancelled_at} start={{ occurrenceId: m.occurrence_id }} offline={offline} describedBy={OFFLINE_NOTE_ID}>
                Choose the payment…
              </ChooseButton>
            )}
            {holds(grants, 'connections:read') && (
              <Button asChild size="sm" variant="outline">
                <Link to="/transactions/$id" params={{ id: t.id }}>Open transaction</Link>
              </Button>
            )}
            <Button size="sm" variant="outline" className="text-status-error" disabled={offline} aria-describedby={offline ? OFFLINE_NOTE_ID : undefined} onClick={() => setUnmatching(true)}>
              {gone ? 'Unmatch…' : 'Not for this…'}
            </Button>
            {gone && canKeep && (keep.isPending || settled) && (
              <Button size="sm" variant="ghost" className="text-link aria-disabled:cursor-not-allowed aria-disabled:opacity-50" disabled={offline} aria-disabled={keep.isPending || undefined} aria-describedby={offline ? OFFLINE_NOTE_ID : undefined}
                onClick={press}>
                {keep.isPending ? 'Saving…' : 'Keep, it was paid'}
              </Button>
            )}
            {keep.isPending && <span role="status" {...SAVE_PENDING}><StatusBadge status="pending" label="Not confirmed yet" /></span>}
            {canKeep && keep.isSuccess && !settled && <span role="status" {...SAVE_PENDING} className="text-small text-muted-foreground">Recorded. Loading the occurrence again…</span>}
          </div>
          {again.isError && (
            <p role="alert" className="text-small">
              <StatusBadge status="save_failed" label={mayBeSaved(again.error) ? 'Not confirmed' : 'Not saved'} />{' '}
              {mayBeSaved(again.error)
                ? maybeSavedText(again.error.message, 'It may be confirmed: check the match before you try again.')
                : overpaid
                  ? <>It is more than what is due. If that is right, press “<TextWithAmounts text={keepLabel} />” again and it counts in full; else correct the amount.</>
                  : isVersionConflict(again.error)
                    ? 'Not saved: this match changed elsewhere. Look at what it says now, then press again.'
                    : again.error.message + ' Nothing was saved.'}
            </p>
          )}
          {why === 'pending_dropped' && canKeep && settled && (
            <p className="text-small text-muted-foreground" data-testid="keep-note">
              Keep records a payment of <Money amount={m.amount.amount} currency={m.amount.currency} size="inline" fit /> on <DateText value={when} /> by hand. Your record then counts as the payment, in place of the bank’s.
            </p>
          )}
          {gone && write && manual && !paid && !m.counts_as_evidence && occ.data && !occ.data.cancelled_at && (
            <p className="text-small text-muted-foreground" data-testid="keep-partial">
              This occurrence already has a manual record of a payment, so Keep is not offered: it would add the full amount on top. Change that record in the{' '}
              <Link to="/month" search={{ month: occ.data.month }} className="font-medium text-link underline-offset-4 hover:underline">Monthly view</Link>.
            </p>
          )}
          {keep.isError && (
            <p role="alert" className="text-small">
              <StatusBadge status="save_failed" label={mayBeSaved(keep.error) ? 'Not confirmed' : 'Not saved'} /> {mayBeSaved(keep.error)
                ? maybeSavedText(keep.error.message, 'The payment may be recorded: check the occurrence before you try again.')
                : `${isVersionConflict(keep.error) ? 'The occurrence changed since it loaded (a payment may already be recorded).' : keep.error.message} Nothing was recorded.`}
            </p>
          )}
        </div>
      </div>
      <ConfirmDialog
        open={unmatching}
        onOpenChange={setUnmatching}
        title={'Unmatch ' + (name.data ?? 'this match') + '?'}
        description={
          (gone ? 'The match was wrong or the payment is gone. ' : 'This payment was for something else. ') + 'The occurrence is no longer paid by this transaction, and automatic matching will not suggest the pair again. There is no Undo.' +
          (canChooseAgain(t) ? ' You can still match it yourself in the Closed list.' : '') +
          (replacedIds(m).length > 0 ? ' The manual records it replaced count again.' : '')
        }
        confirmLabel="Unmatch now"
        check="It is not known whether this was unmatched: check the match and its occurrence before you try again."
        version={m.version}
        standing={async () => {
          const now = await apiFetch<PaymentMatch>(matchPath(m.id))
          invalidate()
          if (wasUnmatched(now)) return { done: 'This match is already unmatched.' }
          return { version: now.version, changed: changedSince('Not unmatched', 'this match', 'It is still ' + now.state + '. Check it before you try again.') }
        }}
        onConfirm={async () => {
          try {
            const saved = await matchAction(m.id, { action: 'unmatch', version: m.version })
            onDecided?.(saved)
          } catch (e) {
            if (lostAnswer(e)) onUnanswered?.()
            throw e
          } finally {
            invalidate()
          }
          toast({ title: 'Unmatched: ' + where, description: 'There is no Undo. If it was paid by another payment, choose that one or record it in the Monthly view.' })
        }}
      />
    </ReviewCard>
  )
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
 * The last decisions on any match (spec v2 6.5, right column): who decided and when, newest first, with Undo where the
 * server says it would take the decision back. Opened for one occurrence (from the Monthly view), it lists that
 * occurrence's decisions only, as the rest of the page does.
 */
export function RecentlyDecided({ offline, occurrence }: { offline: boolean; occurrence?: string }) {
  const me = useSession().data?.user_id
  const q = usePagedList<PaymentMatch>([...matchesKey, 'recent'], '/api/v1/payment-matches', { state: ['confirmed', 'rejected', 'reversed'], order: '-updated_at', limit: '5', occurrence_id: occurrence })
  const items = (q.data ?? []).slice(0, 5)
  return (
    <Section title="Recently decided" className="text-sm">
      {q.isError ? (
        <p className="text-small text-muted-foreground">Could not load the latest decisions.</p>
      ) : q.isPending ? (
        <p className="text-small text-muted-foreground">Loading…</p>
      ) : items.length === 0 ? (
        <p className="text-small text-muted-foreground">Nothing decided yet.</p>
      ) : (
        <ul className="divide-y divide-border" aria-label="Recently decided matches">
          {items.map((m) => (
            // Undo goes under the words when there is no room beside them (large text).
            <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 first:pt-0 last:pb-0" data-recent={m.id}>
              <div className="min-w-0 flex-1 basis-32">
                <p className="font-semibold break-words"><MatchName m={m} withMonth /></p>
                {/* Two decisions on one occurrence (Reject both) read alike; the bank's words tell them apart. */}
                {m.transaction && items.some((o) => o.id !== m.id && o.occurrence_id === m.occurrence_id) && (
                  <p className="text-small break-words text-muted-foreground">{bankWords(m.transaction, m.bank_text_redacted) ?? 'Bank transaction'}</p>
                )}
                <p className="text-small text-muted-foreground">
                  {decidedVerb(m)} by {actorPhrase(m.decided_by, me)}
                  {m.decided_at && <> · <RelativeTime value={m.decided_at} /></>}
                </p>
              </div>
              <UndoButton m={m} offline={offline} />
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
export function DecidedCard({ matches, decision, offline, current, onFocus, others, left = 0, more = false, unanswered, asked = [] }: { matches: PaymentMatch[]; decision?: Decision; offline: boolean; current: boolean; onFocus: () => void; others: number; /** Open cards further down the list, and whether the server has more of them. */ left?: number; more?: boolean; /** An Unmatch of it was sent from this view and got no answer. */ unanswered?: boolean; asked?: readonly Asked[] }) {
  const uid = useId()
  const box = useRef<HTMLDivElement>(null)
  const letters = useLetterKeys()
  const first = matches[0]!
  const occ = useOccurrence(first.occurrence_id)
  const name = useCommitmentName(occ.data?.commitment_id)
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
  // The card that left the queue may have left by the person's own Unmatch: only the match itself says what stands.
  const after = useQuery({ ...matchQuery(first.id), enabled: !decision && !!unanswered, staleTime: 0 })
  const unmatched = !!after.data && wasUnmatched(after.data)
  const tried = asked[0]
  const stands = useStands(tried?.match.id ?? '', !!tried && !tried.out)
  const me = useSession().data?.user_id
  const open = asked.some((a) => a.out) ? 'Not confirmed yet' : tried ? said(tried, stands, me).label : null
  const unread = asked.filter((a) => a.out || !a.read)
  const word = !decision ? (unmatched ? 'Unmatched' : (open ?? 'No longer waiting')) : decision.kind === 'confirmed' ? 'Confirmed' : saved && wasUnmatched(saved) ? 'Unmatched' : 'Rejected'
  // "This is the payment I recorded" has its Undo in the notice above the card.
  const now = useDecidedMatch(decision?.replaced ? undefined : saved)
  return (
    <div ref={box} className="flex grow flex-col">
      <ReviewCard labelledBy={uid + '-h'} current={current} onFocus={onFocus} tone="done" attrs={{ 'data-decided': '', 'data-occurrence-id': first.occurrence_id }}>
        <div className="space-y-2 text-small text-muted-foreground">
          <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
            <p id={uid + '-h'} className="min-w-0 text-body font-semibold break-words">
              {word}: {name.data ?? (occ.isError || name.isError ? 'Unnamed commitment' : 'Loading…')}
              {occ.data && <> · due <DateText value={occ.data.due_date} /></>}
            </p>
            {now && <UndoButton m={now} offline={offline} describedBy={OFFLINE_NOTE_ID} />}
          </div>
          {matches.map((m) => (
            <p key={m.id} className="break-words">
              {bankWords(m.transaction!, m.bank_text_redacted) ?? 'Bank transaction'}
              {', '}
              <Money amount={m.transaction!.amount.amount} currency={m.transaction!.amount.currency} size="inline" fit />
            </p>
          ))}
          {!decision && !unanswered && asked.length === 0 && <p>It was decided or changed elsewhere. Nothing was done from this card.</p>}
          {unread.length > 0 && <AskedNotes list={unread} named={matches.length > 1} />}
          {!decision && unanswered && (
            <p role="status">
              {unmatched
                ? 'Your Unmatch got no answer. The match is unmatched now, perhaps by it.'
                : after.data
                  ? 'Your Unmatch got no answer. The match changed since: it is ' + after.data.state + ' now. Check it and its occurrence.'
                  : 'Your Unmatch got no answer, so it may be unmatched: check the match and its occurrence.'}
            </p>
          )}
          {others > 0 && <p>{others === 1 ? 'Another suggestion' : numberWord(others) + ' other suggestions'} for this payment {others === 1 ? 'is' : 'are'} further down the list.</p>}
        </div>
        {/* At the foot, where the finger or pointer just was: plain text, so a second press there reaches nothing. */}
        {left > 0 && (
          <p data-testid="cards-left" className="mt-auto pt-2 text-small text-muted-foreground">
            {left}{more ? ' or more' : ''} {left === 1 && !more ? 'card' : 'cards'} left to review below.
            {letters && (
              <span aria-hidden className="max-lg:hidden">
                {' '}
                <Kbd>J</Kbd> goes to the next one.
              </span>
            )}
          </p>
        )}
      </ReviewCard>
    </div>
  )
}

/** The three rules of the matches screen (spec v2 6.5, right column). */
export function HowMatchesWork() {
  const rules: [LucideIcon, ReactNode][] = [
    [Sparkles, 'A suggestion is never a payment until you confirm it. Only confirmed matches count as payment.'],
    [Landmark, 'A confirmed match makes the bank transaction the evidence of payment. The bank facts stay as the bank reported them.'],
    [Undo2, 'You can undo your latest confirmation or rejection until you decide another match or something else changes its occurrence. Unmatch and Reverse have no Undo.'],
    [Link2, 'What was rejected or unmatched is not suggested again, but while the bank reports it you can still choose the payment yourself: “Match it after all…” in the Closed list, or “Choose the payment…” from an occurrence.'],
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

/** Room a card needs besides its height: its own scroll margin (1 rem) at both ends, at 200 % text. */
const TOO_TALL = 64

/**
 * The review queue's keys (spec v2 6.5, AUDIT-ANSWERS 3): J and K move focus between cards; on a card, ↑ and ↓ change
 * its chosen transaction; C and X press the focused card's visible Confirm and Reject buttons (data-key), so a key
 * does exactly what its button does and nothing on a pending or disabled card. Off in text fields and dialogs. The
 * switch in the list of shortcuts turns the letters off, not the arrows.
 */
export function useReviewKeys(root: RefObject<HTMLElement | null>, enabled: boolean) {
  const letters = useLetterKeys()
  useEffect(() => {
    if (!enabled) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.repeat) return
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key
      if (!['j', 'k', 'c', 'x', 'ArrowUp', 'ArrowDown'].includes(k) || (!letters && k.length === 1)) return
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
        next?.focus({ preventScroll: true })
        // A card taller than the window starts at its top: C must never confirm a commitment whose name is off the screen.
        next?.scrollIntoView?.({ block: next.offsetHeight > window.innerHeight - TOO_TALL ? 'start' : 'nearest' })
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
  }, [root, enabled, letters])
}

/** The key hints of the header (desktop only): each names a key that a visible button also offers. */
export function KeyHints() {
  if (!useLetterKeys()) return null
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

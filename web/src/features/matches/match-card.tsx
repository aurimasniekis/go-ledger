import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { MerchantDisclosure } from '@/features/merchants/transaction-merchant'
import { AmountInput } from '@/components/amount-input'
import { OrganiseDisclosure } from '@/features/organisation/organise-panel'
import { useQueryClient } from '@tanstack/react-query'
import { SAVE_PENDING } from '@/components/held-height'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/status-badge'
import { Amount, DateText, TextWithAmounts } from '@/components/formatted'
import { ApiError } from '@/lib/api'
import { spokenAmount } from '@/lib/format'
import { isVersionConflict, useOptimisticSave } from '@/lib/optimistic-save'
import { kindOfUnsaved, lostAnswer, mayBeSaved, maybeSavedText } from '@/lib/saves'
import { useLeaveGuard } from '@/components/leave-guard'
import { useFocusRestore } from '@/lib/focus'
import { useLetterKeys } from '@/lib/letter-keys'
import { cn } from '@/lib/utils'
import { ProvenanceMarker } from '@/features/month/provenance'
import { useManualPayments } from '@/features/month/api'
import { isZeroAmount, monthLabel, utcStamp } from '@/features/month/month'
import { useSession } from '@/lib/auth'
import { Bot, Ellipsis, KeyRound, ListFilter } from 'lucide-react'
import { Kbd } from '@/components/kbd'
import { AMBIGUITY_CODES, actorPhrase, decisionLine, deciderMarker, byTheBank, historyVerb, namesAmount, originLine, plainReason, wasUnmatched } from './explain'
import { matchAction, matchesKey, refreshMatches, useCommitmentName, useOccurrence, type ActionInput } from './api'
import type { ManualPayment } from '@/features/month/types'
import { ReplaceManual, replacedIds, useReplaceableRecords } from './replace-manual'
import { AskedNotes, changedSinceSent, perhapsOwn, said, useStands, type Asked, type Send } from './asked'
import type { MatchAction, MatchState, PaymentMatch } from './types'
import { awaitsBooking, canChooseAgain } from './choose'
import { REJECT_UNDO_RULE } from './undo'

/** What Unmatch says about the manual records a match replaced (ADR-0049). A record deleted while replaced stays deleted, so it does not come back (X5j). */
function unmatchRecordsCopy(live: number, deleted: number, held: boolean, check: 'checking' | 'failed' | null): string {
  if (check === 'checking') return ' Whether your manual records of this payment still exist is being checked.'
  if (check === 'failed') return ' Your manual records of this payment could not be checked, so this does not say whether they come back.'
  const parts: string[] = []
  if (live > 0) parts.push(held
    ? `Your manual ${live === 1 ? 'record of this payment already counts' : 'records of this payment already count'} again, because the bank no longer reports the payment. Unmatching keeps ${live === 1 ? 'it' : 'them'} counting.`
    : `Your manual ${live === 1 ? 'record' : 'records'} of this payment ${live === 1 ? 'comes' : 'come'} back and ${live === 1 ? 'counts' : 'count'} again.`)
  if (deleted > 0) parts.push(deleted === 1
    ? 'A manual record of this payment was deleted while it was replaced, so it does not come back.'
    : `${deleted} manual records of this payment were deleted while they were replaced, so they do not come back.`)
  return parts.map((p) => ` ${p}`).join('')
}

/** What Reverse says about the manual records a match replaced. While their list is not settled, it does not say a record counts (X5k). */
function reverseRecordsCopy(live: number, held: boolean, check: 'checking' | 'failed' | null): string {
  if (check === 'checking') return ' Whether your manual records of this payment still exist is being checked.'
  if (check === 'failed') return ' Your manual records of this payment could not be checked, so this does not say whether they count again.'
  if (live === 0) return ''
  if (held) return ` Your manual ${live === 1 ? 'record of this payment counts' : 'records of this payment count'} again right now. Reversing keeps ${live === 1 ? 'it' : 'them'} replaced: ${live === 1 ? 'it stops' : 'they stop'} counting and nothing stands in for the payment.`
  return ' Your manual record of this payment stays replaced (it was that payment); you can record a new payment in the monthly view.'
}

/** Said on the Unmatch question only of a payment that can be chosen again. */
const CHOOSE_AFTER_UNMATCH = ' You can still match it yourself, with “Match it after all…” in the Closed list.'

/** What a person may do with a match in each state (ADR-0035 point 5). A decision is taken back where it is listed or was made (undo.ts), not from this card. */
export function actionsFor(state: MatchState): MatchAction[] {
  if (state === 'suggested') return ['confirm', 'reject', 'correct']
  if (state === 'confirmed') return ['correct', 'unmatch', 'reverse']
  return []
}

const VERB: Record<MatchAction, { button: string; submit: string; busy: string; done: string }> = {
  confirm: { button: 'Confirm', submit: 'Confirm', busy: 'Saving…', done: 'Match confirmed' },
  reject: { button: 'Reject', submit: 'Reject now', busy: 'Saving…', done: 'Suggestion rejected' },
  unmatch: { button: 'Unmatch…', submit: 'Unmatch now', busy: 'Unmatching…', done: 'Match removed' },
  correct: { button: 'Correct amount', submit: 'Save correction', busy: 'Saving…', done: 'Amount corrected' },
  reverse: { button: 'Reverse (payment bounced)', submit: 'Reverse now', busy: 'Reversing…', done: 'Match reversed' },
  unconfirm: { button: 'Undo confirmation', submit: 'Undo confirmation', busy: 'Undoing…', done: 'Confirmation undone' },
  unreject: { button: 'Undo rejection', submit: 'Undo rejection', busy: 'Undoing…', done: 'Rejection undone' },
}

const EXPLAIN: Partial<Record<MatchAction, string>> = {
  reject: 'This is not the payment for that occurrence. Automatic matching will not suggest it again. ' + REJECT_UNDO_RULE,
  unmatch: 'The match was wrong. The occurrence is no longer paid by this transaction. There is no Undo, and automatic matching will not suggest the pair again.',
  reverse: 'The match was right but the payment was reversed (bounced, refunded or returned). The occurrence reopens; the history of both decisions is kept.',
  correct: 'Change how much of this transaction pays this occurrence. The transaction and the occurrence stay the same.',
}

const REJECT_WITH_REASON = 'Reject with a reason'

export function describeAction(action: MatchAction): string {
  return VERB[action].done
}

/** After a version conflict: the same change on the server's current version, but only while it still makes sense. */
export function rebaseInput(v: ActionInput, conflict: ApiError): ActionInput | undefined {
  const current = conflict.reconciliation?.current as Partial<PaymentMatch> | undefined
  const version = conflict.reconciliation?.current_version ?? current?.version
  if (!version) return undefined
  if (current?.state && !actionsFor(current.state).includes(v.action)) return undefined
  return { ...v, version }
}

/** What a Done notice names: the commitment and month of the occurrence the match pays (D36). */
export interface Subject {
  name?: string
  month?: string
  /** Set when the save was "This is the payment I recorded": the manual records it replaced. */
  replaced?: ManualPayment[]
}

/** "Rent, November 2026": the commitment and the month, with whatever is known. */
export function subjectText(s: Subject): string {
  const month = s.month ? monthLabel(s.month) : ''
  return [s.name ?? 'this commitment', month].filter(Boolean).join(', ')
}

/** The last characters of a transaction id: enough to tell apart identical-looking transactions on one screen. */
export function shortRef(id: string): string {
  return id.length <= 8 ? id : `…${id.slice(-8)}`
}

export const OFFLINE_NOTE_ID = 'matches-offline-note'

const STATE_WORD: Record<MatchState, string> = { suggested: 'a suggestion', confirmed: 'confirmed', rejected: 'rejected', reversed: 'reversed' }
const DECIMAL_AMOUNT = /^\d+(\.\d+)?$/
const AMOUNT_HELP = 'Enter an amount such as 12.50, more than zero.'
type PaidBy = 'bank' | 'manual' | 'override' | 'unknown'
/**
 * What the already-paid note says, by where the payment comes from. The server counts manual records and a bank match
 * alike when it checks an overpayment, and has no way to link a bank transaction to a manual record: so for a manual
 * payment, confirming records the same payment twice unless the overpayment is allowed on purpose.
 */
const PAID_NOTE: Record<PaidBy, string> = {
  bank: 'Another bank transaction already pays this occurrence in full. Confirming this one would pay more than the amount due, so the server refuses it unless you allow an overpayment. Reject it unless you mean to pay twice.',
  manual: 'You recorded this occurrence as paid by hand. If this transaction is that payment, reject it: your record already counts, and confirming would count it twice (the server refuses that unless you allow an overpayment). Ledger cannot link the two, so confirm only if you paid twice.',
  override: 'This occurrence was marked paid by hand, with a reason, over what the payments show. Confirming this bank transaction would add a payment on top of that, and the server refuses it unless you allow an overpayment. If the transaction is that payment, reject this suggestion; confirm it only if you really paid twice.',
  unknown: 'This occurrence is already paid in full. Confirming this transaction would pay more than the amount due, so the server refuses it unless you allow an overpayment. Reject it unless you mean to pay twice.',
}
/** What the already-paid note says when the manual records can be named and replaced (D45): the bank payment can be linked to them. */
const PAID_NOTE_LINKABLE = 'You recorded this occurrence as paid by hand. If this bank transaction is that payment, choose "This is the payment I recorded": your record is kept in history and replaced by the bank match, so the payment counts once. Confirming it as a separate payment would count it twice (the server refuses that unless you allow an overpayment); do that only if you really paid twice.'
const CTRL = 'h-auto min-h-8 whitespace-normal py-1 text-left aria-disabled:cursor-not-allowed aria-disabled:opacity-50'

export interface MatchCardProps {
  match: PaymentMatch
  /** Offline: the actions are off (the page says why, once, in the element OFFLINE_NOTE_ID). */
  offline?: boolean
  /** How many suggestions on this page compete for the same occurrence (more than one is an ambiguity). */
  competing?: number
  /** Called once the server has confirmed an action (never before). */
  onSaved: (saved: PaymentMatch, action: MatchAction, before: PaymentMatch, subject: Subject) => void
  /** The card has a failed save to show: the page keeps it listed even when a refetch no longer includes the match. */
  onHold: (id: string, match: PaymentMatch | null) => void
  /** True when the match is kept only because its save failed (the list no longer has it). */
  kept?: boolean
  /**
   * 'choice': inside a review card, which names the commitment and lists the bank transactions; this shows the reason,
   * the notes and the actions of one of them. 'full' (default): a card of its own (the Confirmed and Closed details).
   */
  layout?: 'full' | 'choice'
  /** The Confirm button's label in a review card: "Confirm", or "Confirm selected" when several transactions compete. */
  confirmLabel?: string
  /** A review card listing several transactions rejects them together, so this match's own Reject is left out. */
  hideReject?: boolean
  /** Placed after this card's own actions (the review card's "Reject both"). */
  extraActions?: ReactNode
  /** A form to open when the card mounts (the Confirmed table's "Unmatch…"). */
  initialForm?: MatchAction
  /** Told when a save of this card starts and ends, so a review card can make its other controls inert meanwhile. */
  onPending?: (pending: boolean) => void
  /** Called as soon as the server has answered, before the lists are loaded again (the review queue records it). */
  onAnswered?: (saved: PaymentMatch, action: MatchAction, before: PaymentMatch) => void
  /** Another save of the review card is out (its "Reject both"): this card's actions do nothing meanwhile. */
  locked?: boolean
  /** In the review queue: sends a decision so that the page remembers it while it is out or unanswered (asked.tsx). */
  send?: Send
  /** What the page remembers about this match. */
  asked?: Asked
  onDismissAsked?: (id: string) => void
  /** The review card says what the page remembers, so this one does not say it again. */
  askedSaid?: boolean
}

/** What a person can confirm: a booked payment, or one the bank still reports as pending (ADR-0128). */
const canPay = (t: NonNullable<PaymentMatch['transaction']>) => (t.booking_status === 'booked' ? t.countable : awaitsBooking(t))

const PENDING_CONFIRM = 'The bank has not booked this payment yet. Confirm it and it counts as paid, marked as pending at the bank. If the bank then books another amount or drops it, Ledger asks you again.'

/** Why a confirmed match needs a person, in a badge and a sentence (ADR-0128). */
export function reviewText(m: PaymentMatch): { label: string; text: string } {
  switch (m.review_reason) {
    case 'pending_dropped':
      return { label: 'Bank dropped the payment', text: 'The bank no longer reports this pending payment and never booked it, so it does not count. Your decision is kept.' }
    case 'amount_changed':
      return { label: 'Booked with another amount', text: 'You confirmed this payment while it was pending, and the bank booked another amount. Check how much of it pays this.' }
    case 'already_paid':
      return { label: 'Paid already', text: 'The bank dropped this payment and then reported it again. By then this was paid otherwise, so it does not count a second time.' }
    default:
      return { label: 'Bank no longer reports it', text: 'The bank no longer reports this transaction, so it does not count as payment until it is reported again. Your decision is kept.' }
  }
}

/** What happened to a match, oldest first. What the bank did is said without an actor: nobody decided it. */
function MatchHistory({ m, me }: { m: PaymentMatch; me?: string }) {
  if (m.history.length === 0) return null
  const records = (n: number) => n + ' manual ' + (n === 1 ? 'record' : 'records')
  return (
    <details className="text-xs">
      <summary className="cursor-pointer">History ({m.history.length})</summary>
      <ul className="mt-1 space-y-0.5">
        {m.history.map((e, i) => (
          <li key={i} className="@container break-words">
            {utcStamp(e.at)}: {historyVerb(e)}{' '}
            {namesAmount(e) && <><Amount wrapCode fit className="font-mono" amount={e.amount.amount} currency={e.amount.currency} />{' '}</>}
            {!byTheBank(e) && <>by {actorPhrase(e.by, me)}{plainReason(e.reason).verbatim ? `: ${e.reason}` : ''}</>}
            {!!e.replaced_manual_payment_ids?.length && ` Replaced ${records(e.replaced_manual_payment_ids.length)}, kept in history.`}
            {!!e.restored_manual_payment_ids?.length && ` Released ${records(e.restored_manual_payment_ids.length)} it had replaced.`}
          </li>
        ))}
      </ul>
    </details>
  )
}

const sentence = (text = 'The request failed.') => text.replace(/[.\s]+$/, '') + '.'

/**
 * One match for review. Every action is a real save: nothing is shown as changed until the server confirms it
 * (no optimistic cache change, see useOptimisticSave). While the request is out the card says "Not confirmed yet"
 * and keeps keyboard focus where it was (aria-disabled, not disabled); a refusal says nothing was saved (a lost answer or a 5xx, that it may be) and keeps
 * what was typed; a version conflict shows the server's latest version of the match, with only the actions that
 * version still allows, and offers the same change on it only when it still applies.
 */
export function MatchCard(props: MatchCardProps) {
  if (!props.match.transaction) return <PurgedMatchCard match={props.match} />
  return <LiveMatchCard {...props} />
}

/**
 * A match whose bank transaction was purged (decision D8, ADR-0082): the operator's "evidence snapshot, then purge".
 * It is kept as history with a minimal snapshot (amount, booking date, provider) and never changes, so no action is
 * offered. A confirmed one still pays its occurrence exactly as before.
 */
function PurgedMatchCard({ match: m }: { match: PaymentMatch }) {
  const uid = useId()
  const occ = useOccurrence(m.occurrence_id)
  const name = useCommitmentName(occ.data?.commitment_id)
  const ev = m.purged_evidence
  const heading = name.data ?? (occ.isError || name.isError ? 'Unnamed commitment' : 'Loading commitment…')
  const allocated = <Amount wrapCode fit className="font-mono" amount={m.amount.amount} currency={m.amount.currency} />
  return (
    <article aria-labelledby={`${uid}-h`} data-match-id={m.id} data-state={m.state} data-purged-evidence className="@container space-y-3 rounded-md border border-border bg-surface p-3 text-sm">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={`${uid}-h`} className="min-w-0 font-semibold break-words">{heading}</h2>
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <StatusBadge timing={null} status={m.counts_as_evidence ? 'paid' : 'stale'} label={m.state.charAt(0).toUpperCase() + m.state.slice(1)} />
          <StatusBadge status="stale" label="Bank evidence purged" />
        </span>
      </header>
      <dl className="grid gap-x-4 gap-y-1 @min-[28rem]:grid-cols-[auto_1fr] [&>dd]:@container">
        <dt className="text-muted-foreground">Due</dt>
        <dd className="min-w-0">
          {occ.data ? <><DateText value={occ.data.due_date} />, <Amount wrapCode fit className="font-mono" amount={occ.data.amount.amount} currency={occ.data.amount.currency} /></> : occ.isError ? 'Could not load the occurrence.' : 'Loading…'}
        </dd>
        <dt className="text-muted-foreground">Bank evidence</dt>
        <dd className="min-w-0">
          {ev ? <><DateText value={ev.booking_date} />, <Amount wrapCode fit className="font-mono" amount={ev.amount.amount} currency={ev.amount.currency} />, reported by {ev.provider}</> : 'Not available.'}
        </dd>
        <dt className="text-muted-foreground">Allocated</dt>
        <dd className="min-w-0">
          {m.counts_as_evidence ? <>{allocated} pays this occurrence</> : <>{allocated}; it does not count as payment</>}
        </dd>
      </dl>
      <p role="note" className="text-xs">
        {ev?.purged_while_pending && 'The bank had not booked this payment when it was deleted here, so whether it did is not known. '}
        Bank evidence purged on {ev ? ev.purged_at.slice(0, 10) : 'an unknown date'} (UTC). The bank transaction was deleted by an explicit purge; this match is kept as history with a snapshot of the evidence (no bank description) and can no longer change.
      </p>
    </article>
  )
}

/** A match whose bank transaction is still stored: the reviewable card. */
/** Two exact decimal amounts as text, such as "7.5" and "7.50". */
const sameDecimal = (a: string, b: string) => {
  const plain = (s: string) => s.replace(/^0+(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
  return plain(a) === plain(b)
}

function LiveMatchCard({ match: listed, offline, competing = 1, onSaved, onHold, kept, layout = 'full', confirmLabel, hideReject, extraActions, initialForm, onPending, locked, onAnswered, send, asked, onDismissAsked, askedSaid }: MatchCardProps) {
  const qc = useQueryClient()
  const uid = useId()
  const me = useSession().data?.user_id
  const occ = useOccurrence(listed.occurrence_id)
  const name = useCommitmentName(occ.data?.commitment_id)
  const [form, setForm] = useState<MatchAction | null>(initialForm ?? null)
  const [more, setMore] = useState(false)
  const [reason, setReason] = useState('')
  const [amount, setAmount] = useState(listed.amount.amount)
  const [localError, setLocalError] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const focus = useFocusRestore()

  /** The amount of a correction that got no answer, until a later one is saved (asked.tsx remembers the decisions). */
  const [lostAmount, setLostAmount] = useState<string>()
  const save = useOptimisticSave<ActionInput, PaymentMatch>({
    what: 'The decision on a payment match',
    queryKey: matchesKey,
    mutationFn: async (v) => {
      const request = async () => {
        const saved = await matchAction(listed.id, v)
        onAnswered?.(saved, v.action, listed)
        return saved
      }
      if (send && (v.action === 'confirm' || v.action === 'reject')) return send([listed], v.action, request)
      if (v.action !== 'correct') return request()
      try {
        const saved = await request()
        setLostAmount(undefined)
        return saved
      } catch (e) {
        if (lostAnswer(e)) setLostAmount(v.amount)
        throw e
      }
    },
    rebase: rebaseInput,
    onSaved: (saved, v) => {
      // A decision changes what its competitors can do (R2), and which decision can still be undone.
      void refreshMatches(qc)
      setForm(null)
      onSaved(saved, v.action, m, { name: name.data, month: occ.data?.month })
    },
    messages: { saved: (s) => `Saved: the match is now ${s.state}.`, failed: () => '' },
  })
  const pending = save.phase === 'pending'
  const failed = save.phase === 'failed'
  useEffect(() => {
    onPending?.(pending)
  }, [pending, onPending])
  useEffect(() => () => onPending?.(false), [onPending])
  const err = save.error instanceof ApiError ? save.error : null
  const conflict = isVersionConflict(save.error)
  const unconfirmed = failed && mayBeSaved(save.error)
  const rebased = save.vars && err && conflict ? rebaseInput(save.vars, err) : undefined
  const overpaid = failed && err?.code === 'occurrence_overpaid' && !save.vars?.allowOverpayment
  const invalid = failed && err?.status === 422
  const amountInvalid = invalid && !!err?.field?.startsWith('amount')

  // After a conflict the card shows the server's latest copy (from the 409), never the copy the person acted on.
  const latest = conflict ? (err?.reconciliation?.current as PaymentMatch | undefined) : undefined
  const latestKnown = !!latest && typeof latest.state === 'string' && Array.isArray(latest.history)
  const m = conflict && latestKnown ? latest! : listed
  const staleUnknown = conflict && !latestKnown

  // What is typed in the open form, or sent from it and not answered, is not lost by leaving without a question.
  const typed = reason.trim() !== '' || (amount.trim() !== m.amount.amount && amount.trim() !== listed.amount.amount)
  const leaveDialog = useLeaveGuard(form !== null && (typed || pending || (failed && mayBeSaved(save.error))), () => kindOfUnsaved([save.tracked]), save.tracked.drop)

  // Keep a failed card on the page even if a refetch drops it from the list, and let go once it is resolved. A decision
  // of the review queue also keeps it while it is out: the list can be read again before the answer comes.
  const { vars, discard, phase } = save
  const keep = phase === 'failed' || (!!send && phase === 'pending' && (vars?.action === 'confirm' || vars?.action === 'reject'))
  useEffect(() => {
    if (keep && vars) onHold(m.id, m)
    else onHold(m.id, null)
  }, [keep, vars, m, onHold])
  useEffect(() => {
    if (form) field.current?.focus()
  }, [form])

  // After a lost answer the server is asked what stands. Once it shows the match decided, nothing here decides it again.
  const stands = useStands(listed.id, !!asked?.lost && !asked.out)
  const decidedNow = !!stands && stands.state !== 'suggested'
  const takenBack = !!asked && changedSinceSent(asked, stands)
  // What to say of the lost try; after a later refusal, of the first one.
  const lost = asked?.lost && !asked.out ? said(asked, stands, me) : undefined
  const firstTry = asked?.lost && !asked.out ? said(asked, stands, me, { first: true }) : undefined
  const decides = save.vars?.action === 'confirm' || save.vars?.action === 'reject'
  // "This is the payment I recorded" is saying what became of its request: it is not said twice.
  // The chip over a failed decision after a lost try: by the version the refusal showed, else by what was read since.
  const chip = lost && decides ? (conflict && latestKnown ? said(asked!, m, me) : lost) : undefined
  const [replaceSaying, setReplaceSaying] = useState(false)
  const actions = staleUnknown || decidedNow ? [] : actionsFor(m.state)
  // A second try of a correction after a lost answer: its refusal may be of the person's own first one (ADR-0116, point 7).
  const lostFix = failed && !unconfirmed && !invalid && save.vars?.action === 'correct' && lostAmount !== undefined
  const lastEvent = conflict && latestKnown ? m.history.at(-1) : undefined
  const lostFixStored = lostFix && lastEvent?.action === 'corrected' && actorPhrase(lastEvent.by, me) === 'you' && sameDecimal(m.amount.amount, lostAmount!)
  const lostFixText = !lostFix ? null : !conflict ? (
    <p>{sentence(save.error?.message)} This try was refused. Your first try was not confirmed as saved and may have been stored: check the amount.</p>
  ) : lostFixStored || !latestKnown ? (
    <p>
      Your first try was not confirmed as saved, and it may have been stored{latestKnown ? <>: the amount is <Amount wrapCode className="font-mono" amount={m.amount.amount} currency={m.amount.currency} /> now</> : null}.{' '}
      {rebased ? 'Check it, then save your change again on top of it.' : 'Check the match and its occurrence.'}
    </p>
  ) : null
  // After a conflict that cannot be re-applied the form has nothing left to send: it is hidden, not left enabled (R1).
  const formLive = form !== null && !(conflict && !rebased) && !decidedNow
  // Another transaction already pays this occurrence: a suggestion for it is no longer a choice (R2).
  const pay = occ.data?.payment
  // While this match's own confirmation may be what paid it, no "another transaction" is said about it.
  const ownPayment = asked?.action === 'confirm' && (asked.out || !stands || decidedNow)
  const alreadyPaid = m.state === 'suggested' && pay?.status === 'paid' && !ownPayment && !decidedNow
  // Where the existing payment comes from decides what is honest to say: a bank match, a manual record or a status set by hand.
  const paidBy: PaidBy = !pay?.override?.applied ? ((pay?.bank_evidence_count ?? 0) > 0 ? 'bank' : (pay?.manual_evidence_count ?? 0) > 0 ? 'manual' : 'unknown') : ((pay.bank_evidence_count ?? 0) > 0 ? 'bank' : 'override')
  const replaceable = useReplaceableRecords(m, m.state === 'suggested' && (pay?.manual_evidence_count ?? 0) > 0)
  const canReplace = m.state === 'suggested' && !decidedNow && replaceable.length > 0 && !!m.transaction && canPay(m.transaction)
  const replacedAll = m.state === 'confirmed' ? replacedIds(m) : []
  // A replaced record deleted since is not listed among the occurrence's manual records, and it stays deleted when the match is unmatched or reversed (X5j).
  const manualList = useManualPayments(m.occurrence_id, replacedAll.length > 0)
  const listedIds = new Set((manualList.data ?? []).map((p) => p.id))
  // A list that is refetching is not settled: a record may have been deleted since the last answer, so the copy says it is being checked.
  const listKnown = manualList.isSuccess && !manualList.isFetching
  const deletedNow = listKnown ? replacedAll.filter((id) => !listedIds.has(id)).length : 0
  const replacedNow = replacedAll.length - deletedNow
  const listCheck = replacedAll.length > 0 && !listKnown ? (manualList.isError && !manualList.isFetching ? 'failed' : 'checking') : null
  // A held match (ADR-0049 amendment A): its replaced records already count again, because the bank no longer reports the payment.
  const heldNow = replacedNow > 0 && !m.counts_as_evidence
  // A final refusal of "This is the payment I recorded" lives here, not in ReplaceManual: the refetch it triggers can unmount that form.
  const [refusal, setRefusal] = useState<string | null>(null)
  const refusalBox = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (refusal) refusalBox.current?.focus()
  }, [refusal])
  const replaceBtn = canReplace && (
    <ReplaceManual match={m} records={replaceable} onSaying={setReplaceSaying} onDismiss={() => { if (lost) onDismissAsked?.(listed.id) }} lost={lost && { ...lost, read: !!stands, first: firstTry! }} offline={offline} offlineNoteId={OFFLINE_NOTE_ID} primary={paidBy === 'manual'} onRefused={setRefusal} onStart={() => setRefusal(null)} onAnswered={(saved) => onAnswered?.(saved, 'confirm', m)}
      send={send && ((request) => send([m], 'confirm', request))}
      onSaved={(saved, replaced) => { setRefusal(null); onSaved(saved, 'confirm', m, { name: name.data, month: occ.data?.month, replaced }) }} />
  )
  const alertBox = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (conflict) alertBox.current?.focus()
  }, [conflict])
  // The server now shows the match decided, and the button that was pressed is gone: focus goes to what says so.
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!decidedNow || (document.activeElement && document.activeElement !== document.body)) return
    ;(alertBox.current ?? root.current?.closest<HTMLElement>('[data-review-card]'))?.focus({ preventScroll: true })
  }, [decidedNow])
  // LiveMatchCard is only rendered with a transaction (MatchCard routes purged matches away); a conflict copy keeps it.
  const t = m.transaction ?? listed.transaction!
  const booked = t.booking_status === 'booked'
  const canConfirm = canPay(t)
  const confirmNote = m.state !== 'suggested' ? null : t.superseded_by ? 'This pending transaction was replaced by a booked one; reject this suggestion and review the new one.' : !canConfirm ? (booked || t.no_longer_reported_at ? 'The bank no longer reports this transaction, so it cannot be confirmed.' : 'The bank has not booked this transaction, so it cannot be confirmed.') : !booked ? PENDING_CONFIRM : null
  const reviewNote = m.state !== 'confirmed' ? null : m.needs_review ? reviewText(m) : m.pending ? { label: 'Pending at the bank', text: 'It counts as payment. The bank has not booked it yet: if it books another amount or drops it, the match comes back to Review.' } : null
  const heading = name.data ?? (occ.isError || name.isError ? 'Unnamed commitment' : 'Loading commitment…')
  const plain = plainReason(m.reason)
  // The reason was written when the suggestion was made: once the occurrence is paid, its ambiguity lines (by engine code) are stale.
  const reasonLines = alreadyPaid ? plain.lines.filter((l) => !(l.code !== null && AMBIGUITY_CODES.includes(l.code))) : plain.lines
  const decision = decisionLine(m, me)
  const marker = deciderMarker(m)
  const shortfall = m.state === 'confirmed' && occ.data?.payment?.status === 'paid' && occ.data.payment.shortfall_amount && !isZeroAmount(occ.data.payment.shortfall_amount.amount) ? occ.data.payment.shortfall_amount : null
  // The reason typed in a form belongs to that form's action only: a one-step Confirm or Reject never carries it.
  const run = (action: MatchAction, extra: Partial<ActionInput> = {}) => {
    if (locked) return
    setRefusal(null)
    // At the press, not in the effect below: a quick answer can have the list read again before the card is drawn as pending.
    if (send && (action === 'confirm' || action === 'reject')) onHold(m.id, m)
    save.save({ action, version: m.version, currency: m.amount.currency, ...extra })
  }
  const open = (a: MatchAction) => {
    focus.remember()
    setRefusal(null)
    discard()
    setReason('')
    setAmount(m.amount.amount)
    setLocalError(null)
    setForm(a)
  }
  const close = () => {
    setForm(null)
    setReason('')
    setLocalError(null)
    focus.restore()
  }
  const when = t.booking_date ?? t.value_date ?? t.date
  // In a review card, C and X press the visible Confirm and Reject buttons of the focused card (data-key, see useReviewKeys).
  const letters = useLetterKeys()
  const key = layout === 'choice' && letters ? (a: MatchAction) => (a === 'confirm' ? 'C' : a === 'reject' ? 'X' : undefined) : () => undefined
  const btn = (a: MatchAction, variant: 'default' | 'outline' | 'ghost' = 'outline') => (
    <Button key={a} size="sm" variant={variant} className={CTRL} aria-disabled={pending || locked || undefined} aria-describedby={offline ? OFFLINE_NOTE_ID : undefined}
      data-key={key(a)?.toLowerCase()} aria-keyshortcuts={key(a)}
      disabled={!!offline || formLive || (a === 'confirm' && !canConfirm)}
      onClick={(e) => {
        // The second click of a double click never decides: it was aimed at whatever was here before.
        if (pending || locked || e.detail > 1) return
        // Confirm and Reject take one step: both can be undone while the server allows it. A reason for a reject is in ⋯.
        if (a === 'confirm' || a === 'reject') run(a)
        else open(a)
      }}>
      {pending && save.vars?.action === a ? VERB[a].busy : a === 'confirm' && canReplace ? 'Confirm as a separate payment' : a === 'confirm' ? (confirmLabel ?? VERB.confirm.button) : VERB[a].button}
      {key(a) && <span aria-hidden className="max-lg:hidden"><Kbd className={variant === 'default' ? 'border-transparent bg-primary-foreground/20 text-primary-foreground' : undefined}>{key(a)}</Kbd></span>}
    </Button>
  )
  const stateBadge = (
    <>
      {m.state === 'suggested' && <span className="rounded-sm border border-border px-1.5 py-0.5 text-xs font-medium">Suggestion</span>}
      {m.state === 'confirmed' && (m.counts_as_evidence
        ? <><StatusBadge timing={null} status="paid" label="Confirmed, counts as payment" /><ProvenanceMarker kind="bank" /></>
        : <StatusBadge status="stale" label="Confirmed, not counting" />)}
      {m.state === 'rejected' && <span className="rounded-sm border border-border px-1.5 py-0.5 text-xs font-medium">{wasUnmatched(m) ? 'Unmatched' : 'Rejected'}</span>}
      {m.state === 'reversed' && <span className="rounded-sm border border-border px-1.5 py-0.5 text-xs font-medium">Reversed</span>}
      {marker && (
        <span data-decider={marker.kind} className="inline-flex items-center gap-1 rounded-sm border border-border px-1.5 py-0.5 text-xs text-muted-foreground">
          {marker.kind === 'system' ? <Bot aria-hidden className="size-3.5" /> : <KeyRound aria-hidden className="size-3.5" />}
          {marker.label}
        </span>
      )}
      {kept && <StatusBadge status="stale" label={m.state === 'suggested' ? 'No longer in this list' : `Changed elsewhere: now ${m.state}`} />}
    </>
  )

  const allocated = (
    <>
      {m.state === 'rejected' && !wasUnmatched(m) ? <>Amount proposed <Amount wrapCode fit className="font-mono" amount={m.amount.amount} currency={m.amount.currency} /> of this transaction; it did not count as payment</>
        : wasUnmatched(m) ? <><Amount wrapCode fit className="font-mono" amount={m.amount.amount} currency={m.amount.currency} /> of this transaction no longer counts: unmatched</>
        : m.state === 'reversed' ? <><Amount wrapCode fit className="font-mono" amount={m.amount.amount} currency={m.amount.currency} /> of this transaction no longer counts: payment reversed</>
        : m.state === 'suggested' ? <><Amount wrapCode fit className="font-mono" amount={m.amount.amount} currency={m.amount.currency} /> of this transaction would pay this occurrence if you confirm it; it does not count yet</>
        : m.counts_as_evidence ? <><Amount wrapCode fit className="font-mono" amount={m.amount.amount} currency={m.amount.currency} /> of this transaction pays this occurrence</>
        : <><Amount wrapCode fit className="font-mono" amount={m.amount.amount} currency={m.amount.currency} /> of this transaction does not count as payment right now</>}
    </>
  )
  // The transaction row above already shows the amount; the allocation is said again only when it is a part of it.
  const sameAmount = t.amount.amount.replace(/^[-+]/, '') === m.amount.amount
  const choice = layout === 'choice'
  // A review card says it in one line: how it was found, why it was not confirmed, and the similarity as a hint. The
  // card's header already says when several transactions compete, so that reason is not repeated here.
  const compactReason = [
    reasonLines.some((l) => l.code === 'rule_matched' || l.code === 'model_suggestion') ? null : originLine(m, me).split('. ')[0] + '.',
    ...reasonLines.filter((l) => !(competing > 1 && l.code !== null && AMBIGUITY_CODES.includes(l.code))).map((l) => l.text),
    plain.verbatim,
    plain.hint ?? (m.origin === 'auto_rule' ? 'A similarity score is a hint, never proof.' : null),
  ].filter(Boolean).join(' ')
  const ordered = (alreadyPaid ? [...actions].sort((a, b) => Number(b === 'reject') - Number(a === 'reject')) : actions).filter((a) => !(choice && hideReject && a === 'reject'))
  const primary = alreadyPaid ? (paidBy === 'bank' || paidBy === 'unknown' ? 'reject' : '') : 'confirm'
  const extra = !staleUnknown && extraActions ? <Fragment key="extra">{extraActions}</Fragment> : null
  const rowButtons: ReactNode[] = []
  for (const a of ordered) {
    rowButtons.push(btn(a, a === primary ? 'default' : choice && a === 'correct' ? 'ghost' : 'outline'))
    if (a === 'confirm' && extra) rowButtons.push(extra)
  }
  if (extra && !ordered.includes('confirm')) rowButtons.push(extra)
  // A reject with a reason is the rarer path, so it sits under ⋯ (a card with several transactions has its reason in "Reject both").
  const withReason = choice && !hideReject && actions.includes('reject')
  const actionRow = (ordered.length > 0 || !!extra) && (
    <div className="flex flex-wrap items-center gap-2">
      {replaceBtn}
      {/* One order on every card (design review R1): Confirm, Reject (the review card's "Reject both"), Correct amount, then ⋯. */}
      {rowButtons.slice(0, -1)}
      {/* The last action and ⋯ wrap together, so ⋯ never sits alone on a row on a phone. */}
      {(rowButtons.length > 0 || choice) && (
        <span className="inline-flex max-w-full min-w-0 flex-wrap items-center gap-2">
          {rowButtons.at(-1)}
          {choice && (
            <Button size="sm" variant="ghost" className={CTRL} aria-expanded={more} aria-controls={`${uid}-more`} onClick={() => setMore((o) => !o)}>
              <Ellipsis aria-hidden className="size-4" />
              <span className="sr-only">More: {withReason ? 'reject with a reason, ' : ''}history, merchant and organise</span>
            </Button>
          )}
        </span>
      )}
      {pending && form === null && <span role="status" {...SAVE_PENDING}><StatusBadge status="pending" label="Not confirmed yet" /></span>}
    </div>
  )
  const reasons = (reasonLines.length > 0 || plain.hint || plain.verbatim || alreadyPaid) && (
    <>
      {reasonLines.length > 0 && <ul className="list-disc space-y-0.5 pl-4">{reasonLines.map((l) => <li key={l.text}><TextWithAmounts text={l.text} /></li>)}</ul>}
      {plain.verbatim && <p>{plain.verbatim}</p>}
      {plain.hint && <p className="text-xs text-muted-foreground">{plain.hint}</p>}
      {alreadyPaid && <p className="text-xs text-muted-foreground">This reason was written when the suggestion was made and may be out of date.</p>}
    </>
  )

  if (choice)
    return (
      <div ref={root} data-match-id={m.id} data-state={m.state} className="space-y-3 text-sm">
        {kept && <p><StatusBadge status="stale" label={m.state === 'suggested' ? 'No longer in this list' : `Changed elsewhere: now ${m.state}`} /></p>}
        {staleUnknown && (
          <p role="note" className="text-xs">
            <StatusBadge status="stale" label="Out of date" /> This is the version you saw; the latest one could not be loaded, so no action is offered here. Reload the list.
          </p>
        )}
        {!sameAmount && <p className="text-small text-muted-foreground">{allocated}</p>}
        <div data-testid="reason" className="flex min-w-0 gap-2 text-small text-muted-foreground">
          <ListFilter aria-hidden className="mt-0.5 size-4 shrink-0" />
          <div className="min-w-0 space-y-1 break-words">
            <p><TextWithAmounts text={compactReason} /></p>
            {decision && <p data-testid="decision">{decision}</p>}
            {alreadyPaid && <p className="text-xs">This reason was written when the suggestion was made and may be out of date.</p>}
          </div>
        </div>
        {alreadyPaid && (
          <p role="note" data-testid="already-paid" className="text-xs">
            <StatusBadge status="stale" label="Already paid" /> {canReplace && paidBy === 'manual' ? PAID_NOTE_LINKABLE : PAID_NOTE[paidBy]}
          </p>
        )}
        {confirmNote && <p className="text-xs text-muted-foreground" data-testid="confirm-note">{confirmNote}</p>}
        {reviewNote && <p role="note" className="text-xs" data-testid="review-note"><StatusBadge status={m.needs_review ? 'stale' : 'pending'} label={reviewNote.label} /> {reviewNote.text}</p>}
        {actionRow}
        {/* A try this card does not show itself: it was built again after sending it, or another form sent it. */}
        {phase === 'idle' && !askedSaid && !replaceSaying && asked && (asked.out || !asked.read) && <AskedNotes list={[asked]} onDismiss={onDismissAsked} />}
        {refusal && (
          <div ref={refusalBox} tabIndex={-1} role="alert" data-testid="replace-refused" className="space-y-2 rounded-md border border-border-control p-3">
            <StatusBadge status="save_failed" label="Not saved" />
            <p>{refusal} {firstTry ? 'This try was refused. ' + firstTry.pre + firstTry.post : 'Nothing was saved: the match and your records are unchanged.'}</p>
            <Button size="sm" variant="ghost" className="h-auto min-h-8 py-1" onClick={() => { setRefusal(null); if (lost) onDismissAsked?.(listed.id) }}>Dismiss</Button>
          </div>
        )}

        {form !== null && formLive && (
          <form
            noValidate
            aria-label={form === 'reject' ? REJECT_WITH_REASON : VERB[form].button}
            className="space-y-2 rounded-md border border-border-control p-3"
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !pending) {
                e.stopPropagation()
                close()
              }
            }}
            onSubmit={(e) => {
              e.preventDefault()
              if (pending || offline) return
              const extra: Partial<ActionInput> = reason.trim() ? { reason: reason.trim() } : {}
              if (form === 'correct') {
                const a = amount.trim()
                if (!DECIMAL_AMOUNT.test(a) || isZeroAmount(a)) {
                  setLocalError(AMOUNT_HELP)
                  field.current?.focus()
                  return
                }
                setLocalError(null)
                extra.amount = a
              }
              run(form, extra)
            }}
          >
            <p className="text-muted-foreground">
              {EXPLAIN[form]}
              {form === 'unmatch' && canChooseAgain(m.transaction) && CHOOSE_AFTER_UNMATCH}
              {form === 'unmatch' && replacedAll.length > 0 && unmatchRecordsCopy(replacedNow, deletedNow, heldNow, listCheck)}
  {form === 'reverse' && replacedAll.length > 0 && reverseRecordsCopy(replacedNow, heldNow, listCheck)}
            </p>
            {form === 'correct' && (
              <label className="grid min-w-0 gap-1">
                Allocated amount ({m.amount.currency})
                <AmountInput ref={field} readOnly={pending} value={amount}
                  onChange={(e) => {
                    setAmount(e.target.value)
                    setLocalError(null)
                    if (invalid) discard()
                  }}
                  aria-invalid={localError || amountInvalid ? true : undefined}
                  aria-describedby={localError || amountInvalid ? `${uid}-amount-error` : undefined}
                  className="h-auto min-h-9 w-full min-w-0 rounded-md border border-border-control bg-surface px-2 font-mono focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
                {(localError || amountInvalid) && <span id={`${uid}-amount-error`} className="text-xs font-medium">{localError ?? AMOUNT_HELP}</span>}
              </label>
            )}
            <label className="grid min-w-0 gap-1">
              Reason (optional)
              <input ref={form === 'correct' ? undefined : field} maxLength={500} autoComplete="off" readOnly={pending} value={reason} onChange={(e) => setReason(e.target.value)}
                className="h-auto min-h-9 w-full min-w-0 rounded-md border border-border-control bg-surface px-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
            </label>
            <div className="flex flex-wrap items-center gap-2">
              {conflict ? (
                <span className="text-xs">The match changed. Use "Save again on the latest version" below, or cancel.</span>
              ) : (
                <Button type="submit" size="sm" className={CTRL} aria-disabled={pending || undefined} disabled={!!offline} aria-describedby={offline ? OFFLINE_NOTE_ID : undefined}>
                  {pending ? VERB[form].busy : VERB[form].submit}
                </Button>
              )}
              <Button type="button" size="sm" variant="ghost" className={CTRL} aria-disabled={pending || undefined} onClick={() => { if (!pending) close() }}>Cancel</Button>
              {pending && <span role="status" {...SAVE_PENDING}><StatusBadge status="pending" label="Not confirmed yet" /></span>}
            </div>
          </form>
        )}
        {pending && <p {...SAVE_PENDING} className="text-xs text-muted-foreground">Waiting for the server. Not confirmed yet: the card still shows this match as {STATE_WORD[m.state]}.</p>}

        {failed && (
          <div ref={alertBox} tabIndex={-1} role="alert" className="scroll-my-4 space-y-2 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            {lostFixText ? (
              <StatusBadge status="stale" label="No answer" />
            ) : chip ? (
              <StatusBadge status={chip.status === 'save_failed' ? 'save_failed' : 'stale'} label={chip.label} />
            ) : (
              <StatusBadge status="save_failed" label={unconfirmed ? 'Not confirmed' : conflict ? 'Not saved: changed elsewhere' : 'Not saved'} />
            )}
            {lostFixText ?? (conflict && err && asked?.lost ? (
              // The refusal of a second try says nothing about the first (ADR-0116, point 7).
              <p>
                Your first try was not confirmed as saved, and this match changed since{perhapsOwn(latestKnown ? m : undefined, asked.action, me) ? ', perhaps by it' : ''}{latestKnown ? `: it is ${STATE_WORD[m.state]} now` : ''}. {rebased ? 'Check it, then save your change again on top of it.' : 'Check the match and its occurrence.'}
              </p>
            ) : conflict && err ? (
              <p>
                {latestKnown ? `This match changed elsewhere, so your change was not sent as it was. The latest version is shown above (it is now ${STATE_WORD[m.state]}).` : 'This match changed elsewhere, so your change was not sent as it was. The card above is out of date.'}{' '}
                {lostFix && 'Your first try was not confirmed as saved. '}
                {rebased ? 'Check it, then save your change again on top of it.' : latestKnown ? (actions.length > 0 ? 'It no longer allows this change; choose from what it allows now.' : 'It no longer allows any change, so nothing more can be done here.') : 'Reload the list to see the latest.'}
              </p>
            ) : firstTry && decides && !unconfirmed ? (
              <p>{overpaid ? 'This would pay more than the amount due.' : sentence(save.error?.message)} This try was refused. {firstTry.pre}{firstTry.post}</p>
            ) : invalid ? (
              <p>{amountInvalid ? 'Nothing was saved. Fix the amount above and save again.' : `${save.error?.message} Nothing was saved.`}</p>
            ) : (
              <p>{unconfirmed ? (lost && decides && stands ? lost.pre + lost.post : maybeSavedText(save.error?.message)) : `${overpaid ? 'This would pay more than the amount due.' : save.error?.message} Nothing was saved; the match is unchanged.`}</p>
            ))}
            <div className="flex flex-wrap gap-2">
              {conflict && rebased && <Button size="sm" className={CTRL} onClick={() => save.retry()}>Save again on the latest version</Button>}
              {!conflict && !overpaid && !invalid && !decidedNow && !takenBack && <Button size="sm" className={CTRL} onClick={() => save.retry()}>Try again</Button>}
              {overpaid && save.vars && !decidedNow && <Button size="sm" variant="outline" className={CTRL} onClick={() => save.save({ ...save.vars!, allowOverpayment: true })}>Allow overpayment and try again</Button>}
              <Button size="sm" variant="ghost" className={CTRL} onClick={() => { onDismissAsked?.(listed.id); discard(); if (form && !invalid) close() }}>Dismiss</Button>
            </div>
          </div>
        )}
        {more && (
          <div id={`${uid}-more`} className="space-y-2 rounded-xl border border-border p-3 [&:not(:has(>:not(.hidden,:empty)))]:hidden">
            {/* Hidden, not gone, while its form is open: closing the form gives the focus back to it. */}
            {withReason && (
              <Button size="sm" variant="outline" className={cn(CTRL, form === 'reject' && formLive && 'hidden')} aria-disabled={pending || locked || undefined} aria-describedby={offline ? OFFLINE_NOTE_ID : undefined} disabled={!!offline || formLive}
                onClick={() => { if (!pending && !locked) open('reject') }}>
                {REJECT_WITH_REASON}…
              </Button>
            )}
      <MatchHistory m={m} me={me} />
            <div className="flex flex-wrap items-start gap-x-4 gap-y-1 empty:hidden">
            <MerchantDisclosure inline transactionId={t.id} subject={`the ${spokenAmount(t.amount.amount, t.amount.currency)} bank transaction of ${when}`} />
            <OrganiseDisclosure inline objectType="transaction" objectId={t.id} subject={`the ${spokenAmount(t.amount.amount, t.amount.currency)} bank transaction of ${when}${name.data ? ` matched to ${name.data}` : ''}`} />
            </div>
          </div>
        )}
        {leaveDialog}
      </div>
    )

  return (
    <article aria-labelledby={`${uid}-h`} data-match-id={m.id} data-state={m.state} className="@container space-y-3 rounded-card border border-border bg-surface p-4 text-sm shadow-card">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={`${uid}-h`} className="min-w-0 font-semibold break-words">{heading}</h2>
        <span className="flex min-w-0 flex-wrap items-center gap-2">{stateBadge}</span>
      </header>
      {staleUnknown && (
        <p role="note" className="text-xs">
          <StatusBadge status="stale" label="Out of date" /> This is the version you saw; the latest one could not be loaded, so no action is offered here. Reload the list.
        </p>
      )}
      <dl className="grid gap-x-4 gap-y-1 @min-[28rem]:grid-cols-[auto_1fr] [&>dd]:@container">
        <dt className="text-muted-foreground">Due</dt>
        <dd className="min-w-0">
          {occ.data ? <><DateText value={occ.data.due_date} />, <Amount wrapCode fit className="font-mono" amount={occ.data.amount.amount} currency={occ.data.amount.currency} /></> : occ.isError ? 'Could not load the occurrence.' : 'Loading…'}
        </dd>
        <dt className="text-muted-foreground">Bank transaction</dt>
        <dd className="min-w-0 space-y-0.5">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span><DateText value={when} />, <Amount wrapCode fit className="font-mono" amount={t.amount.amount} currency={t.amount.currency} /></span>
            {booked ? <span className="text-xs text-muted-foreground">booked</span> : <StatusBadge status="pending" label="Pending at the bank" />}
          </span>
          <span className="block text-xs text-muted-foreground">
            Ledger transaction id{' '}
            <span className="font-mono" data-testid="bank-ref" title={t.id}>
              <span aria-hidden>{shortRef(t.id)}</span>
              <span className="sr-only">{t.id}</span>
            </span>
          </span>
          {m.bank_text_redacted ? (
            <span className="block text-xs text-muted-foreground">Bank description hidden: it needs the banking:read grant.</span>
          ) : (
            <span className="block break-words" data-testid="bank-text">{[t.counterparty, t.description].filter(Boolean).join(' · ') || 'No description from the bank.'}</span>
          )}
        </dd>
        <dt className="text-muted-foreground">Allocated</dt>
        <dd className="min-w-0">
          {allocated}
        </dd>
        {shortfall && (
          <>
            <dt className="text-muted-foreground">Short</dt>
            <dd className="min-w-0">Paid within the commitment's tolerance; <Amount wrapCode fit className="font-mono" amount={shortfall.amount} currency={shortfall.currency} /> short.</dd>
          </>
        )}
        <dt className="text-muted-foreground">Origin</dt>
        <dd className="min-w-0">{originLine(m, me)}</dd>
        {decision && (
          <>
            <dt className="text-muted-foreground">Decision</dt>
            <dd className="min-w-0" data-testid="decision">{decision}</dd>
          </>
        )}
        {(reasonLines.length > 0 || plain.hint || plain.verbatim || alreadyPaid) && (
          <>
            <dt className="text-muted-foreground">Why</dt>
            <dd className="min-w-0 break-words">{reasons}</dd>
          </>
        )}
      </dl>
      {alreadyPaid && (
        <p role="note" data-testid="already-paid" className="text-xs">
          <StatusBadge status="stale" label="Already paid" /> {canReplace && paidBy === 'manual' ? PAID_NOTE_LINKABLE : PAID_NOTE[paidBy]}
        </p>
      )}
      {m.state === 'suggested' && competing > 1 && !alreadyPaid && (
        <p role="note" data-testid="competing" className="text-xs">
          <StatusBadge status="stale" label="Needs your choice" /> {competing} suggestions compete for this occurrence. The bank reported these as separate transactions, so Ledger cannot tell from them whether they are separate payments, a duplicate or a reversal. Compare the transaction ids, confirm the one that is the payment and reject the rest.
        </p>
      )}
      {confirmNote && <p className="text-xs text-muted-foreground" data-testid="confirm-note">{confirmNote}</p>}
      {reviewNote && <p role="note" className="text-xs" data-testid="review-note"><StatusBadge status={m.needs_review ? 'stale' : 'pending'} label={reviewNote.label} /> {reviewNote.text}</p>}
      <MatchHistory m={m} me={me} />
      {actionRow}
      {refusal && (
        <div ref={refusalBox} tabIndex={-1} role="alert" data-testid="replace-refused" className="space-y-2 rounded-md border border-border-control p-3">
          <StatusBadge status="save_failed" label="Not saved" />
          <p>{refusal} Nothing was saved: the match and your records are unchanged.</p>
          <Button size="sm" variant="ghost" className="h-auto min-h-8 py-1" onClick={() => setRefusal(null)}>Dismiss</Button>
        </div>
      )}

      {form !== null && formLive && (
        <form
          noValidate
          aria-label={VERB[form].button}
          className="space-y-2 rounded-md border border-border-control p-3"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !pending) {
              e.stopPropagation()
              close()
            }
          }}
          onSubmit={(e) => {
            e.preventDefault()
            if (pending || offline) return
            const extra: Partial<ActionInput> = reason.trim() ? { reason: reason.trim() } : {}
            if (form === 'correct') {
              const a = amount.trim()
              if (!DECIMAL_AMOUNT.test(a) || isZeroAmount(a)) {
                setLocalError(AMOUNT_HELP)
                field.current?.focus()
                return
              }
              setLocalError(null)
              extra.amount = a
            }
            run(form, extra)
          }}
        >
          <p className="text-muted-foreground">
            {EXPLAIN[form]}
              {form === 'unmatch' && canChooseAgain(m.transaction) && CHOOSE_AFTER_UNMATCH}
            {form === 'unmatch' && replacedAll.length > 0 && unmatchRecordsCopy(replacedNow, deletedNow, heldNow, listCheck)}
{form === 'reverse' && replacedAll.length > 0 && reverseRecordsCopy(replacedNow, heldNow, listCheck)}
          </p>
          {form === 'correct' && (
            <label className="grid min-w-0 gap-1">
              Allocated amount ({m.amount.currency})
              <AmountInput ref={field} readOnly={pending} value={amount}
                onChange={(e) => {
                  setAmount(e.target.value)
                  setLocalError(null)
                  if (invalid) discard()
                }}
                aria-invalid={localError || amountInvalid ? true : undefined}
                aria-describedby={localError || amountInvalid ? `${uid}-amount-error` : undefined}
                className="h-auto min-h-9 w-full min-w-0 rounded-md border border-border-control bg-surface px-2 font-mono focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
              {(localError || amountInvalid) && <span id={`${uid}-amount-error`} className="text-xs font-medium">{localError ?? AMOUNT_HELP}</span>}
            </label>
          )}
          <label className="grid min-w-0 gap-1">
            Reason (optional)
            <input ref={form === 'correct' ? undefined : field} maxLength={500} autoComplete="off" readOnly={pending} value={reason} onChange={(e) => setReason(e.target.value)}
              className="h-auto min-h-9 w-full min-w-0 rounded-md border border-border-control bg-surface px-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            {conflict ? (
              <span className="text-xs">The match changed. Use "Save again on the latest version" below, or cancel.</span>
            ) : (
              <Button type="submit" size="sm" className={CTRL} aria-disabled={pending || undefined} disabled={!!offline} aria-describedby={offline ? OFFLINE_NOTE_ID : undefined}>
                {pending ? VERB[form].busy : VERB[form].submit}
              </Button>
            )}
            <Button type="button" size="sm" variant="ghost" className={CTRL} aria-disabled={pending || undefined} onClick={() => { if (!pending) close() }}>Cancel</Button>
            {pending && <span role="status" {...SAVE_PENDING}><StatusBadge status="pending" label="Not confirmed yet" /></span>}
          </div>
        </form>
      )}
      {pending && <p className="text-xs text-muted-foreground">Waiting for the server. Not confirmed yet: the card still shows this match as {STATE_WORD[m.state]}.</p>}

      {failed && (
        <div ref={alertBox} tabIndex={-1} role="alert" className="scroll-my-4 space-y-2 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          {lostFixText ? <StatusBadge status="stale" label="No answer" /> : <StatusBadge status="save_failed" label={conflict ? 'Not saved: changed elsewhere' : unconfirmed ? 'Not confirmed' : 'Not saved'} />}
          {lostFixText ?? (conflict && err ? (
            <p>
              {latestKnown ? `This match changed elsewhere, so your change was not sent as it was. The latest version is shown above (it is now ${STATE_WORD[m.state]}).` : 'This match changed elsewhere, so your change was not sent as it was. The card above is out of date.'}{' '}
              {lostFix && 'Your first try was not confirmed as saved. '}
                {rebased ? 'Check it, then save your change again on top of it.' : latestKnown ? (actions.length > 0 ? 'It no longer allows this change; choose from what it allows now.' : 'It no longer allows any change, so nothing more can be done here.') : 'Reload the list to see the latest.'}
            </p>
          ) : invalid ? (
            <p>{amountInvalid ? 'Nothing was saved. Fix the amount above and save again.' : `${save.error?.message} Nothing was saved.`}</p>
          ) : (
            <p>{unconfirmed ? maybeSavedText(save.error?.message) : `${overpaid ? 'This would pay more than the amount due.' : save.error?.message} Nothing was saved; the match is unchanged.`}</p>
          ))}
          <div className="flex flex-wrap gap-2">
            {conflict && rebased && <Button size="sm" className={CTRL} onClick={() => save.retry()}>Save again on the latest version</Button>}
            {!conflict && !overpaid && !invalid && <Button size="sm" className={CTRL} onClick={() => save.retry()}>Try again</Button>}
            {overpaid && save.vars && <Button size="sm" variant="outline" className={CTRL} onClick={() => save.save({ ...save.vars!, allowOverpayment: true })}>Allow overpayment and try again</Button>}
            <Button size="sm" variant="ghost" className={CTRL} onClick={() => { discard(); if (form && !invalid) close() }}>Dismiss</Button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-start gap-x-4 gap-y-1">
      <MerchantDisclosure inline transactionId={t.id} subject={`the ${spokenAmount(t.amount.amount, t.amount.currency)} bank transaction of ${when}`} />
      <OrganiseDisclosure inline objectType="transaction" objectId={t.id} subject={`the ${spokenAmount(t.amount.amount, t.amount.currency)} bank transaction of ${when}${name.data ? ` matched to ${name.data}` : ''}`} />
      </div>
      {leaveDialog}
    </article>
  )
}

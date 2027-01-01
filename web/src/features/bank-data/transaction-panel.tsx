import { useId, useState, type ComponentProps, type MouseEvent, type ReactNode, type Ref } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, ChevronUp, Link2, ListPlus, Loader2, Lock, PenLine, Plus, Sparkles, WifiOff, Workflow, X, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/input'
import { CorrectionChip } from '@/components/chips'
import { Amount, DateText, InstantText, TextWithAmounts } from '@/components/formatted'
import { CategoryChip, LabelChip, MerchantMark, NamedIcon } from '@/components/marks'
import { Money } from '@/components/money'
import { PendingAtBank } from '@/components/pending-at-bank'
import { Mono } from '@/components/mono'
import { RelativeTime } from '@/components/relative-time'
import { FailedState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import { UndoUnconfirmed, useToast } from '@/components/toast'
import { ApiError, isGone } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { formatAmount, formatCount } from '@/lib/format'
import { useGhost } from '@/lib/ghost'
import { isVersionConflict, useOptimisticSave } from '@/lib/optimistic-save'
import { mayBeSaved, maybeSavedText } from '@/lib/saves'
import { toneOf } from '@/lib/tones'
import { cn } from '@/lib/utils'
import { cashFlowPrefix } from '@/features/cash-flow/api'
import { matchAction, matchQuery, refreshMatches, useCommitmentName, useMatchAgain, useOccurrence } from '@/features/matches/api'
import { paymentOf, whyNot } from '@/features/matches/choose'
import { ChooseButton } from '@/features/matches/choose-sheet'
import { plainReason } from '@/features/matches/explain'
import { reviewText } from '@/features/matches/match-card'
import { AFTER_ALL, REJECT_UNDO_ELSEWHERE, canUndo, takeBack, undoEnds, undoneToast } from '@/features/matches/undo'
import { MerchantPanel } from '@/features/merchants/transaction-merchant'
import { bankDataKey, deleteTransferMark, putTransferMark, readTransferMark, restoreTransferMark, transferMarkKey, useMerchantHistory, useTransaction, useTransferMark } from './api'
import { accountTitle } from './accounts-page'
import { useApplicationOff } from '@/features/banking/application-off'
import { accountSuperseded, shownFreshness } from '@/features/banking/diagnosis'
import type { TransactionEdits } from './edits'
import { FreshnessBadge, freshnessNote, renewedNote } from './freshness'
import { TransactionQuestion } from '@/features/assistant/question'
import { ContractSlot, RememberSlot } from './slots'
import { KIND_WORDS, payee } from './transactions-model'
import type { EditField, Editing } from './tx-editor'
import { TxMark } from './tx-mark'
import { useRules } from '@/features/sorting/api'
import { ruleName } from '@/features/sorting/rule-words'
import type { BankAccountEntry, BankTransaction, TransactionMatchLink, TransferMark, TransferMarkValue, TxKind } from './types'

/** Said wherever bank text would be: the session may see amounts and dates (bank facts) but not the bank's own words. */
export const TEXT_HIDDEN = 'Bank text hidden'
export const MATCH_HIDDEN = 'Hidden: needs commitments:read'
export const MARK_CONFLICT = 'This transfer mark changed elsewhere; showing the latest.'
/** What a refused Undo says: Ledger knows only that the mark changed since the notice, not who changed it. */
const MARK_UNDO_CHANGED = 'This transfer mark has changed since this notice.'

/** The words for a booking status. */
export function bookingLabel(t: Pick<BankTransaction, 'booking_status' | 'provider_status'>): string {
  return t.booking_status === 'pending' ? 'Pending' : t.booking_status === 'booked' ? 'Booked' : t.booking_status === 'cancelled' ? 'Cancelled' : `Status: ${t.provider_status || 'other'}`
}

/** "Booked · still reported", "Pending · no longer reported", "Booked · replaced by a booked entry". */
export function statusLine(t: BankTransaction): string {
  const reported = t.superseded_by ? 'replaced by a booked entry' : t.freshness.reported ? 'still reported' : 'no longer reported'
  return bookingLabel(t) + ' · ' + reported
}

/** The words for a payment match's state ("confirmed" becomes "Confirmed"); an unknown state keeps the server's word, spaced. */
export function matchStateLabel(state: string): string {
  const s = state.replace(/_/g, ' ')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** Everything a transfer mark changes: this transaction, the lists and their counts (Home's latest too), and money in and out. */
const MARK_KEYS = [[...bankDataKey, 'transactions'], [...cashFlowPrefix]]

/** Why Ledger left an unmarked payment out: the two proofs, and whose word the kind was. */
const RECOGNISED_WORDS = {
  person: 'Left out: you say it is one, and its other side is in another of your accounts.',
  assistant: 'Left out: the assistant reads it as one, and its other side is in another of your accounts.',
}

const MARK_WORDS: Record<TransferMarkValue, { chip: string; done: string; effect: string }> = {
  own_transfer: { chip: 'Own transfer', done: 'Marked as own transfer', effect: 'Left out of money in, money out and spending. The bank’s record is unchanged.' },
  not_own_transfer: { chip: 'Not a transfer', done: 'Marked as not a transfer', effect: 'Counted in money in, money out and spending, and no longer offered as a possible transfer.' },
}

type MarkVars = { next: TransferMarkValue | null; version: number | null; previous: TransferMarkValue | null }

/**
 * The own-transfer mark (ADR-0088) as "your change", on one line: unmarked, Mark as own transfer (and Not a transfer when
 * the cash flow offers the row as a possible pair); marked, the mark's chip and its one reversal, Remove mark. Saving shows
 * "Saving…" until the server has confirmed and the lists, counts and money in and out were read again; then a Toast
 * offers Undo, which goes back to the previous mark through the same audited API. A version conflict reloads the mark.
 * Offline the actions are disabled; stale bank data never disables them. Without connections:write it is text only.
 */
export function TransferMarkControl({ t, canWrite }: { t: BankTransaction; canWrite: boolean }) {
  const qc = useQueryClient()
  const toast = useToast()
  const online = useOnline()
  const hintId = useId()
  // A list that carries the mark (S5-API) needs no extra read; otherwise the mark is read for this one transaction.
  const carried = t.transfer_mark !== undefined
  const q = useTransferMark(t.id, !carried)
  const mark: Pick<TransferMark, 'mark' | 'version'> | null | undefined = carried ? t.transfer_mark : q.data
  const reload = () => Promise.all([transferMarkKey(t.id), [...bankDataKey, 'transaction', t.id], ...MARK_KEYS].map((queryKey) => qc.invalidateQueries({ queryKey })))
  const save = useOptimisticSave<MarkVars, TransferMark | null>({
    what: 'The transfer mark',
    queryKey: transferMarkKey(t.id),
    alsoInvalidate: [[...bankDataKey, 'transaction', t.id], ...MARK_KEYS],
    mutationFn: async (v) => (v.next ? putTransferMark(t.id, v.next, v.version) : (await deleteTransferMark(t.id, v.version!), null)),
    messages: {
      saved: (m) => (m ? MARK_WORDS[m.mark].done + '.' : 'Transfer mark removed.'),
      failed: (e) => (isVersionConflict(e) ? MARK_CONFLICT : mayBeSaved(e) ? `Transfer mark not confirmed: ${maybeSavedText(e.message)}` : `Transfer mark not saved: ${e.message}`),
    },
    onSaved: (m, v) => {
      let unanswered = false
      const undo = async () => {
        // Back to what it was: the previous mark in place of the removal this save made, or the removal of the very mark
        // it made. The server refuses either when the transaction was marked or unmarked again since.
        try {
          if (v.previous && v.next === null) await restoreTransferMark(t.id, v.previous, v.version!)
          else if (v.previous) await putTransferMark(t.id, v.previous, m?.version ?? null)
          else if (m) await deleteTransferMark(t.id, m.version)
        } catch (e) {
          if (mayBeSaved(e)) unanswered = true
          // The mark is read, to say how it stands: an earlier try that went through shows as the previous mark. This Toast
          // then closes, and its Undo with it.
          await reload()
          if (!isVersionConflict(e) && !isGone(e)) throw e
          const now = await readTransferMark(t.id).catch(() => {
            throw new UndoUnconfirmed()
          })
          if ((now?.mark ?? null) === v.previous)
            toast({ title: 'The transfer mark is as it was before', description: unanswered ? 'Undone, perhaps by your earlier try.' : 'This Undo had nothing to change.' })
          else {
            const stands = now ? `It is marked “${MARK_WORDS[now.mark].chip}” now.` : 'It is not marked now.'
            toast({ tone: 'error', title: 'Could not undo', description: `${MARK_UNDO_CHANGED} ${stands} Nothing was undone.`, duration: 10000 })
          }
          return
        }
        await reload()
      }
      toast({
        title: m ? MARK_WORDS[m.mark].done : 'Transfer mark removed',
        description: m ? MARK_WORDS[m.mark].effect : 'Counted as the bank reported it again.',
        undo,
      })
    },
  })
  const pending = save.phase === 'pending' ? save.vars : undefined
  const choose = (next: TransferMarkValue | null) => {
    if (mark === undefined) return
    save.save({ next, version: mark?.version ?? null, previous: mark?.mark ?? null })
  }
  if (!carried && q.isPending) return <Skeleton className="h-5 w-32" />
  if (!carried && q.isError)
    return (
      <span className="text-small text-status-error">
        Not loaded.{' '}
        <button type="button" className="font-medium text-link underline-offset-4 hover:underline" onClick={() => void q.refetch()}>
          Try again
        </button>
      </span>
    )
  const saved = mark?.mark ?? null
  const shown = pending ? pending.next : saved
  const disabled = !online || save.phase === 'pending'
  const action = (next: TransferMarkValue | null, label: string, name?: string) => (
    <button
      type="button"
      disabled={disabled}
      aria-describedby={!online ? hintId : undefined}
      aria-label={name && !(pending && pending.next === next) ? name : undefined}
      onClick={() => choose(next)}
      className="inline-flex min-h-11 items-center gap-1 rounded-sm text-small font-medium text-link underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:text-muted-foreground disabled:no-underline lg:min-h-7"
    >
      {pending && pending.next === next ? (
        <>
          <Loader2 aria-hidden className="size-3.5 motion-safe:animate-spin" />
          Saving…
        </>
      ) : (
        label
      )}
    </button>
  )
  const writable = canWrite && t.booking_status === 'booked'
  // "Not a transfer" answers the cash flow's pairing suggestion; a mark is reversed only by Remove mark (one way back, so
  // the marked row stays one line and never offers two equal-looking undos).
  const recognised = saved === null && !pending && t.own_transfer_left_out && t.own_transfer_left_out !== 'mark' ? t.own_transfer_left_out : null
  const offerNot = saved === null && (!!t.possible_own_transfer || !!recognised)
  return (
    <div className="space-y-1" data-testid="transfer-mark">
      {/* One line: the state, then its actions. The actions follow the saved mark, so the one pressed stays in place showing Saving… */}
      <p className="flex flex-wrap items-center gap-x-2">
        {/* Unmarked with an action offered, the action is the visible value (as in the render) so the row stays one line; the state is still read out. */}
        {shown ? <CorrectionChip>{MARK_WORDS[shown].chip}</CorrectionChip> : recognised ? <span className="text-small font-medium">Own transfer</span> : <span className={cn('text-small text-muted-foreground', writable && !pending && 'sr-only')}>Not marked</span>}
        {pending && (
          <span role="status" className="text-label font-semibold text-muted-foreground">
            Not confirmed yet
          </span>
        )}
        {writable && saved === null && !recognised && action('own_transfer', 'Mark as own transfer')}
        {writable && offerNot && action('not_own_transfer', 'Not a transfer')}
        {/* "Remove" (read out as "Remove mark"): the chip and its one way back fit beside the term on a 360 px phone. */}
        {writable && saved && action(null, 'Remove', 'Remove mark')}
      </p>
      {recognised && <p className="text-label text-muted-foreground">{RECOGNISED_WORDS[recognised]}</p>}
      {canWrite && t.booking_status !== 'booked' && <p className="text-label text-muted-foreground">Only a booked transaction can be marked.</p>}
      {canWrite && !online && (
        <p id={hintId} className="flex items-center gap-1 text-label text-muted-foreground">
          <WifiOff aria-hidden className="size-3.5" />
          Not available offline
        </p>
      )}
      {save.conflict && (
        <p role="status" className="rounded-xl border border-status-stale bg-status-stale-bg p-2 text-small text-status-stale">
          {MARK_CONFLICT}
        </p>
      )}
      {save.phase === 'failed' && !save.conflict && (
        <p role="alert" className="text-small text-status-error">
          {mayBeSaved(save.error) ? `Transfer mark not confirmed: ${maybeSavedText(save.error?.message)}` : `Transfer mark not saved: ${save.error?.message}`}
        </p>
      )}
    </div>
  )
}

/** One fact of the bank's record: the term on the left, the value on the right (wrapping under it when narrow). */
// Each row is a size container: an amount in it is fitted to the row's width.
function Fact({ term, children, mono }: { term: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="@container flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 border-b border-border py-1.5 last:border-b-0">
      <dt className="text-small text-muted-foreground">{term}</dt>
      <dd className={cn('ml-auto min-w-0 text-right text-small break-words', mono && 'font-mono text-label')}>{children}</dd>
    </div>
  )
}

/** A section of the panel: h3 under the panel's h2, h2 on the phone page where the payee is the h1. */
function SectionTitle({ id, icon: Icon, tone, level, children }: { id: string; icon: LucideIcon; tone?: string; level: 2 | 3; children: ReactNode }) {
  const H = level === 2 ? 'h2' : 'h3'
  return (
    <H id={id} className={cn('flex items-center gap-1.5 text-small font-semibold', tone)}>
      <Icon aria-hidden className="size-3.5 text-muted-foreground" />
      {children}
    </H>
  )
}

function usePaymentMatch(id: string) {
  return useQuery(matchQuery(id))
}

/** The match's commitment and due date: carried on the link (ADR-0099), else read for this one match (an older server). */
function useMatchSubject(link: TransactionMatchLink) {
  const carried = link.commitment_name !== undefined && link.due_date !== undefined
  const occ = useOccurrence(link.occurrence_id, !carried)
  const name = useCommitmentName(carried ? undefined : occ.data?.commitment_id)
  return {
    name: carried ? link.commitment_name : name.data,
    commitmentId: link.commitment_id ?? occ.data?.commitment_id,
    due: link.due_date ?? occ.data?.due_date,
  }
}

/** Whether the person can say what this payment paid. */
const canAssign = (t: BankTransaction) => !t.matches_redacted && !!t.matches && !whyNot(paymentOf(t), t.matches)

/** The commitment it paid comes first, then what is still asked; what was turned down or taken back is folded away. */
function MatchList({ t, matches, canWrite }: { t: BankTransaction; matches: TransactionMatchLink[]; canWrite: boolean }) {
  const ended = (m: TransactionMatchLink) => m.state === 'rejected' || m.state === 'reversed'
  const live = matches.filter((m) => !ended(m)).sort((a, b) => Number(b.state === 'confirmed') - Number(a.state === 'confirmed'))
  const past = matches.filter(ended)
  const block = (m: TransactionMatchLink) => <MatchBlock key={m.id} t={t} link={m} canWrite={canWrite} again={canAssign(t) && !matches.some((x) => x.occurrence_id === m.occurrence_id && !ended(x))} />
  // With nothing else to show, the ended ones stand open: folding them would leave an empty box.
  if (live.length === 0) return <>{past.map(block)}</>
  return (
    <>
      {live.map(block)}
      {past.length > 0 && (
        <details>
          <summary className="min-h-11 cursor-pointer py-2 text-small text-muted-foreground">
            {past.length === 1 ? '1 earlier suggestion, not used' : past.length + ' earlier suggestions, not used'}
          </summary>
          <div className="space-y-4 pt-2">{past.map(block)}</div>
        </details>
      )}
    </>
  )
}

/**
 * One payment match of the transaction: the commitment, its due date and the allocated amount, the engine's reason in
 * plain words (a description similarity is a hint, never proof) and, for a suggestion, Confirm and Reject.
 */
function MatchBlock({ t, link, canWrite, again }: { t: BankTransaction; link: TransactionMatchLink; canWrite: boolean; /** Nothing stands for this pair now, so it can be matched by hand. */ again: boolean }) {
  const qc = useQueryClient()
  const toast = useToast()
  const online = useOnline()
  const full = usePaymentMatch(link.id)
  const subject = useMatchSubject(link)
  const [busy, setBusy] = useState<'confirm' | 'reject' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const reason = plainReason(full.data?.reason ?? null)
  const suggested = link.state === 'suggested'
  const refresh = () => Promise.all([refreshMatches(qc), qc.invalidateQueries({ queryKey: bankDataKey })])
  const act = async (action: 'confirm' | 'reject') => {
    if (!full.data || busy) return
    setBusy(action)
    setError(null)
    try {
      const saved = await matchAction(link.id, { action, version: full.data.version })
      await refresh()
      const name = subject.name ?? 'the commitment'
      toast({
        title: action === 'confirm' ? 'Payment confirmed for ' + name : 'Rejected: ' + name,
        description: action === 'confirm' ? 'This bank transaction now counts as the payment.' : 'It will not be suggested again.' + (paymentOf(t).unusable ? '' : ' ' + AFTER_ALL),
        undoNote: action === 'reject' ? REJECT_UNDO_ELSEWHERE : undefined,
        undoEnds: undoEnds(saved),
        undo: canUndo(saved)
          ? async () => {
              try {
                await takeBack(saved)
              } finally {
                await refresh()
              }
              toast(undoneToast(saved, name))
            }
          : undefined,
      })
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === 'version_conflict'
          ? 'Not saved: this match changed elsewhere; showing the latest.'
          : mayBeSaved(e)
            ? `Not confirmed: ${maybeSavedText((e as Error).message)}`
            : `Not saved: ${(e as Error).message}`,
      )
      await refresh()
    } finally {
      setBusy(null)
    }
  }
  const afterAll = useMatchAgain({ occurrence_id: link.occurrence_id, transaction_id: t.id }, canWrite && again && link.state === 'rejected' && !!full.data && !canUndo(full.data))
  return (
    <div className="space-y-2" data-testid="match-block" data-state={link.state}>
      {/* A size container: the amount is fitted to this block, not to a wider ancestor. */}
      <p className="@container text-small font-semibold">
        {subject.name ?? <span className="text-muted-foreground">Commitment</span>}
        {subject.due && (
          <>
            {' · due '}
            <DateText value={subject.due} />
          </>
        )}
        {' · '}
        <Money amount={link.amount.amount} currency={link.amount.currency} size="inline" fit />
      </p>
      {/* One paragraph: the state, the engine's reason and, for a suggestion, that a similarity is a hint, never proof. Run
          together, the lines share their ends, which keeps Confirm and Reject above the fold on a laptop (1440x900). */}
      <p className="text-small">
        <span className="font-medium">{matchStateLabel(link.state)}</span>
        {full.data?.pending && !full.data.needs_review && <> · <PendingAtBank /></>}
        {full.data?.needs_review && <span className="font-medium text-status-error"> · needs review: {reviewText(full.data).text}</span>}
        {full.data && reason.lines.length > 0 && <span className="text-muted-foreground"> · {reason.lines.map((l) => l.text).join(' ')}</span>}
        {full.data && reason.verbatim && <span className="text-muted-foreground"> · {reason.verbatim}</span>}
        {suggested && (
          <span className="text-muted-foreground">
            {full.data && (reason.lines.length > 0 || reason.verbatim) ? ' ' : ' · '}
            {/* The server's hint is an English sentence; this rewrite matches its exact wording, and any other wording is shown as it is. */}
            {reason.hint ? reason.hint.replace(/^The description looks (\d+)% similar\. That is a hint, not proof\.$/, 'Description $1% similar: a hint, never proof.') : 'A similar description or amount is a hint, never proof.'}
          </span>
        )}
      </p>
      {suggested && t.booking_status === 'pending' && (
        <p className="text-small text-muted-foreground">The bank has not booked it yet. Confirm it and it counts as paid, marked as pending at the bank.</p>
      )}
      {suggested && canWrite && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={!online || !full.data || !!busy} onClick={() => void act('confirm')}>
            {busy === 'confirm' ? 'Saving…' : 'Confirm'}
          </Button>
          <Button size="sm" variant="outline" disabled={!online || !full.data || !!busy} onClick={() => void act('reject')}>
            {busy === 'reject' ? 'Saving…' : 'Reject'}
          </Button>
          {!online && <span className="text-label text-muted-foreground">Not available offline</span>}
        </div>
      )}
      {error && (
        <p role="alert" className="text-small text-status-error">
          {error}
        </p>
      )}
      {/* Once Undo is over, the way back is a new match (C-HAND-2). */}
      <ChooseButton when={afterAll.offer} start={{ occurrenceId: link.occurrence_id, payment: paymentOf(t) }} offline={!online}>
        Match it after all…
      </ChooseButton>
      {afterAll.instead && <p data-testid="again" className="text-small text-muted-foreground">{afterAll.instead}</p>}
      <p className="flex flex-wrap gap-x-4 text-small">
        <Link
          to="/matches"
          search={{ occurrence: link.occurrence_id, ...(link.state === 'confirmed' ? { view: 'confirmed' as const } : {}) }}
          className="inline-flex items-center font-medium text-link underline-offset-4 hover:underline"
        >
          Open in Review
          <ChevronRight aria-hidden className="size-3.5" />
        </Link>
        {subject.commitmentId && (
          <Link to="/commitments/$id" params={{ id: subject.commitmentId }} className="inline-flex items-center font-medium text-link underline-offset-4 hover:underline">
            The commitment
            <ChevronRight aria-hidden className="size-3.5" />
          </Link>
        )}
      </p>
    </div>
  )
}

/**
 * The transaction panel (mock 1b, ADR-0121): what it was and what a person can change first (title, category, labels,
 * merchant, type, the payment of a fee), who sorted it, the commitment it paid, then the bank's own record, untouched.
 * The same content is the side panel of the list and the phone's /transactions/:id page (level 1 there).
 */
export function TransactionPanel({
  id,
  placeholder,
  accounts,
  accountsUnknown,
  level = 2,
  place,
  onStep,
  onClose,
  headingRef,
  edits,
  editing,
  onEdit,
}: {
  id: string
  /** The list's copy, shown at once while the transaction is read again. */
  placeholder?: BankTransaction
  accounts: BankAccountEntry[]
  /** Set while not all accounts are there: this transaction's account, and so its bank, may not be known. */
  accountsUnknown?: 'loading' | 'unreadable'
  level?: 1 | 2
  /** Where it stands in the list; left out when the list does not have it. */
  place?: { at: number; of?: number }
  /** The transaction before (-1) or after (1) it in the list; undefined at an end. */
  onStep?: (by: -1 | 1) => (() => void) | undefined
  onClose: () => void
  headingRef?: Ref<HTMLHeadingElement>
  edits: TransactionEdits
  editing: Editing | null
  onEdit: (e: Editing) => void
}) {
  useGhost() // the payee hides its amounts in Ghost mode
  const q = useTransaction(id, placeholder)
  const bank = useApplicationOff()
  const me = useMe()
  const online = useOnline()
  const grants = me.data?.grants
  const headingId = useId()
  const H = level === 1 ? 'h1' : 'h2'
  const step = (by: -1 | 1, name: string, Icon: typeof ChevronUp) => {
    const go = onStep?.(by)
    return (
      <button type="button" aria-label={name} aria-disabled={!go} onClick={go} className={cn(HEAD_BUTTON, !go && 'cursor-default opacity-40 hover:bg-transparent')}>
        <Icon aria-hidden className="size-4" />
      </button>
    )
  }
  const head = (
    <div className="flex flex-wrap items-center justify-end gap-1 rounded-t-[calc(var(--radius-card)-1px)] border-b border-border bg-secondary py-1.5 pr-2 pl-4 text-secondary-foreground sm:pl-5">
      <p className="mr-auto text-small font-semibold" data-testid="panel-place">
        {level === 1 ? 'Transaction' : 'Selected'}
        {place && (
          <>
            {' · '}
            {place.at}
            {place.of !== undefined && <> of {formatCount(place.of)}</>}
          </>
        )}
      </p>
      {onStep && step(-1, 'Previous transaction', ChevronUp)}
      {onStep && step(1, 'Next transaction', ChevronDown)}
      <button type="button" aria-label="Close the transaction" onClick={onClose} className={HEAD_BUTTON}>
        <X aria-hidden className="size-4" />
      </button>
    </div>
  )
  if (!q.data)
    return (
      <>
        {head}
        {q.isError ? (
          <div className="space-y-3 p-4 sm:p-5">
            <H ref={headingRef} tabIndex={-1} id={headingId} className="text-heading font-semibold focus:outline-none">
              Transaction
            </H>
            <FailedState bare title="Transaction not loaded" error={q.error} onRetry={() => void q.refetch()} />
          </div>
        ) : (
          <div role="status" className="space-y-3 p-4 sm:p-5">
            <span className="sr-only">Loading the transaction…</span>
            {/* On the phone's own page this is the page's heading; the side panel sits under the page's. */}
            {level === 1 && <h1 data-heading-pending="" className="text-heading font-semibold">Transaction</h1>}
            <Skeleton className="h-10 w-2/3" />
            <Skeleton className="h-8 w-1/3" />
            <Skeleton className="h-40 w-full" />
          </div>
        )}
      </>
    )
  const t = q.data
  const p = t.presentation
  const account = accounts.find((a) => a.id === t.account_id)
  const why = account || !accountsUnknown ? bank.reason(account?.connection_id) : (`accounts_${accountsUnknown}` as const)
  const connection = bank.of(account?.connection_id)
  const freshness = shownFreshness(
    { state: t.freshness.state, last_success_at: t.freshness.account_last_success_at, last_attempt_at: account?.freshness.last_attempt_at ?? null },
    account?.freshness.last_error?.kind,
    connection,
  )
  const note = account && connection && accountSuperseded(account, connection) ? renewedNote(t.freshness.account_last_success_at) : freshnessNote(freshness, why)
  const writes = holds(grants, 'organisation:write')
  const canOrganise = online && writes
  const canName = canOrganise && !p.redacted
  const readsMerchant = holds(grants, 'merchants:read')
  const canMerchant = online && holds(grants, 'merchants:write')
  const section = level === 1 ? 2 : 3
  const opener = (field: EditField) => ({
    'aria-haspopup': 'dialog' as const,
    'aria-expanded': editing?.id === t.id && editing.field === field,
    'data-edit': field,
    onClick: (e: MouseEvent<HTMLButtonElement>) => onEdit({ id: t.id, field, from: e.currentTarget }),
  })
  // A mark, or a question about one, stands with the values above; else marking it is one of the rarer actions below.
  const asked = !!t.transfer_mark || !!t.possible_own_transfer || !!t.own_transfer_left_out
  const transfer = (
    <Line term="Own transfer">
      <TransferMarkControl t={t} canWrite={holds(grants, 'connections:write')} />
    </Line>
  )
  return (
    <article aria-labelledby={headingId} data-testid="transaction-panel" data-transaction-id={t.id}>
      {head}
      <div className="space-y-4 p-4 sm:p-5">
        {/* A size container: narrower than 15rem (a phone or the side panel at 200 % text) the title takes a line of its
            own under the tile, so it never breaks inside a word; the figure fits the header, not the viewport. */}
        <header className="space-y-3 @container">
          <div className="flex items-start gap-3 @max-[15rem]:flex-wrap">
            <TxMark t={t} size="lg" />
            <div className="min-w-0 flex-1 @max-[15rem]:order-last @max-[15rem]:basis-full">
              <H ref={headingRef} tabIndex={-1} id={headingId} className="text-stat leading-7 font-semibold tracking-tight [overflow-wrap:anywhere] focus:outline-none">
                {payee(t)}
              </H>
              <p className="text-small text-muted-foreground">
                <DateText value={t.date} />
                {p.branch && ' · ' + p.branch.value}
                {t.booking_status !== 'booked' && (
                  <>
                    {' · '}
                    <span className="font-semibold text-status-stale">{bookingLabel(t)}</span>
                  </>
                )}
              </p>
            </div>
            {canName && (
              <button type="button" aria-label="Change the title" {...opener('title')} className="-mt-1 -mr-2 ml-auto grid size-11 shrink-0 place-items-center rounded-xl text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:size-8">
                <PenLine aria-hidden className="size-4" />
              </button>
            )}
          </div>
          <Money amount={t.amount.amount} currency={t.amount.currency} size="tile" signed direction className="block" />
        </header>

        <TransactionQuestion t={t} />

        <dl className="@container space-y-1">
          <Line term="Category">
            {!me.data ? (
              me.isPending ? <Skeleton className="h-7 w-24" /> : <span className="text-status-error">Not loaded</span>
            ) : t.category_redacted ? (
              <span className="text-muted-foreground" title="Needs the organisation:read grant">Hidden for your role</span>
            ) : canOrganise ? (
              <button type="button" aria-label={p.category ? 'Category: ' + p.category.name + '. Change it' : 'Choose a category'} {...opener('category')} className={SELECTOR}>
                {p.category ? <CategoryChip category={p.category} /> : <span className="text-muted-foreground">Choose a category</span>}
                <ChevronDown aria-hidden className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
              </button>
            ) : p.category ? (
              <CategoryChip category={p.category} />
            ) : (
              <span className="text-muted-foreground">None</span>
            )}
          </Line>
          {!t.category_redacted && (
            <Line term="Labels">
              {p.labels.map((l) => (
                <LabelChip key={l.id} label={l} onRemove={canOrganise ? () => edits.removeLabel(t, l) : undefined} />
              ))}
              {canOrganise ? (
                <button type="button" {...opener('labels')} className="inline-flex min-h-6 items-center gap-1 rounded-chip border border-dashed border-border-control px-2 text-xs font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-lg:min-h-9">
                  <Plus aria-hidden className="size-3.5" />
                  Add label
                </button>
              ) : (
                p.labels.length === 0 && <span className="text-muted-foreground">None</span>
              )}
            </Line>
          )}
          {readsMerchant && <MerchantLine t={t} canWrite={canMerchant} opener={opener('merchant')} />}
          <FeeLines t={t} canWrite={canName} opener={opener('fee')} />
          {asked && transfer}
        </dl>
        {writes && !online && (
          <p className="flex items-center gap-1 text-label text-muted-foreground">
            <WifiOff aria-hidden className="size-3.5" />
            Changes are not available offline.
          </p>
        )}

        <HowSorted t={t} canWrite={canOrganise} edits={edits} />
        <RememberSlot t={t} />

        {t.matches && t.matches.length > 0 && !t.matches_redacted && (
          <section aria-labelledby={headingId + '-match'} className="space-y-2">
            <SectionTitle level={section} id={headingId + '-match'} icon={Link2}>
              Commitment
            </SectionTitle>
            <div className="space-y-4 rounded-xl border border-dashed border-status-upcoming p-3">
              <MatchList t={t} matches={t.matches} canWrite={holds(grants, 'commitments:write')} />
              <ChooseButton link when={canAssign(t) && holds(grants, 'commitments:write')} start={{ payment: paymentOf(t) }} offline={!online} className="-ml-3">
                Paid another commitment…
              </ChooseButton>
            </div>
          </section>
        )}
        <ContractSlot t={t} />

        <section aria-labelledby={headingId + '-bank'} className="space-y-1.5 rounded-xl bg-muted p-3">
          <SectionTitle level={section} id={headingId + '-bank'} icon={Lock}>
            What the bank reported
          </SectionTitle>
          {t.bank_text_redacted ? (
            <p className="text-small text-muted-foreground">
              <span data-testid="bank-text-hidden">{TEXT_HIDDEN}</span>: needs banking:read. Amounts, dates and identifiers are bank facts and stay visible.
            </p>
          ) : (
            <BankText t={t} />
          )}
          <p className="text-xs text-muted-foreground">
            {t.booking_date ? (
              <>
                {bookingLabel(t)} <DateText value={t.booking_date} />
              </>
            ) : (
              bookingLabel(t)
            )}
            {' · '}
            {account ? accountTitle(account) + ', ' + account.institution.name : 'Unknown account'}
            {t.freshness.account_last_success_at && (
              <>
                {' · fetched '}
                <RelativeTime value={t.freshness.account_last_success_at} />
              </>
            )}
            . Your changes never touch it.
          </p>
          {(t.superseded_by || !t.freshness.reported) && (
            <p className="text-xs font-medium">
              {statusLine(t)}
              {t.superseded_by && (
                <>
                  {' '}
                  <Link to="/transactions/$id" params={{ id: t.superseded_by }} search={(s) => s} className="font-medium text-link underline-offset-4 hover:underline">
                    Open the booked entry
                  </Link>
                </>
              )}
            </p>
          )}
          {freshness !== 'fresh' && (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <FreshnessBadge state={freshness} why={why} />
              {note}
            </p>
          )}
          <BankFacts t={t} account={account} />
        </section>

        {readsMerchant && p.merchant?.id && <Lately t={t} merchantId={p.merchant.id} level={section} />}

        <section aria-labelledby={headingId + '-more'} className="border-t border-border pt-3">
          <SectionTitle level={section} id={headingId + '-more'} icon={ListPlus}>
            More about it
          </SectionTitle>
          <dl className="@container mt-1">
            <KindLine t={t} canWrite={canOrganise} edits={edits} />
            {!asked && transfer}
            {(t.matches === null || t.matches_redacted) && (
              <Line term="Commitment">
                <span className="text-muted-foreground" title="Which commitment this transaction paid is a payment-match decision">
                  {MATCH_HIDDEN}
                </span>
              </Line>
            )}
            {t.matches?.length === 0 && !t.matches_redacted && (
              <Line term="Commitment">
                <span className="text-small text-muted-foreground">Paid none of yours</span>
                <ChooseButton when={canAssign(t) && holds(grants, 'commitments:write')} start={{ payment: paymentOf(t) }} offline={!online}>
                  Paid a commitment…
                </ChooseButton>
              </Line>
            )}
            {readsMerchant && <MerchantSourceLine t={t} canWrite={canMerchant} />}
          </dl>
        </section>
      </div>
    </article>
  )
}

const HEAD_BUTTON =
  'grid size-11 shrink-0 place-items-center rounded-lg hover:bg-surface/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring lg:size-8'
const SELECTOR =
  'flex min-h-9 w-full items-center gap-2 rounded-xl border border-border-control px-2.5 py-1 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-lg:min-h-11'
const QUIET_LINK =
  'inline-flex min-h-6 items-center rounded-sm text-small font-medium text-link underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-lg:min-h-11'

/** One value a person can change: the term on the left, the value beside it (under it where the list is narrow). */
function Line({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1 py-1 @max-[17rem]:grid-cols-1">
      <dt className="text-small text-muted-foreground">{term}</dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm">{children}</dd>
    </div>
  )
}

type Opener = Pick<ComponentProps<'button'>, 'aria-haspopup' | 'aria-expanded' | 'onClick'>

function MerchantLine({ t, canWrite, opener }: { t: BankTransaction; canWrite: boolean; opener: Opener }) {
  const m = t.presentation.merchant
  const shown = m ? (
    <>
      <MerchantMark merchant={m} category={t.presentation.category} size="sm" />
      <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{m.name}</span>
    </>
  ) : (
    <span className="text-muted-foreground">{canWrite ? 'Choose a merchant' : 'None known'}</span>
  )
  return (
    <Line term="Merchant">
      {canWrite ? (
        <button type="button" aria-label={m ? 'Merchant: ' + m.name + '. Change it' : 'Choose a merchant'} {...opener} className={SELECTOR}>
          {shown}
          <ChevronDown aria-hidden className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
        </button>
      ) : (
        shown
      )}
    </Line>
  )
}

/** Where the merchant's name comes from, with the source's own attribution, and the merchant's own category and labels. */
function MerchantSourceLine({ t, canWrite }: { t: BankTransaction; canWrite: boolean }) {
  const m = t.presentation.merchant
  const [open, setOpen] = useState(false)
  const region = useId()
  return (
    <Line term="Merchant">
      {m && <span className="text-small text-muted-foreground">{m.origin === 'user' ? 'Chosen by you' : 'Named by ' + giver({ origin: m.origin, source: m.source }, () => '')}</span>}
      <button type="button" aria-expanded={open} aria-controls={region} onClick={() => setOpen(!open)} className={QUIET_LINK}>
        {open ? 'Hide how it was found' : 'How it was found'}
      </button>
      <div id={region} hidden={!open} className="basis-full">
        {open && <MerchantPanel transactionId={t.id} canWrite={canWrite} />}
      </div>
    </Line>
  )
}

function KindLine({ t, canWrite, edits }: { t: BankTransaction; canWrite: boolean; edits: TransactionEdits }) {
  const { kind } = t.presentation
  const id = useId()
  if (!canWrite) return kind ? <Line term="Type">{KIND_WORDS[kind.value as TxKind] ?? kind.value}</Line> : null
  return (
    <Line term="Type">
      <label htmlFor={id} className="sr-only">
        Type of payment
      </label>
      <Select id={id} value={kind?.value ?? ''} onChange={(e) => edits.setKind(t, (e.target.value || null) as TxKind | null)}>
        <option value="" disabled={!kind || kind.inherited}>
          {kind ? 'Not set' : 'Choose a type'}
        </option>
        {Object.entries(KIND_WORDS).map(([k, words]) => (
          <option key={k} value={k}>
            {words}
          </option>
        ))}
      </Select>
    </Line>
  )
}

/** One transaction by its title, read when the list has not given it. */
function OtherTransaction({ id }: { id: string }) {
  useGhost() // the payee's title hides its amounts in Ghost mode
  const q = useTransaction(id)
  return (
    <Link to="/transactions/$id" params={{ id }} search={(s) => s} replace resetScroll={false} className="inline-flex min-w-0 flex-wrap items-baseline gap-x-2 font-medium text-link underline-offset-4 hover:underline">
      <span className="[overflow-wrap:anywhere]">{q.data ? payee(q.data) : q.isError ? 'A payment that could not be loaded' : 'Loading…'}</span>
      {q.data && <Money amount={q.data.amount.amount} currency={q.data.amount.currency} signed size="inline" className="text-small text-muted-foreground" />}
    </Link>
  )
}

/** A fee names its payment, and a payment its fees. */
function FeeLines({ t, canWrite, opener }: { t: BankTransaction; canWrite: boolean; opener: Opener }) {
  const { fee_of, fees, kind } = t.presentation
  return (
    <>
      {(fee_of || kind?.value === 'fee') && (
        <Line term="Fee of">
          {fee_of?.id ? <OtherTransaction id={fee_of.id} /> : <span className="text-muted-foreground">{fee_of ? 'No payment' : 'Not known'}</span>}
          {canWrite && (
            <button type="button" aria-label="Change the payment this is a fee of" {...opener} className={cn(QUIET_LINK, 'text-xs')}>
              {fee_of ? 'Change' : 'Choose the payment'}
            </button>
          )}
        </Line>
      )}
      {fees.length > 0 && (
        <Line term={fees.length === 1 ? 'Its fee' : 'Its fees'}>
          <ul className="space-y-0.5">
            {fees.map((id) => (
              <li key={id}>
                <OtherTransaction id={id} />
              </li>
            ))}
          </ul>
        </Line>
      )}
    </>
  )
}

const LOOKUP = 'a merchant source'
/** An automatic value of origin "rule" came from a sorting rule ("rule:<id>") or from the commitment it paid ("commitment:<id>"). */
const commitmentOf = (v: { source: string }) => (v.source.startsWith('commitment:') ? v.source.slice('commitment:'.length) : undefined)

/** "your rule Voltra, under 15.00 EUR", "your commitment Rent", "the assistant": who gave an automatic value, never by an identifier. */
function giver(v: { origin: string; source: string }, names: Names) {
  if (v.origin !== 'rule') return v.origin === 'lookup' ? LOOKUP : 'the assistant'
  const name = names(v)
  return (commitmentOf(v) ? 'your commitment' : 'your rule') + (name ? ' ' + name : '')
}
type Names = (v: { source: string }) => string

/** The rule in words, or the commitment's name, behind a value; read only when one on screen came from either; "" while unknown. */
function useSourceNames(values: { origin: string; source: string }[]): Names {
  const rules = useRules(values.some((v) => v.origin === 'rule' && v.source.startsWith('rule:'))).data
  const id = values.map(commitmentOf).find((x) => x !== undefined)
  const commitment = useCommitmentName(id).data
  return (v) => {
    if (commitmentOf(v)) return commitmentOf(v) === id ? (commitment ?? '') : ''
    const r = rules?.find((x) => 'rule:' + x.id === v.source)
    return r ? ruleName(r, r.merchant_name) : ''
  }
}

/**
 * Where the values that Ledger set come from, each with its Undo: a value taken back is not set again by itself. What a
 * person chose is theirs, and is named in one line.
 */
function HowSorted({ t, canWrite, edits }: { t: BankTransaction; canWrite: boolean; edits: TransactionEdits }) {
  const p = t.presentation
  type Value = { origin: string; source: string; inherited?: boolean }
  const all: { what: string; v: Value | null; undo?: () => void }[] = [
    { what: 'Category', v: p.category, undo: () => edits.resetCategory(t) },
    ...p.labels.map((l) => ({ what: 'Label ' + l.name, v: l, undo: () => edits.removeLabel(t, l) })),
    { what: 'Title', v: p.title, undo: () => edits.resetTitle(t) },
    { what: 'Branch', v: p.branch, undo: () => edits.resetBranch(t) },
    { what: 'Type', v: p.kind, undo: () => edits.setKind(t, null) },
    { what: 'Fee link', v: p.fee_of, undo: () => edits.setFeeOf(t, undefined) },
    // Which source named the shop is said under "More about it".
    { what: 'Merchant', v: p.merchant?.origin === 'lookup' ? null : p.merchant },
  ]
  const auto = all.filter((x) => x.v && x.v.origin !== 'user' && x.v.origin !== 'fallback')
  const own = all.filter((x) => x.v?.origin === 'user')
  const names = useSourceNames(auto.map((x) => x.v!))
  const lower = (what: string) => what.charAt(0).toLowerCase() + what.slice(1)
  if (auto.length === 0 && own.length === 0) return null
  const lead = p.category?.origin
  // One line per giver, then what it set: a rule often sets five values. The heading has named the first already.
  const givers = new Map<string, typeof auto>()
  for (const x of auto) {
    const v = x.v!
    const said = v.origin === lead && !v.inherited
    const from = said ? (v.origin === 'rule' ? names(v) : '') : 'Set by ' + giver(v, names) + (v.inherited ? ', from the pending entry' : '')
    givers.set(from, [...(givers.get(from) ?? []), x])
  }
  const Icon = lead === 'rule' ? Workflow : auto.length > 0 && lead !== 'user' ? Sparkles : PenLine
  return (
    <div className="flex items-start gap-2.5 rounded-xl bg-manual-bg p-3 text-small" data-testid="how-sorted">
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-manual" />
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="font-semibold">{lead === 'rule' ? (commitmentOf(p.category!) ? 'Sorted by your commitment' : 'Sorted by your rule') : lead === 'model' ? 'Sorted by the assistant' : lead === 'user' ? 'Sorted by you' : auto.length > 0 ? 'Filled in for you' : 'Changed by you'}</p>
        {[...givers].map(([from, values]) => (
          <div key={from}>
            {from && <p className="[overflow-wrap:anywhere]">{from}</p>}
            <ul className="flex flex-wrap gap-x-4">
              {values.map((x) => (
                <li key={x.what} className="flex min-w-0 items-baseline gap-x-1.5">
                  <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{x.what}</span>
                  {canWrite && x.undo && !x.v!.inherited && (
                    <button type="button" onClick={x.undo} className={cn(QUIET_LINK, 'max-lg:min-h-8')}>
                      Undo<span className="sr-only"> the {lower(x.what)}</span>
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
        {own.length > 0 && <p className="text-muted-foreground">Yours: {own.map((x) => lower(x.what)).join(', ')}. Nothing changes that by itself.</p>}
      </div>
    </div>
  )
}

/** The bank's own words, as they came. In Ghost mode every number but a date is dots: a bank writes amounts in many ways. */
function BankText({ t }: { t: BankTransaction }) {
  if (!t.counterparty && !t.description) return <p className="text-small text-muted-foreground">The bank gave no text.</p>
  return (
    <div className="space-y-1 font-mono text-xs leading-5 [overflow-wrap:anywhere]" data-testid="bank-text">
      {t.counterparty && (
        <p>
          <TextWithAmounts text={t.counterparty} every />
        </p>
      )}
      {t.description && (
        <p>
          <TextWithAmounts text={t.description} every />
        </p>
      )}
    </div>
  )
}

/** The newest payments at the same merchant as bars, the oldest first. The figures are the bank's. */
function Lately({ t, merchantId, level }: { t: BankTransaction; merchantId: string; level: 2 | 3 }) {
  const grants = useMe().data?.grants
  const id = useId()
  const ghost = useGhost()
  const q = useMerchantHistory(merchantId, holds(grants, 'connections:read'))
  const name = t.presentation.merchant!.name
  const items = (q.data?.items ?? []).filter((x) => x.amount.currency === t.amount.currency).slice(0, 6).reverse()
  if (items.length < 2) return null
  const size = (x: BankTransaction) => Math.abs(Number(x.amount.amount))
  const most = Math.max(...items.map(size))
  const H = level === 2 ? 'h2' : 'h3'
  return (
    <section aria-labelledby={id}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <H id={id} className="text-small font-semibold">
          At {name} lately
        </H>
        <Link to="/transactions" search={{ merchant_id: merchantId }} className={cn(QUIET_LINK, 'gap-0.5')}>
          All{!q.data!.more && ' ' + q.data!.items.length}
          <span className="sr-only"> payments at {name}</span>
          <ChevronRight aria-hidden className="size-3.5" />
        </Link>
      </div>
      <ul className="mt-2 grid grid-cols-[repeat(auto-fit,minmax(3.25rem,1fr))] items-end gap-1 text-center" data-testid="lately">
        {items.map((x) => {
          const c = x.presentation.category
          return (
            <li key={x.id} className="min-w-0">
              {/* Ghost mode: bars of one height, or their proportion would tell the amounts. */}
              <span aria-hidden className="grid h-16 items-end">
                <span className={cn('mx-auto w-6 rounded-t', toneOf(c?.color).fill)} style={{ height: ghost ? '50%' : Math.max(3, Math.round((size(x) / most) * 100)) + '%' }} />
              </span>
              <span className="mt-1 block text-label tabular-nums">
                <span aria-hidden>{formatAmount(x.amount.amount.replace(/^-/, ''))}</span>
                <span className="sr-only">
                  {x.date}: <Amount amount={x.amount.amount} currency={x.amount.currency} />
                  {c && ', ' + c.name}
                </span>
              </span>
              <span className="mx-auto grid h-4 place-items-center">
                <NamedIcon name={c?.icon} className={cn('size-3.5', toneOf(c?.color).ink)} fallback={<span aria-hidden className={cn('size-2 rounded-full', toneOf(c?.color).fill)} />} />
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** Everything else the bank gave, and where it came from: the dates, the amounts, the provider and its identifiers. */
function BankFacts({ t, account }: { t: BankTransaction; account?: BankAccountEntry }) {
  const [open, setOpen] = useState(false)
  const region = useId()
  return (
    <>
      <button type="button" aria-expanded={open} aria-controls={region} onClick={() => setOpen(!open)} className={cn(QUIET_LINK, 'gap-0.5 text-xs')}>
        <ChevronRight aria-hidden className={cn('size-3.5 motion-safe:transition-transform', open && 'rotate-90')} />
        Every detail
      </button>
      <div id={region} hidden={!open}>
        {open && (
          <dl>
            <Fact term="Booked on">{t.booking_date ? <DateText value={t.booking_date} /> : '—'}</Fact>
            <Fact term="Value date">{t.value_date ? <DateText value={t.value_date} /> : '—'}</Fact>
            {t.transaction_date && (
              <Fact term="Transaction date">
                <DateText value={t.transaction_date} />
              </Fact>
            )}
            <Fact term="Amount">
              <Money amount={t.amount.amount} currency={t.amount.currency} signed fit alignEnd />
            </Fact>
            {t.instructed_amount && (
              <Fact term="Instructed amount">
                <Money amount={t.instructed_amount.amount} currency={t.instructed_amount.currency} fit alignEnd />
              </Fact>
            )}
            <Fact term="Status">{statusLine(t)}</Fact>
            <Fact term="Provider">
              <Mono>{t.provenance.provider}</Mono>
            </Fact>
            <Fact term="Account">
              {account ? (
                <Link to="/accounts/$id" params={{ id: account.id }} className="font-medium text-link underline-offset-4 hover:underline">
                  {accountTitle(account)} ({account.institution.name})
                </Link>
              ) : (
                <Mono>{t.provenance.account_id}</Mono>
              )}
            </Fact>
            <Fact term="Recognised by">{t.provenance.key_kind === 'entry_reference' ? 'the provider’s entry reference' : 'a reference from its content'}</Fact>
            <Fact term="Entry reference">{t.provenance.entry_reference ? <Mono className="break-all">{t.provenance.entry_reference}</Mono> : '—'}</Fact>
            <Fact term="Provider ID">{t.provenance.provider_transaction_id ? <Mono className="break-all">{t.provenance.provider_transaction_id}</Mono> : '—'}</Fact>
            <Fact term="Ledger ID">
              <Mono className="break-all">{t.id}</Mono>
            </Fact>
            <Fact term="First imported">
              <InstantText value={t.provenance.imported_at} wrap />
            </Fact>
            <Fact term="Last reported">
              <InstantText value={t.freshness.last_seen_at} wrap />
            </Fact>
          </dl>
        )}
      </div>
    </>
  )
}

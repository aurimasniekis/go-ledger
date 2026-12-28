import { useId, useState, type ReactNode, type Ref } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeftRight, ChevronRight, CircleCheck, Landmark, Loader2, PenLine, Sparkles, WifiOff, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Chip, CorrectionChip } from '@/components/chips'
import { DateText, InstantText } from '@/components/formatted'
import { Money } from '@/components/money'
import { Mono } from '@/components/mono'
import { RelativeTime } from '@/components/relative-time'
import { SheetContent } from '@/components/sheet'
import { GuardedSheet } from '@/components/sheet-guard'
import { FailedState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import { UndoUnconfirmed, useToast } from '@/components/toast'
import { ApiError, isGone } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { isVersionConflict, useOptimisticSave } from '@/lib/optimistic-save'
import { mayBeSaved, maybeSavedText } from '@/lib/saves'
import { cn } from '@/lib/utils'
import { cashFlowPrefix } from '@/features/cash-flow/api'
import { matchAction, matchQuery, refreshMatches, useCommitmentName, useOccurrence } from '@/features/matches/api'
import { plainReason } from '@/features/matches/explain'
import { REJECT_UNDO_ELSEWHERE, canUndo, takeBack, undoEnds, undoneToast } from '@/features/matches/undo'
import { MerchantPanel } from '@/features/merchants/transaction-merchant'
import { TransactionQuestion } from '@/features/assistant/question'
import { useObjectOrganisation } from '@/features/organisation/api'
import { ORGANISE_LOSES, OrganisePanel } from '@/features/organisation/organise-panel'
import { bankDataKey, deleteTransferMark, putTransferMark, readTransferMark, restoreTransferMark, transferMarkKey, useTransaction, useTransferMark } from './api'
import { accountTitle } from './accounts-page'
import { useApplicationOff } from '@/features/banking/application-off'
import { accountSuperseded, shownFreshness } from '@/features/banking/diagnosis'
import { FreshnessBadge, freshnessNote, renewedNote } from './freshness'
import { payee, payeeInitials } from './transactions-model'
import type { BankAccountEntry, BankTransaction, TransactionMatchLink, TransferMark, TransferMarkValue } from './types'

/** Said wherever bank text would be: the session may see amounts and dates (bank facts) but not the bank's own words. */
export const TEXT_HIDDEN = 'Bank text hidden'
export const TEXT_HIDDEN_WHY = 'Bank text hidden: needs banking:read'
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

const MARK_WORDS: Record<TransferMarkValue, { chip: string; done: string; effect: string }> = {
  own_transfer: { chip: 'Own transfer', done: 'Marked as own transfer', effect: 'Left out of money in and money out. The bank’s record is unchanged.' },
  not_own_transfer: { chip: 'Not a transfer', done: 'Marked as not a transfer', effect: 'Counted in money in and money out, and no longer offered as a possible transfer.' },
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
  const offerNot = saved === null && !!t.possible_own_transfer
  return (
    <div className="space-y-1" data-testid="transfer-mark">
      {/* One line: the state, then its actions. The actions follow the saved mark, so the one pressed stays in place showing Saving… */}
      <p className="flex flex-wrap items-center justify-end gap-x-2">
        {/* Unmarked with an action offered, the action is the visible value (as in the render) so the row stays one line; the state is still read out. */}
        {shown ? <CorrectionChip>{MARK_WORDS[shown].chip}</CorrectionChip> : <span className={cn('text-small text-muted-foreground', writable && !pending && 'sr-only')}>Not marked</span>}
        {pending && (
          <span role="status" className="text-label font-semibold text-muted-foreground">
            Not confirmed yet
          </span>
        )}
        {writable && saved === null && action('own_transfer', 'Mark as own transfer')}
        {writable && offerNot && action('not_own_transfer', 'Not a transfer')}
        {/* "Remove" (read out as "Remove mark"): the chip and its one way back fit beside the term on a 360 px phone. */}
        {writable && saved && action(null, 'Remove', 'Remove mark')}
      </p>
      {canWrite && t.booking_status !== 'booked' && <p className="text-right text-label text-muted-foreground">Only a booked transaction can be marked.</p>}
      {canWrite && !online && (
        <p id={hintId} className="flex items-center justify-end gap-1 text-label text-muted-foreground">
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

// One line per change: the term and the value with its action share a centre line. The value keeps its natural width (no
// flex-1), so at large text it wraps under the term rather than overflow.
function Mine({ term, children, wide }: { term: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 py-0.5 lg:min-h-7">
      <dt className="text-small text-muted-foreground">{term}</dt>
      <dd className={cn('ml-auto max-w-full min-w-0 text-right text-small', wide && 'w-full')}>{children}</dd>
    </div>
  )
}

/** A section of the panel: h3 under the panel's h2, h2 on the phone page where the payee is the h1. */
function SectionTitle({ id, icon: Icon, tone, level, children }: { id: string; icon: typeof Landmark; tone?: string; level: 2 | 3; children: ReactNode }) {
  const H = level === 2 ? 'h2' : 'h3'
  return (
    <H id={id} className={cn('flex items-center gap-1.5 text-label font-semibold tracking-wider uppercase', tone ?? 'text-muted-foreground')}>
      <Icon aria-hidden className="size-3.5" />
      {children}
    </H>
  )
}

const ORIGIN: Record<string, string> = { rule: 'by rule', model: 'suggested by a model' }

/**
 * The transaction's category and where it came from: plain when a rule or model set it, your change when you did. Read
 * from the organisation API for this one transaction, which says who set it (the list carries the name only).
 */
function CategoryValue({ t }: { t: BankTransaction }) {
  const me = useMe()
  const canRead = holds(me.data?.grants, 'organisation:read')
  const q = useObjectOrganisation('transaction', t.id, canRead)
  // Not known is not hidden: without /me the role cannot be told.
  if (!me.data) return me.isPending ? <Skeleton className="ml-auto h-4 w-24" /> : <span className="text-status-error">Not loaded</span>
  if (!canRead)
    return (
      <span className="text-muted-foreground" title="Needs the organisation:read grant">
        Hidden for your role
      </span>
    )
  if (q.isPending) return <Skeleton className="ml-auto h-4 w-24" />
  if (!q.data) return <span className="text-status-error">Not loaded</span>
  const a = q.data.category
  if (!a) return <span className="text-muted-foreground">None</span>
  if (!a.category) return a.origin === 'user' ? <CorrectionChip>No category</CorrectionChip> : <span className="text-muted-foreground">None</span>
  if (a.origin === 'user') return <CorrectionChip>{a.category.name}</CorrectionChip>
  return (
    <span>
      {a.category.name}
      <span className="text-muted-foreground">
        {' '}
        · {ORIGIN[a.origin] ?? a.origin}
        {a.source ? ' ' + a.source : ''}
        {a.inherited ? ' (from the pending entry)' : ''}
      </span>
    </span>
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

/**
 * One payment match of the transaction: the commitment, its due date and the allocated amount, the engine's reason in
 * plain words (a description similarity is a hint, never proof) and, for a suggestion, Confirm and Reject.
 */
function MatchBlock({ link, canWrite }: { link: TransactionMatchLink; canWrite: boolean }) {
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
        description: action === 'confirm' ? 'This bank transaction now counts as the payment.' : 'It will not be suggested again.',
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
 * The DetailPanel's content (spec v2 6.3): payee, account and status, the amount; What the bank reported (never
 * edited); Your changes (category, merchant, own-transfer mark, each with where it came from); Payment match. The same
 * content is the desktop side panel and the phone's /transactions/:id page (level 1 there).
 */
export function TransactionPanel({
  id,
  placeholder,
  accounts,
  accountsUnknown,
  level = 2,
  onClose,
  headingRef,
}: {
  id: string
  /** The list's copy, shown at once while the transaction is read again. */
  placeholder?: BankTransaction
  accounts: BankAccountEntry[]
  /** Set while not all accounts are there: this transaction's account, and so its bank, may not be known. */
  accountsUnknown?: 'loading' | 'unreadable'
  level?: 1 | 2
  onClose?: () => void
  headingRef?: Ref<HTMLHeadingElement>
}) {
  const q = useTransaction(id, placeholder)
  const bank = useApplicationOff()
  const me = useMe()
  const grants = me.data?.grants
  const headingId = useId()
  const H = level === 1 ? 'h1' : 'h2'
  if (!q.data) {
    if (q.isError)
      return (
        <div className="space-y-3">
          <H ref={headingRef} tabIndex={-1} id={headingId} className="text-heading font-semibold focus:outline-none">
            Transaction
          </H>
          <FailedState bare title="Transaction not loaded" error={q.error} onRetry={() => void q.refetch()} />
        </div>
      )
    return (
      <div role="status" className="space-y-3">
        <span className="sr-only">Loading the transaction…</span>
        {/* On the phone's own page this is the page's heading; the side panel sits under the page's. */}
        {level === 1 && <h1 data-heading-pending="" className="text-heading font-semibold">Transaction</h1>}
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="h-8 w-1/3" />
        <Skeleton className="h-40 w-full" />
      </div>
    )
  }
  const t = q.data
  const account = accounts.find((a) => a.id === t.account_id)
  const name = payee(t)
  const why = account || !accountsUnknown ? bank.reason(account?.connection_id) : (`accounts_${accountsUnknown}` as const)
  const connection = bank.of(account?.connection_id)
  const freshness = shownFreshness(
    { state: t.freshness.state, last_success_at: t.freshness.account_last_success_at, last_attempt_at: account?.freshness.last_attempt_at ?? null },
    account?.freshness.last_error?.kind,
    connection,
  )
  const note = account && connection && accountSuperseded(account, connection) ? renewedNote(t.freshness.account_last_success_at) : freshnessNote(freshness, why)
  return (
    <article aria-labelledby={headingId} className="space-y-3" data-testid="transaction-panel" data-transaction-id={t.id}>
      {/* A size container: narrower than 15rem (a phone or the side panel at 200 % text) the title takes a line of its own
          under the initials and Close, so it never breaks inside a word; the figure fits the header, not the viewport. */}
      <header className="space-y-2 @container">
        <div className="flex items-start gap-3 @max-[15rem]:flex-wrap">
          <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-secondary text-label font-semibold text-secondary-foreground">
            {payeeInitials(t)}
          </span>
          <div className="min-w-0 flex-1 @max-[15rem]:order-last @max-[15rem]:basis-full">
            <H ref={headingRef} tabIndex={-1} id={headingId} className={cn('font-semibold break-words focus:outline-none', level === 1 ? 'text-page-sm' : 'text-heading')}>
              {name}
            </H>
            <p className="text-small text-muted-foreground">
              {account ? accountTitle(account) : 'Unknown account'} · {bookingLabel(t)}
            </p>
          </div>
          {onClose && (
            <button
              type="button"
              aria-label="Close the transaction"
              onClick={onClose}
              className="-mt-1 -mr-1 ml-auto grid size-9 shrink-0 place-items-center rounded-xl text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <X aria-hidden className="size-4" />
            </button>
          )}
        </div>
        <Money amount={t.amount.amount} currency={t.amount.currency} size="tile" signed direction className="block" />
      </header>

      <section aria-labelledby={headingId + '-bank'} className="space-y-1">
        <SectionTitle level={level === 1 ? 2 : 3} id={headingId + '-bank'} icon={Landmark}>
          What the bank reported
        </SectionTitle>
        <dl>
          <Fact term="Booked on">{t.booking_date ? <DateText value={t.booking_date} /> : '—'}</Fact>
          <Fact term="Value date">{t.value_date ? <DateText value={t.value_date} /> : '—'}</Fact>
          {t.transaction_date && (
            <Fact term="Transaction date">
              <DateText value={t.transaction_date} />
            </Fact>
          )}
          <Fact term="Bank text" mono={!t.bank_text_redacted && !!t.description}>
            {t.bank_text_redacted ? <span className="font-sans text-muted-foreground" data-testid="bank-text-hidden">{TEXT_HIDDEN}</span> : t.description || <span className="text-muted-foreground">None given</span>}
          </Fact>
          <Fact term="Counterparty">{t.bank_text_redacted ? <span className="text-muted-foreground">{TEXT_HIDDEN}</span> : t.counterparty || <span className="text-muted-foreground">None given</span>}</Fact>
          <Fact term="Amount">
            <Money amount={t.amount.amount} currency={t.amount.currency} signed fit alignEnd />
          </Fact>
          {t.instructed_amount && (
            <Fact term="Instructed amount">
              <Money amount={t.instructed_amount.amount} currency={t.instructed_amount.currency} fit alignEnd />
            </Fact>
          )}
          <Fact term="Status">
            {statusLine(t)}
            {t.superseded_by && (
              <>
                {' '}
                <Link to="/transactions/$id" params={{ id: t.superseded_by }} search={(s) => s} className="font-medium text-link underline-offset-4 hover:underline">
                  Open the booked entry
                </Link>
              </>
            )}
          </Fact>
          {freshness !== 'fresh' && (
            <Fact term="Account data">
              <span className="inline-flex flex-col items-end gap-1 text-right">
                <FreshnessBadge state={freshness} why={why} />
                {note && <span className="text-label text-muted-foreground">{note}</span>}
              </span>
            </Fact>
          )}
        </dl>
        <Origin t={t} account={account} />
        {t.bank_text_redacted && <p className="text-label text-muted-foreground">{TEXT_HIDDEN_WHY}. Amounts, dates and identifiers are bank facts and stay visible.</p>}
      </section>

      <TransactionQuestion id={t.id} canRead={holds(grants, 'sorting:read') && holds(grants, 'banking:read')} canWrite={holds(grants, 'sorting:write')} />

      <section aria-labelledby={headingId + '-mine'} className="space-y-2">
        <SectionTitle level={level === 1 ? 2 : 3} id={headingId + '-mine'} icon={PenLine} tone="text-manual">
          Your changes
        </SectionTitle>
        <dl className="rounded-xl border border-dashed border-manual px-3 py-1.5">
          <Mine term="Category">
            <span className="inline-flex flex-wrap items-center justify-end gap-x-1">
              <CategoryValue t={t} />
              {holds(grants, 'organisation:read') && <OrganiseButton t={t} name={name} canWrite={holds(grants, 'organisation:write')} />}
            </span>
          </Mine>
          {holds(grants, 'merchants:read') && (
            <MerchantRow id={t.id} name={name} canWrite={holds(grants, 'merchants:write')} />
          )}
          <Mine term="Own transfer">
            <TransferMarkControl t={t} canWrite={holds(grants, 'connections:write')} />
          </Mine>
        </dl>
      </section>

      <section aria-labelledby={headingId + '-match'} className="space-y-2">
        <SectionTitle level={level === 1 ? 2 : 3} id={headingId + '-match'} icon={Sparkles} tone="text-status-upcoming">
          Payment match
        </SectionTitle>
        <div className="space-y-4 rounded-xl border border-dashed border-status-upcoming p-3">
          {t.matches === null || t.matches_redacted ? (
            <p className="text-small text-muted-foreground">{MATCH_HIDDEN}: which commitment this transaction paid is a payment-match decision.</p>
          ) : t.matches.length === 0 ? (
            <p className="text-small text-muted-foreground">No payment match points at this transaction.</p>
          ) : (
            t.matches.map((m) => <MatchBlock key={m.id} link={m} canWrite={holds(grants, 'commitments:write')} />)
          )}
        </div>
      </section>
    </article>
  )
}

/**
 * The Imported row with "Where it came from" on the same line: a disclosure of the provider, the account, how the
 * transaction is recognised and its identifiers. One row instead of two keeps the payment match in view on a laptop.
 */
function Origin({ t, account }: { t: BankTransaction; account?: BankAccountEntry }) {
  const [open, setOpen] = useState(false)
  const region = useId()
  return (
    <>
      <dl className="border-t border-border">
        <Fact term="Imported">
          <span className="inline-flex flex-wrap items-center justify-end gap-x-2">
            <RelativeTime value={t.provenance.imported_at} />
            <button
              type="button"
              aria-expanded={open}
              aria-controls={region}
              onClick={() => setOpen(!open)}
              className="inline-flex min-h-11 items-center gap-0.5 rounded-sm font-medium text-link underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:min-h-0"
            >
              <ChevronRight aria-hidden className={cn('size-3.5 motion-safe:transition-transform', open && 'rotate-90')} />
              Where it came from
            </button>
          </span>
        </Fact>
      </dl>
      <div id={region} hidden={!open} className="pb-1 pl-4">
        {open && (
          <dl>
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

/** The merchant (merchants:read): "Set merchant" (or "Show merchant" without merchants:write) opens the existing merchant panel under the row. */
function MerchantRow({ id, name, canWrite }: { id: string; name: string; canWrite: boolean }) {
  const [open, setOpen] = useState(false)
  const panel = useId()
  return (
    <Mine term="Merchant" wide={open}>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panel}
          onClick={() => setOpen(!open)}
          className="inline-flex min-h-11 items-center rounded-sm text-small font-medium text-link underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:min-h-7"
        >
          {open ? 'Hide merchant' : canWrite ? 'Set merchant' : 'Show merchant'}
          <span className="sr-only"> of {name}</span>
        </button>
        <div id={panel} hidden={!open} className="pt-1 pb-2 text-left">
          {open && <MerchantPanel transactionId={id} canWrite={canWrite} />}
        </div>
    </Mine>
  )
}

function OrganiseButton({ t, name, canWrite }: { t: BankTransaction; name: string; canWrite: boolean }) {
  const [open, setOpen] = useState(false)
  const qc = useQueryClient()
  // A category change shows in the list's Category column, the category filter and the counts: read them again.
  const changed = () => Promise.all([[...bankDataKey, 'transactions'], [...bankDataKey, 'transaction', t.id]].map((queryKey) => qc.invalidateQueries({ queryKey })))
  return (
    <GuardedSheet open={open} onClose={() => setOpen(false)} losing={ORGANISE_LOSES}>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="-my-1 grid size-11 place-items-center rounded-lg text-link hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:size-7"
      >
        <PenLine aria-hidden className="size-3.5" />
        <span className="sr-only">{canWrite ? 'Change the category' : 'Category details'} of {name}</span>
      </button>
      <SheetContent title="Organise" description={'Category and labels of ' + name + '. The bank’s record is never changed.'}>
        <OrganisePanel objectType="transaction" objectId={t.id} subject={name} canWrite={canWrite} onChanged={changed} />
      </SheetContent>
    </GuardedSheet>
  )
}

/** The matching chip of a row: own transfer, a possible pair, a suggestion (a question), a confirmed payment, or not matched. */
export function MatchingChip({ t, compact = false, className }: { t: BankTransaction; compact?: boolean; className?: string }) {
  // A chip that wraps (compact, 200 % text) keeps its padding on both sides: its words wrap inside it, never to its edge.
  if (t.transfer_mark?.mark === 'own_transfer')
    return (
      <Chip icon={ArrowLeftRight} className={cn('min-w-0', compact && 'h-auto min-h-6 py-0.5 whitespace-normal', className)}>
        <span className={compact ? 'break-words' : 'truncate'}>Own transfer</span>
        <span className="sr-only"> (set by you)</span>
      </Chip>
    )
  if (t.matches_redacted || t.match_state === null) return compact ? null : <span className="text-label text-muted-foreground">{MATCH_HIDDEN}</span>
  const link = t.matches?.find((m) => m.state === t.match_state)
  // On the phone feed (compact) the commitment's name wraps rather than being cut: it is the row's one "matched?" fact.
  if (t.match_state === 'suggested')
    return (
      <span
        data-chip
        className={cn(
          'inline-flex max-w-full min-w-0 items-center gap-1 rounded-chip border border-dashed border-status-upcoming px-2 text-label font-semibold text-status-upcoming',
          compact ? 'min-h-6 py-0.5' : 'h-6',
        )}
      >
        <Sparkles aria-hidden className="size-3 shrink-0" />
        <span className={compact ? 'break-words' : 'truncate'}>Review: {link?.commitment_name ?? 'payment match'}?</span>
      </span>
    )
  if (t.match_state === 'confirmed')
    return (
      <Chip icon={CircleCheck} className={cn('min-w-0 bg-status-paid-bg text-status-paid', compact && 'h-auto min-h-6 py-0.5 whitespace-normal')}>
        <span className={compact ? 'break-words' : 'truncate'}>{link?.commitment_name ?? 'Matched'}</span>
        <span className="sr-only"> (confirmed payment)</span>
      </Chip>
    )
  if (t.possible_own_transfer && t.transfer_mark?.mark !== 'not_own_transfer')
    return (
      // On the phone feed the chip wraps only below 17rem of row (a phone at 200 % text); wider, it stays on one line. The
      // list's payee cell passes its own rule (className), so the chip never runs over the amount beside it.
      <span data-chip className={cn('inline-flex items-center rounded-chip border border-dashed border-border-control px-2 text-label font-medium text-muted-foreground', compact ? 'min-h-6 py-0.5 whitespace-nowrap @max-[17rem]:max-w-full @max-[17rem]:whitespace-normal' : 'h-6 whitespace-nowrap', className)}>
        Possible own transfer?
      </span>
    )
  if (compact) return null
  return <span className="text-label text-muted-foreground">— Not matched</span>
}

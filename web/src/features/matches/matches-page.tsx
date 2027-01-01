import { useCallback, useEffect, useRef, useState } from 'react'
import { MoreRows } from '@/components/more-rows'
import { Link } from '@tanstack/react-router'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { Inbox, RefreshCw } from 'lucide-react'
import { askBeforeLeaving } from '@/components/leave-guard'
import { HeldHeight } from '@/components/held-height'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/status-badge'
import { QueryState } from '@/components/query-state'
import { EmptyState } from '@/components/state-panels'
import { UndoRefused, useToast, type ToastInput } from '@/components/toast'
import { AfterTitle } from '@/components/shell/header-slots'
import { useKeepPlace } from '@/lib/keep-place'
import { ApiError } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { formatDate } from '@/lib/format'
import { isVersionConflict, useOptimisticSave } from '@/lib/optimistic-save'
import { usePagedList } from '@/lib/paged'
import { cn } from '@/lib/utils'
import { isGone, mayBeSaved, maybeSavedText } from '@/lib/saves'
import { useOrgFilters } from '@/features/organisation/org-filters'
import { matchAction, matchesKey, refreshMatches, runMatching, useLatestRun, useOccurrence, useMatchCounts, type PaymentMatchCounts } from './api'
import { ReplacedNotice } from './replace-manual'
import { OFFLINE_NOTE_ID, subjectText, type Subject } from './match-card'
import { canChooseAgain, canTakePayment } from './choose'
import { ChooseButton } from './choose-sheet'
import { ClosedList } from './closed-list'
import { MatchTable } from './match-table'
import { DecidedCard, HowMatchesWork, KeyHints, LostMatchCard, OccurrenceCard, RecentlyDecided, amountText, bankWords, useReviewKeys, type GroupProps } from './review-queue'
import { arrange, sameSlots, type Decision, type Decisions, type Slot } from './stable-queue'
import { RulesIncompleteNote, RulesRunState } from './rules-run-state'
import { AFTER_ALL, REJECT_UNDO_RULE, undoOffer } from './undo'
import { useAsked, type Asked } from './asked'
import type { MatchAction, MatchingRunResult, PaymentMatch } from './types'

type View = 'suggested' | 'confirmed' | 'closed'
const VIEWS: { state: View; label: string }[] = [
  { state: 'suggested', label: 'To review' },
  { state: 'confirmed', label: 'Confirmed' },
  { state: 'closed', label: 'Closed' },
]

/** The constraint of the whole screen (spec v2 6.5): always on screen, never behind a disclosure. */
export const HINT_LINE = 'A suggestion is a proposal: a similar description or amount is a hint, never proof.'

/**
 * The toast for a decision the server has saved (spec v2 6.5): what changed, in words, with Undo where the server has a
 * way back: a confirmation or a reject through the undo it reports (ADR-0045), a correction by correcting back.
 * Unmatch and Reverse have no Undo; an unmatched pair can be matched again by hand, and the toast says so. A refusal that can never succeed drops the Undo and says why (UndoRefused).
 */
export function savedToast(saved: PaymentMatch, action: MatchAction, before: PaymentMatch, subject: Subject, qc: QueryClient, show: (t: ToastInput) => void): ToastInput {
  const where = subjectText(subject)
  const name = subject.name ?? 'this commitment'
  const reload = () => void refreshMatches(qc)
  const t = saved.transaction
  if (action === 'confirm') {
    const who = t ? bankWords(t, saved.bank_text_redacted) : null
    const what = t ? (who ? who : 'the bank transaction of ' + formatDate(t.booking_date ?? t.date)) + ', ' + amountText(t.amount) : 'a purged bank transaction'
    return {
      // One line in the title (C-UI-S6-3); which payment and what it pays go in the description.
      title: 'Payment confirmed',
      description: name + ' paid by ' + what + '. ' + (saved.counts_as_evidence ? 'It now counts as payment for ' + where + '.' : 'It does not count as payment right now.'),
      ...undoOffer(saved, qc, show, name, where),
    }
  }
  if (action === 'correct')
    return {
      title: 'Amount corrected for ' + where + ': ' + amountText(saved.amount),
      undo: async () => {
        try {
          await matchAction(saved.id, { action: 'correct', version: saved.version, amount: before.amount.amount, currency: before.amount.currency })
        } catch (e) {
          if (e instanceof ApiError && e.code === 'invalid_match_state') throw new UndoRefused('This match is no longer confirmed, so its amount cannot be put back. Reload the list to see its current state.')
          if (isGone(e)) throw new UndoRefused('This match no longer exists: its commitment or occurrence was removed. There is nothing to undo.')
          if (!isVersionConflict(e)) throw e
          // The conflict carries the match as it is: an earlier try that went through shows as the old amount.
          const now = e.reconciliation?.current as Partial<PaymentMatch> | undefined
          const counts = now?.state === 'confirmed' ? now.amount : undefined
          if (!counts || counts.amount !== before.amount.amount || counts.currency !== before.amount.currency)
            throw new UndoRefused('This match has changed since you saved it, so this Undo was not applied and is no longer offered here. ' + (counts ? 'It counts ' + amountText(counts) + ' now.' : 'Reload the list to see its current state.'))
        } finally {
          reload()
        }
        show({ title: 'Undone: the amount for ' + where + ' is back to ' + amountText(before.amount) })
      },
    }
  if (action === 'reject')
    return {
      title: 'Rejected: ' + where,
      description: 'It will not be suggested again.' + (canChooseAgain(t) ? ' ' + AFTER_ALL : ''),
      undoNote: REJECT_UNDO_RULE,
      ...undoOffer(saved, qc, show, name, where),
    }
  if (action === 'unmatch') return { title: 'Unmatched: ' + where, description: 'The occurrence is no longer paid by it, and the pair will not be suggested again.' + (canChooseAgain(t) ? ' You can still match it yourself in the Closed list.' : '') }
  if (action === 'reverse') return { title: 'Reversed: ' + where, description: 'Final: the payment was returned, so the occurrence reopens.' }
  return { title: 'Saved: ' + where }
}

/**
 * The view pills' counts: the server's GET /payment-matches/counts, the one source (C-UI-S6-1, the S6-API counts). To review is
 * to_review (each match once, the number the rail badge and the Review pages row use too). The counts are for every
 * match, so a list narrowed to one occurrence or by organisation filters shows none rather than numbers it does not
 * hold; the browser never counts pages.
 */
export function pillCounts(c: PaymentMatchCounts | undefined, filtered: boolean): Partial<Record<View, number>> {
  if (!c || filtered) return {}
  return { suggested: c.to_review, confirmed: c.confirmed, closed: c.closed }
}

/** Asks the engine to run now. Its automatic confirmations follow the safeguards of ADR-0039; each can be corrected or unmatched from the Confirmed list. */
function RunMatching({ offline, noted, onResult, onFailed }: { offline?: boolean; /** The page's offline note is there to point to. */ noted?: boolean; onResult: (r: MatchingRunResult | null) => void; onFailed: (e: Error | null, retry: () => void) => void }) {
  const save = useOptimisticSave<void, MatchingRunResult>({
    what: 'The matching run',
    queryKey: matchesKey,
    mutationFn: () => runMatching(),
    onSaved: (r) => onResult(r),
    messages: { saved: (r) => 'Matching finished: ' + r.confirmed + ' confirmed, ' + r.suggested + ' suggested.', failed: () => '' },
  })
  const pending = save.phase === 'pending'
  const failed = save.phase === 'failed'
  const { error, save: run } = save
  useEffect(() => onFailed(failed ? (error ?? new Error('The request failed.')) : null, () => run()), [failed, error, run, onFailed])
  return (
    <>
      <Button variant="outline" className="h-auto min-h-9 max-w-full whitespace-normal bg-surface py-1 text-left font-semibold aria-disabled:cursor-not-allowed aria-disabled:opacity-50 max-sm:size-11 max-sm:p-0" aria-disabled={pending || undefined} disabled={!!offline} aria-describedby={noted ? OFFLINE_NOTE_ID : undefined}
        onClick={() => { if (pending) return; onResult(null); save.save() }}>
        <RefreshCw aria-hidden className={cn('size-4', pending && 'motion-safe:animate-spin')} />
        {/* An icon button beside the pills on a phone (design review R1); the name stays the words. */}
        <span className="max-sm:sr-only">{pending ? 'Running…' : 'Run matching'}</span>
      </Button>
      {pending && <span role="status" className="text-small text-muted-foreground">Running matching. Not confirmed yet.</span>}
    </>
  )
}

/** The view pills with the server's counts where it has them (B1 /attention); a list without a server count shows none. */
function ViewPills({ state, set, counts }: { state: View; set: (v: View) => void; counts: Partial<Record<View, number>> }) {
  return (
    <div role="group" aria-label="Show" className="flex min-w-min flex-1 basis-0 flex-wrap gap-1.5 sm:gap-2">
      {VIEWS.map((v) => {
        const on = v.state === state
        const n = counts[v.state]
        return (
          <button
            key={v.state}
            type="button"
            aria-pressed={on}
            data-pill={v.state}
            // Another view takes the forms of this one away, and the address does not change: asked here (ADR-0118).
            onClick={(e) => {
              const pill = e.currentTarget
              if (!on) askBeforeLeaving(() => set(v.state), () => pill.focus(), true)
            }}
            className={cn(
              'inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border px-3 text-small font-semibold whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:px-3.5 lg:h-9',
              on ? 'border-transparent bg-primary text-primary-foreground' : 'border-border bg-surface text-foreground hover:bg-muted',
            )}
          >
            {v.label}
            {n !== undefined && (
              <>
                {' '}
                <span className="tabular-nums">{n}</span>
              </>
            )}
          </button>
        )
      })}
    </div>
  )
}

/** The /matches screen (spec v2 6.5): review suggestions, settle lost matches, and look back at what was decided. */
export function MatchesPage({ occurrence, view: initialView }: { occurrence?: string; view?: 'confirmed' | 'closed' } = {}) {
  const online = useOnline()
  const qc = useQueryClient()
  const toast = useToast()
  const matchCounts = useMatchCounts()
  const [state, setState] = useState<View>(initialView ?? 'suggested')
  const orgFilters = useOrgFilters('matches whose transaction is')
  const reviewing = state === 'suggested'
  // Opened from one occurrence on the Monthly view: the server lists only its matches (occurrence_id), on every page.
  const q = usePagedList<PaymentMatch>(matchesKey, '/api/v1/payment-matches', { state: state === 'closed' ? undefined : state, occurrence_id: occurrence, ...orgFilters.params }, { enabled: state !== 'closed' })
  // Integrity first (F2): confirmed matches whose bank transaction is gone lead the queue.
  const lost = usePagedList<PaymentMatch>([...matchesKey, 'lost'], '/api/v1/payment-matches', { state: 'confirmed', needs_review: 'true', occurrence_id: occurrence, ...orgFilters.params }, { enabled: reviewing })
  const [replaced, setReplaced] = useState<{ saved: PaymentMatch; subject: Subject } | null>(null)
  // The result of a run requested here carries its own rule-state note, so the stored latest-run state (which is that same run) is not shown beside it.
  const [manualRun, setManualRun] = useState<{ result: MatchingRunResult; at: number } | null>(null)
  const [runFailure, setRunFailure] = useState<{ error: Error; retry: () => void } | null>(null)
  const latest = useLatestRun()
  // A later run (the automatic one after a refresh) that failed or was incomplete must not hide behind this older result.
  const latestAt = latest.data?.at ? Date.parse(latest.data.at) : NaN
  const runResult = manualRun && !(latestAt > manualRun.at) ? manualRun.result : null
  const setRunResult = useCallback((r: MatchingRunResult | null) => setManualRun(r ? { result: r, at: Date.now() } : null), [])
  const onRunFailed = useCallback((error: Error | null, retry: () => void) => setRunFailure(error ? { error, retry } : null), [])
  // Cards whose last save failed stay listed even when a refetch no longer has them (changed elsewhere), in the view they failed in.
  const [held, setHeld] = useState<Record<string, { match: PaymentMatch; view: View }>>({})
  const viewRef = useRef<View>(state)
  const [queueState, setQueueState] = useState<QueueState>(emptyQueue)
  /** Matches whose Unmatch was sent from here and got no answer. */
  const [unanswered, setUnanswered] = useState<ReadonlySet<string>>(new Set())
  const onUnanswered = useCallback((id: string) => setUnanswered((s) => new Set(s).add(id)), [])
  const { asked, send, dismiss } = useAsked()
  useEffect(() => {
    viewRef.current = state
  }, [state])
  const onHold = useCallback((id: string, m: PaymentMatch | null) => {
    setHeld((h) => {
      if (m === null) {
        if (!(id in h)) return h
        const rest = { ...h }
        delete rest[id]
        return rest
      }
      return h[id]?.match === m ? h : { ...h, [id]: { match: m, view: h[id]?.view ?? viewRef.current } }
    })
  }, [])
  const decide = useCallback((id: string, d: Decision) => {
    setQueueState((s) => ({ ...s, settled: true, decisions: { ...s.decisions, [id]: d } }))
  }, [])
  // Recorded when the server answers, not after the lists have been loaded again: in between, another transaction of the
  // same occurrence would take the decided one's place under the pointer.
  const onAnswered = useCallback(
    (saved: PaymentMatch, action: MatchAction, before: PaymentMatch) => {
      if (viewRef.current !== 'suggested') return
      const kind = action === 'correct' ? 'corrected' : saved.state === 'confirmed' ? 'confirmed' : saved.state === before.state ? null : 'rejected'
      if (kind) decide(saved.id, { kind, version: saved.version, saved })
    },
    [decide],
  )
  const onSaved = useCallback(
    (saved: PaymentMatch, action: MatchAction, before: PaymentMatch, subject: Subject) => {
      onHold(saved.id, null)
      if (viewRef.current === 'suggested' && subject.replaced?.length) decide(saved.id, { kind: 'confirmed', version: saved.version, saved, subject, replaced: subject.replaced })
      if (!subject.replaced?.length) toast(savedToast(saved, action, before, subject, qc, toast))
      // In the queue the notice is part of the decided card, so it does not push the cards below it.
      else if (viewRef.current !== 'suggested') setReplaced({ saved, subject })
    },
    [qc, toast, onHold, decide],
  )
  const onRejected = useCallback((rejected: PaymentMatch[]) => {
    for (const m of rejected) decide(m.id, { kind: 'rejected', version: m.version, saved: m })
  }, [decide])
  const offline = !online
  const one = useOccurrence(occurrence ?? '', !!occurrence).data
  const grants = useMe().data?.grants
  // The offline note speaks of the matches on the page: with none loaded, the app's "Not available offline" box says it all.
  const [closedLoaded, setClosedLoaded] = useState(false)
  const offlineNote = offline && (state === 'closed' ? closedLoaded : q.data !== undefined)

  // The review queue: J/K/C/X, the focused card is current, and focus stays in the queue when a decided card leaves it.
  const queue = useRef<HTMLDivElement>(null)
  const [current, setCurrent] = useState<string | null>(null)
  const lastIndex = useRef<number | null>(null)
  useReviewKeys(queue, reviewing)
  const focusCard = (key: string, i: number) => {
    setCurrent(key)
    lastIndex.current = i
  }
  const keptIn = (items: PaymentMatch[]) => {
    const ids = new Set(items.map((m) => m.id))
    const kept = Object.values(held)
      .filter((h) => !ids.has(h.match.id) && h.view === state && (!occurrence || h.match.occurrence_id === occurrence))
      .map((h) => h.match)
    // A decision that is out keeps its card too, and is not "no longer in this list": the list may show it already made.
    const out = state === 'suggested' ? [...asked.values()].filter((a) => a.out && !ids.has(a.match.id) && (!occurrence || a.match.occurrence_id === occurrence)).map((a) => a.match) : []
    const sending = new Set(out.map((m) => m.id))
    return {
      shown: [...items, ...kept, ...out.filter((m) => !kept.some((k) => k.id === m.id))],
      kept: new Set(kept.map((m) => m.id).filter((id) => !sending.has(id))),
    }
  }

  // The queue keeps its cards in place until the view is left, reloaded or filtered differently (stable-queue.ts).
  const scope = [state, occurrence ?? '', JSON.stringify(orgFilters.params)].join('|')
  // Notices above the queue come and go: the card the person pressed on stays put.
  useKeepPlace(queue, scope)
  if (queueState.scope !== scope) setQueueState({ ...emptyQueue, scope })
  else if (reviewing && q.data) {
    // Until the first lists have settled (they may be an earlier visit's cache) the order is still the server's.
    const settled = queueState.settled || (!q.isFetching && lost.isSuccess && !lost.isFetching)
    const slots = arrange(settled && queueState.settled ? queueState.slots : [], lost.data ?? [], keptIn(q.data).shown, queueState.decisions)
    if (settled !== queueState.settled || !sameSlots(slots, queueState.slots)) setQueueState({ ...queueState, settled, slots })
  }
  const slots = queueState.scope === scope ? queueState.slots : []
  const slotsKey = slots.map((s) => s.key + s.status).join(' ')

  const keyBefore = useRef('')
  useEffect(() => {
    const before = keyBefore.current
    keyBefore.current = slotsKey
    const box = queue.current
    // Cards only added at the end (the next page) took the focus from nobody: nothing is focused, nothing scrolls.
    if (before && (slotsKey === before || slotsKey.startsWith(before + ' '))) return
    if (!box || lastIndex.current === null) return
    const active = document.activeElement
    if (active && active !== document.body && document.contains(active)) return
    const cards = box.querySelectorAll<HTMLElement>('[data-review-card]')
    if (cards.length) cards[Math.min(lastIndex.current, cards.length - 1)]!.focus()
  }, [slotsKey])

  const counts = pillCounts(matchCounts.data, !!occurrence || orgFilters.active)

  return (
    <section aria-labelledby="matches-title">
      <header className="mb-5 space-y-3">
        <div className="min-w-0">
          <h1 id="matches-title" tabIndex={-1} className="text-page-sm font-semibold tracking-tight focus:outline-none lg:text-page">
            Payment matches
          </h1>
          <p className="mt-0.5 text-small text-muted-foreground" data-testid="hint-line">{HINT_LINE}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {/* The Review pages row scrolls inside the width it gets, never past it (320 px, 200 % text). */}
          <div className="max-w-full min-w-0">
            <AfterTitle />
          </div>
          {/* The pills and Run matching share a row, also on a phone, where Run matching is an icon button. When even the
              widest pill and the button do not fit side by side (320 px, 200 % text), the button wraps to a line of its own
              rather than being drawn over a pill. */}
          <div className="flex min-w-0 flex-auto flex-wrap items-start gap-3">
            <ViewPills state={state} set={setState} counts={counts} />
            <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-3">
              {reviewing && <KeyHints />}
              {state !== 'closed' && <RunMatching offline={offline} noted={offlineNote} onResult={setRunResult} onFailed={onRunFailed} />}
            </div>
          </div>
        </div>
      </header>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-3">
          <div className="space-y-3 empty:hidden">
            {runResult && (
              <p role="status" className="text-small" data-testid="run-result">
                Looked at {runResult.candidates} candidate pairs: {runResult.confirmed} confirmed automatically, {runResult.suggested} new suggestions, {runResult.dropped} stale suggestions dropped, {runResult.skipped} skipped.
              </p>
            )}
            {runResult && <RulesIncompleteNote run={runResult} />}
            {runFailure && state !== 'closed' && (
              <p role="alert" className="text-small">
                <StatusBadge status="save_failed" label={mayBeSaved(runFailure.error) ? 'Matching not confirmed' : 'Matching did not run'} /> {mayBeSaved(runFailure.error) ? maybeSavedText(runFailure.error.message, 'Matching may have run: check the lists before you try again.') : `${runFailure.error.message} Nothing was saved from this request.`}{' '}
                <Button size="sm" variant="ghost" onClick={runFailure.retry}>Try again</Button>
              </p>
            )}
            {reviewing && !runResult && <RulesRunState showUnknown />}
            {state !== 'closed' && orgFilters.control}
            {state !== 'closed' && orgFilters.active && (
              <p role="status" data-testid="matches-filter-note" className="text-small text-muted-foreground">
                Showing only matches whose bank transaction has {orgFilters.describe}. Categories and labels group transactions; they do not change what counts as payment.
              </p>
            )}
            {offlineNote && (
              <p id={OFFLINE_NOTE_ID} className="text-small text-muted-foreground">
                You are offline. The matches below are the last ones that loaded; every action is off until the connection is back.
              </p>
            )}
            {replaced && <ReplacedNotice key={replaced.saved.id + replaced.saved.version} saved={replaced.saved} replaced={replaced.subject.replaced!} where={subjectText(replaced.subject)} onDone={() => setReplaced(null)} />}
            {occurrence && (
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <p data-testid="matches-occurrence-note" className="text-small text-muted-foreground">
                {reviewing ? 'Showing the suggestions for one occurrence' : state === 'confirmed' ? 'Showing the confirmed matches of one occurrence' : 'Showing the closed matches of one occurrence'}, opened from the monthly view.{' '}
                {/* "Show every …" keeps the list you are in; only the occurrence filter goes. */}
                <Link to="/matches" search={reviewing ? {} : { view: state }} className="underline underline-offset-4">
                  {reviewing ? 'Show every suggestion' : state === 'confirmed' ? 'Show every match' : 'Show every closed match'}
                </Link>
              </p>
              <ChooseButton when={canTakePayment(one) && holds(grants, 'commitments:write') && holds(grants, 'connections:read')} start={{ occurrenceId: occurrence }} offline={offline} describedBy={offlineNote ? OFFLINE_NOTE_ID : undefined} className="bg-surface">
                Choose the payment…
              </ChooseButton>
              </div>
            )}
          </div>
          {state === 'closed' ? (
            <ClosedList offline={offline} occurrence={occurrence} onLoaded={setClosedLoaded} />
          ) : (
            <QueryState query={q} label="payment matches">
              {(items) => {
                const { shown, kept } = keptIn(items)
                if (state === 'confirmed')
                  return shown.length === 0 ? (
                    <EmptyState level={2} id="matches-empty" title={occurrence ? 'Nothing in this list for that occurrence.' : 'No confirmed matches yet.'} icon={Inbox} />
                  ) : (
                    <>
                      <MatchTable items={shown} label="Confirmed" offline={offline} onSaved={onSaved} onHold={onHold} kept={kept} />
                      <MoreRows key={state} query={q} noun="matches" loaded={shown.length} />
                    </>
                  )
                // Integrity first: a lost-match list that is still loading or failed is said, never silently left out.
                // A further page that failed is said at the end of the list: a line here would move every card.
                const lostState = lost.isError && !lost.isFetchNextPageError ? (
                  <p role="alert" className="text-small" data-testid="lost-state">
                    <StatusBadge status="save_failed" label="Not loaded" /> Could not check for confirmed matches whose bank payment changed or is gone, so some may need review and are not shown here.{' '}
                    <Button size="sm" variant="ghost" onClick={() => void lost.refetch()}>Try again</Button>
                  </p>
                ) : lost.isPending ? (
                  <p role="status" className="text-small text-muted-foreground" data-testid="lost-state">Checking for confirmed matches whose bank payment changed or is gone…</p>
                ) : null
                if (slots.length === 0)
                  return (
                    <>
                    {lostState}
                    <EmptyState level={2} id="matches-empty" title={occurrence ? 'Nothing in this list for that occurrence.' : 'Nothing to review'} icon={Inbox}>
                      {occurrence ? null : 'No suggestions are waiting. Run matching to look again, or record a payment from the monthly view.'}
                    </EmptyState>
                    </>
                  )
                const waiting = (occurrenceId: string, not: string) => slots.filter((s) => !s.lost && s.status === 'open' && s.key !== not && s.matches[0]!.occurrence_id === occurrenceId).reduce((n, s) => n + s.matches.length, 0)
                return (
                  <>
                    {lostState}
                    <div ref={queue} className="space-y-3" role="list" aria-label="To review">
                      {slots.map((s, i) => (
                        <HeldHeight role="listitem" data-place="" key={s.key} className="flex flex-col">
                          {/* Above the card and never shorter: after its Undo the card's buttons come back lower than the Undo was. */}
                          {!s.lost && s.ids.map((id) => queueState.decisions[id]?.replaced && <ReplacedInCard key={id + queueState.decisions[id].version} decision={queueState.decisions[id]} />)}
                          <QueueCard slot={s} decisions={queueState.decisions} kept={kept} offline={offline} onSaved={onSaved} onAnswered={onAnswered} onHold={onHold} onRejected={onRejected} decide={decide}
                            current={current === s.key} onFocus={() => focusCard(s.key, i)} others={waiting(s.matches[0]!.occurrence_id, s.key)}
                            left={slots.slice(i + 1).filter((x) => x.status === 'open').length} more={q.hasNextPage || lost.hasNextPage}
                            unanswered={unanswered} onUnanswered={onUnanswered}
                            send={send} asked={asked} onDismissAsked={dismiss} />
                        </HeldHeight>
                      ))}
                    </div>
                    {slots.every((s) => s.status !== 'open') && !q.hasNextPage && !lost.hasNextPage && (
                      <p className="text-small text-muted-foreground" data-testid="all-decided">Nothing left to review. The cards above stay until you leave this view.</p>
                    )}
                    <MoreRows query={q} noun="matches" loaded={slots.length} />
                    <MoreRows query={lost} noun="matches to check" loaded={lost.data?.length ?? 0} />
                  </>
                )
              }}
            </QueryState>
          )}
        </div>
        <aside data-beside-list aria-label="About payment matches" className="min-w-0 space-y-4">
          <RecentlyDecided offline={offline} occurrence={occurrence} />
          <HowMatchesWork />
        </aside>
      </div>
    </section>
  )
}

interface QueueState {
  scope: string
  settled: boolean
  slots: Slot[]
  decisions: Decisions
}
const emptyQueue: QueueState = { scope: '', settled: false, slots: [], decisions: {} }

/** One place in the queue: the open card, or what became of it. */
function QueueCard({ slot, decisions, kept, offline, onSaved, onAnswered, onHold, onRejected, decide, current, onFocus, others, left, more, unanswered, onUnanswered, send, asked, onDismissAsked }: Pick<GroupProps, 'kept' | 'onSaved' | 'onAnswered' | 'onHold' | 'onRejected' | 'current' | 'onFocus' | 'send' | 'onDismissAsked'> & {
  asked: ReadonlyMap<string, Asked>
  slot: Slot
  decisions: Decisions
  offline: boolean
  decide: (id: string, d: Decision) => void
  others: number
  left: number
  more: boolean
  unanswered: ReadonlySet<string>
  onUnanswered: (id: string) => void
}) {
  const mine = slot.ids.flatMap((id) => asked.get(id) ?? [])
  if (slot.status !== 'open') {
    const decision = slot.ids.map((id) => decisions[id]).find((d) => d && d.kind !== 'corrected')
    return (
      <DecidedCard matches={slot.matches} decision={slot.status === 'decided' ? decision : undefined} offline={offline} current={current} onFocus={onFocus} others={slot.lost ? 0 : others} left={left} more={more} unanswered={slot.ids.some((id) => unanswered.has(id))} asked={mine} />
    )
  }
  const first = slot.matches[0]!
  if (slot.lost) return <LostMatchCard match={first} offline={offline} current={current} onFocus={onFocus} onDecided={(saved) => decide(saved.id, { kind: saved.state === 'confirmed' ? 'confirmed' : 'rejected', version: saved.version, saved })} onUnanswered={() => onUnanswered(first.id)} />
  return <OccurrenceCard matches={slot.matches} elsewhere={others} kept={kept} offline={offline} onSaved={onSaved} onAnswered={onAnswered} onHold={onHold} onRejected={onRejected} current={current} onFocus={onFocus} send={send} asked={mine} onDismissAsked={onDismissAsked} />
}

/** "This is the payment I recorded" keeps its notice and Undo (ADR-0049), inside the decided card. */
function ReplacedInCard({ decision }: { decision: Decision }) {
  const [open, setOpen] = useState(true)
  return (
    <HeldHeight evenPending className="mb-3">
      {open && <ReplacedNotice saved={decision.saved!} replaced={decision.replaced!} where={subjectText(decision.subject!)} onDone={() => setOpen(false)} />}
    </HeldHeight>
  )
}

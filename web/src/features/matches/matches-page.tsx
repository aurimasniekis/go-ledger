import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { Inbox, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/status-badge'
import { QueryState } from '@/components/query-state'
import { EmptyState } from '@/components/state-panels'
import { UndoRefused, useToast, type ToastInput } from '@/components/toast'
import { AfterTitle } from '@/components/shell/header-slots'
import { ApiError } from '@/lib/api'
import { useOnline } from '@/lib/connection'
import { formatDate } from '@/lib/format'
import { isVersionConflict, useOptimisticSave } from '@/lib/optimistic-save'
import { usePagedList } from '@/lib/paged'
import { cn } from '@/lib/utils'
import { useOrgFilters } from '@/features/organisation/org-filters'
import { matchAction, matchesKey, runMatching, useLatestRun, useMatchCounts, type PaymentMatchCounts } from './api'
import { ReplacedNotice } from './replace-manual'
import { OFFLINE_NOTE_ID, subjectText, type Subject } from './match-card'
import { ClosedList } from './closed-list'
import { MatchTable } from './match-table'
import { HowMatchesWork, KeyHints, LostMatchCard, OccurrenceCard, RecentlyDecided, amountText, bankWords, undoConfirmation, useReviewKeys } from './review-queue'
import { RulesIncompleteNote, RulesRunState } from './rules-run-state'
import { REJECT_UNDO_MS, REJECT_UNDO_RULE, undoRejection } from './undo'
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
 * way back: a confirmation through unconfirm and a reject through unreject (ADR-0045), a correction by correcting back.
 * Unmatch and Reverse are final and say so. A refusal that can never succeed drops the Undo and says why (UndoRefused).
 */
export function savedToast(saved: PaymentMatch, action: MatchAction, before: PaymentMatch, subject: Subject, qc: QueryClient, show: (t: ToastInput) => void): ToastInput {
  const where = subjectText(subject)
  const name = subject.name ?? 'this commitment'
  const reload = () => {
    void qc.invalidateQueries({ queryKey: matchesKey })
    void qc.invalidateQueries({ queryKey: ['occurrences'] })
  }
  const t = saved.transaction
  if (action === 'confirm') {
    const who = t ? bankWords(t, saved.bank_text_redacted) : null
    const what = t ? (who ? who : 'the bank transaction of ' + formatDate(t.booking_date ?? t.date)) + ', ' + amountText(t.amount) : 'a purged bank transaction'
    return {
      // One line in the title (C-UI-S6-3); which payment and what it pays go in the description.
      title: 'Payment confirmed',
      description: name + ' paid by ' + what + '. ' + (saved.counts_as_evidence ? 'It now counts as payment for ' + where + '.' : 'It does not count as payment right now.'),
      undo: async () => {
        try {
          await undoConfirmation(saved)
        } finally {
          reload()
        }
        show({ title: 'Undone: ' + name + ' is a suggestion again', description: 'It waits under To review and no longer pays ' + where + '.' })
      },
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
          if (isVersionConflict(e)) throw new UndoRefused('Something else changed this match since you saved it, so the undo was not applied and is no longer offered here. The match stays as it is now; reload the list to see its current state.')
          throw e
        } finally {
          reload()
        }
        show({ title: 'Undone: the amount for ' + where + ' is back to ' + amountText(before.amount) })
      },
    }
  if (action === 'reject')
    return {
      title: 'Rejected: ' + where,
      description: 'It will not be suggested again.',
      undoNote: REJECT_UNDO_RULE,
      duration: REJECT_UNDO_MS,
      undo: async () => {
        try {
          await undoRejection(saved)
        } finally {
          reload()
        }
        show({ title: 'Undone: ' + name + ' is a suggestion again', description: 'It waits under To review for your decision on ' + where + '.' })
      },
    }
  if (action === 'unmatch') return { title: 'Unmatched: ' + where, description: 'Final: the pair will not be suggested again, and the occurrence is no longer paid by it.' }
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
function RunMatching({ offline, onResult, onFailed }: { offline?: boolean; onResult: (r: MatchingRunResult | null) => void; onFailed: (e: Error | null, retry: () => void) => void }) {
  const save = useOptimisticSave<void, MatchingRunResult>({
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
      <Button variant="outline" className="h-auto min-h-9 max-w-full whitespace-normal bg-surface py-1 text-left font-semibold aria-disabled:cursor-not-allowed aria-disabled:opacity-50 max-sm:size-11 max-sm:p-0" aria-disabled={pending || undefined} disabled={!!offline} aria-describedby={offline ? OFFLINE_NOTE_ID : undefined}
        onClick={() => { if (pending) return; onResult(null); save.save() }}>
        <RefreshCw aria-hidden className={cn('size-4', pending && 'motion-safe:animate-spin')} />
        {/* An icon button beside the pills on a phone (design review R1); the name stays the words. */}
        <span className="max-sm:sr-only">{pending ? 'Running…' : 'Run matching'}</span>
      </Button>
      {pending && <span role="status" className="text-small text-muted-foreground">Running matching. Nothing has changed yet.</span>}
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
            onClick={() => set(v.state)}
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
  const onSaved = useCallback(
    (saved: PaymentMatch, action: MatchAction, before: PaymentMatch, subject: Subject) => {
      if (subject.replaced?.length) setReplaced({ saved, subject })
      else toast(savedToast(saved, action, before, subject, qc, toast))
    },
    [qc, toast],
  )
  const offline = !online

  // The review queue: J/K/C/X, the focused card is current, and focus stays in the queue when a decided card leaves it.
  const queue = useRef<HTMLDivElement>(null)
  const [current, setCurrent] = useState<string | null>(null)
  const lastIndex = useRef<number | null>(null)
  useReviewKeys(queue, reviewing)
  const focusCard = (key: string, i: number) => {
    setCurrent(key)
    lastIndex.current = i
  }
  const queueKey = reviewing ? [...(lost.data ?? []), ...(q.data ?? [])].map((m) => m.id).join(' ') : ''
  useEffect(() => {
    const box = queue.current
    if (!box || lastIndex.current === null) return
    const active = document.activeElement
    if (active && active !== document.body && document.contains(active)) return
    const cards = box.querySelectorAll<HTMLElement>('[data-review-card]')
    if (cards.length) cards[Math.min(lastIndex.current, cards.length - 1)]!.focus()
  }, [queueKey])

  const counts = pillCounts(matchCounts.data, !!occurrence || orgFilters.active)

  const keptIn = (items: PaymentMatch[]) => {
    const ids = new Set(items.map((m) => m.id))
    const kept = Object.values(held)
      .filter((h) => !ids.has(h.match.id) && h.view === state && (!occurrence || h.match.occurrence_id === occurrence))
      .map((h) => h.match)
    return { shown: [...items.map((m) => (held[m.id] && !ids.has(m.id) ? held[m.id]!.match : m)), ...kept], kept: new Set(kept.map((m) => m.id)) }
  }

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
            <div className="ml-auto flex shrink-0 flex-wrap items-center gap-3">
              {reviewing && <KeyHints />}
              {state !== 'closed' && <RunMatching offline={offline} onResult={setRunResult} onFailed={onRunFailed} />}
            </div>
          </div>
        </div>
      </header>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-3">
          {runResult && (
            <p role="status" className="text-small" data-testid="run-result">
              Looked at {runResult.candidates} candidate pairs: {runResult.confirmed} confirmed automatically, {runResult.suggested} new suggestions, {runResult.dropped} stale suggestions dropped, {runResult.skipped} skipped.
            </p>
          )}
          {runResult && <RulesIncompleteNote run={runResult} />}
          {runFailure && state !== 'closed' && (
            <p role="alert" className="text-small">
              <StatusBadge status="save_failed" label="Matching did not run" /> {runFailure.error.message} Nothing was saved from this request; if the run had started, actions it already applied stay applied.{' '}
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
          {offline && (
            <p id={OFFLINE_NOTE_ID} className="text-small text-muted-foreground">
              You are offline. The matches below are the last ones that loaded; every action is off until the connection is back.
            </p>
          )}
          {replaced && <ReplacedNotice key={replaced.saved.id + replaced.saved.version} saved={replaced.saved} replaced={replaced.subject.replaced!} where={subjectText(replaced.subject)} onDone={() => setReplaced(null)} />}
          {occurrence && (
            <p data-testid="matches-occurrence-note" className="text-small text-muted-foreground">
              {reviewing ? 'Showing the suggestions for one occurrence' : state === 'confirmed' ? 'Showing the confirmed matches of one occurrence' : 'Showing the closed matches of one occurrence'}, opened from the monthly view.{' '}
              {/* "Show every …" keeps the list you are in; only the occurrence filter goes. */}
              <Link to="/matches" search={reviewing ? {} : { view: state }} className="underline underline-offset-4">
                {reviewing ? 'Show every suggestion' : state === 'confirmed' ? 'Show every match' : 'Show every closed match'}
              </Link>
            </p>
          )}
          {state === 'closed' ? (
            <ClosedList offline={offline} occurrence={occurrence} />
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
                      {q.hasNextPage && <LoadMore q={q} />}
                    </>
                  )
                const lostItems = lost.data ?? []
                // Integrity first: a lost-match list that is still loading or failed is said, never silently left out.
                const lostState = lost.isError ? (
                  <p role="alert" className="text-small" data-testid="lost-state">
                    <StatusBadge status="save_failed" label="Not loaded" /> Could not check for confirmed matches whose bank transaction is gone, so some may need review and are not shown here. Nothing was changed.{' '}
                    <Button size="sm" variant="ghost" onClick={() => void lost.refetch()}>Try again</Button>
                  </p>
                ) : lost.isPending ? (
                  <p role="status" className="text-small text-muted-foreground" data-testid="lost-state">Checking for confirmed matches whose bank transaction is gone…</p>
                ) : null
                // Suggestions for one occurrence sit together: more than one is an ambiguity the person has to settle.
                const perOccurrence = new Map<string, PaymentMatch[]>()
                for (const m of shown) perOccurrence.set(m.occurrence_id, [...(perOccurrence.get(m.occurrence_id) ?? []), m])
                const groups = [...perOccurrence.values()]
                if (groups.length === 0 && lostItems.length === 0)
                  return (
                    <>
                    {lostState}
                    <EmptyState level={2} id="matches-empty" title={occurrence ? 'Nothing in this list for that occurrence.' : 'Nothing to review'} icon={Inbox}>
                      {occurrence ? null : 'No suggestions are waiting. Run matching to look again, or record a payment from the monthly view.'}
                    </EmptyState>
                    </>
                  )
                return (
                  <>
                    {lostState}
                    <div ref={queue} className="space-y-3" role="list" aria-label="To review">
                      {lostItems.map((m, i) => (
                        <div role="listitem" key={'lost-' + m.id}>
                          <LostMatchCard match={m} offline={offline} current={current === 'lost-' + m.id} onFocus={() => focusCard('lost-' + m.id, i)} />
                        </div>
                      ))}
                      {lost.hasNextPage && (
                        <div role="listitem">
                          <LoadMore q={lost} label="Load more lost matches" />
                        </div>
                      )}
                      {groups.map((g, i) => {
                        const key = 'occ-' + g[0]!.occurrence_id
                        return (
                          <div role="listitem" key={key}>
                            <OccurrenceCard matches={g} kept={kept} offline={offline} onSaved={onSaved} onHold={onHold} current={current === key} onFocus={() => focusCard(key, lostItems.length + i)} />
                          </div>
                        )
                      })}
                    </div>
                    {q.hasNextPage && <LoadMore q={q} />}
                  </>
                )
              }}
            </QueryState>
          )}
        </div>
        <aside aria-label="About payment matches" className="min-w-0 space-y-4">
          <RecentlyDecided offline={offline} occurrence={occurrence} />
          <HowMatchesWork />
        </aside>
      </div>
    </section>
  )
}

function LoadMore({ q, label = 'Load more' }: { q: { isFetchingNextPage: boolean; fetchNextPage: () => unknown }; label?: string }) {
  return (
    <Button variant="outline" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
      {q.isFetchingNextPage ? 'Loading…' : label}
    </Button>
  )
}

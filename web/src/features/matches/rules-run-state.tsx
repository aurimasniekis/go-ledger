import { StatusBadge } from '@/components/status-badge'
import { formatInstantUtc } from '@/lib/format'
import { useLatestRun } from './api'
import type { MatchingRunResult, RulesIncompleteReason } from './types'

const REASON_TEXT: Record<RulesIncompleteReason, string> = {
  evaluation_budget: 'the run reached its limit of 100,000 rule evaluations',
  time_limit: 'the run spent its 10 seconds on rules',
  cancelled: 'the run was cancelled while rules were being evaluated',
  evaluation_errors: 'a rule failed on some pairs (counted as no match)',
  rules_skipped: 'a rule could not be loaded or compiled and was skipped',
}

/** Words for the reasons the server gave, in its order. */
export function reasonsText(reasons: readonly string[] | undefined): string {
  const parts = (reasons ?? []).map((r) => REASON_TEXT[r as RulesIncompleteReason] ?? r)
  return parts.length ? parts.join('; ') : 'the server gave no reason'
}

/** The warning for a run whose rule evaluation was incomplete: nothing was confirmed for the pairs the rules could not judge. */
export function RulesIncompleteNote({ run }: { run: Pick<MatchingRunResult, 'rules_incomplete' | 'rules_incomplete_reasons'> }) {
  if (!run.rules_incomplete) return null
  return (
    <p role="status" className="text-sm" data-testid="rules-incomplete">
      <StatusBadge status="stale" label="Rules incomplete" /> The last matching run did not evaluate every matching rule: {reasonsText(run.rules_incomplete_reasons)}.
      Nothing was confirmed automatically for the pairs those rules could not judge; they are only suggestions (reason <code>rules_incomplete</code>) for you to decide.
    </p>
  )
}

/**
 * What the latest matching run did with the rules: a warning when it hit a bound, a plain note when the state is not known yet
 * (the server keeps it in memory, so it is unknown after a restart until the next run), nothing when every rule was evaluated.
 * A failed read shows nothing here: the matches themselves do not depend on it.
 */
export function RulesRunState({ showUnknown }: { showUnknown?: boolean }) {
  const q = useLatestRun()
  if (!q.data) {
    return showUnknown && q.isError ? (
      <p role="status" className="text-sm text-muted-foreground" data-testid="rules-run-unreadable">
        The state of the last matching run could not be read{q.error instanceof Error ? `: ${q.error.message.replace(/[.\s]+$/, '')}` : ''}. Rules that were not all evaluated would still only be suggested, never confirmed.
      </p>
    ) : null
  }
  if (q.data.failed) {
    // A failed run says nothing about the rules: never read it as "every rule was evaluated".
    return (
      <p role="status" className="text-sm" data-testid="rules-run-failed">
        <StatusBadge status="stale" label="Run failed" /> The last matching run{q.data.at ? ` (${formatInstantUtc(q.data.at)})` : ''} failed before it finished, so it is not known whether every rule was evaluated. Nothing it did not finish was changed; the next run (one follows each bank refresh) decides again.
      </p>
    )
  }
  if (!q.data.ran || !q.data.run) {
    return showUnknown ? (
      <p role="status" className="text-sm text-muted-foreground" data-testid="rules-run-unknown">
        Unknown since the server started: no matching run has finished since then, so it is not known whether every rule was evaluated (never read this as complete). The next run (one follows each bank refresh) shows it here.
      </p>
    ) : null
  }
  if (!q.data.run.rules_incomplete) return null
  return (
    <div data-testid="rules-run-incomplete">
      <RulesIncompleteNote run={q.data.run} />
      {q.data.at && <p className="text-xs text-muted-foreground">Run finished {formatInstantUtc(q.data.at)}.</p>}
    </div>
  )
}

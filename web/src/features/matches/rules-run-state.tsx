import { Fragment, type ReactNode } from 'react'
import { CircleAlert, CircleHelp, OctagonX } from 'lucide-react'
import { Count } from '@/components/count'
import { formatInstantUtc } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useLatestRun } from './api'
import type { MatchingRunResult, RulesIncompleteReason } from './types'

const REASON_TEXT: Record<RulesIncompleteReason, ReactNode> = {
  evaluation_budget: <>the run reached its limit of <Count value={100000} /> rule evaluations</>,
  time_limit: 'the run spent its 10 seconds on rules',
  cancelled: 'the run was cancelled while rules were being evaluated',
  evaluation_errors: 'a rule failed on some pairs (counted as no match)',
  rules_skipped: 'a rule could not be loaded or compiled and was skipped',
}

/** Words for the reasons the server gave, in its order. */
export function reasonsText(reasons: readonly string[] | undefined): ReactNode {
  const parts = (reasons ?? []).map((r) => REASON_TEXT[r as RulesIncompleteReason] ?? r)
  if (!parts.length) return 'the server gave no reason'
  return parts.map((part, i) => (
    <Fragment key={i}>
      {i > 0 && '; '}
      {part}
    </Fragment>
  ))
}

const TONE = {
  error: { Icon: OctagonX, box: 'border-status-error bg-status-error-bg', ink: 'text-status-error' },
  stale: { Icon: CircleAlert, box: 'border-status-stale bg-status-stale-bg', ink: 'text-status-stale' },
  quiet: { Icon: CircleHelp, box: 'border-border bg-surface', ink: 'text-muted-foreground' },
} as const

/**
 * The run's integrity signal as a notice (spec v2 2.9): a tinted box with the tone's icon and a short title in the tone's
 * ink, then the explanation in body ink. error for a failed run, stale for incomplete or unreadable, quiet when the state
 * is only not known yet. The icon and the title carry the meaning; colour only reinforces it.
 */
function RunNotice({ tone, title, testId, children }: { tone: keyof typeof TONE; title: string; testId: string; children: ReactNode }) {
  const t = TONE[tone]
  return (
    <div role="status" data-testid={testId} data-tone={tone} className={cn('flex items-start gap-2.5 rounded-xl border p-3 text-small', t.box)}>
      <t.Icon aria-hidden className={cn('mt-px size-4 shrink-0', t.ink)} />
      <div className="min-w-0 space-y-0.5 [overflow-wrap:anywhere]">
        <p className={cn('font-semibold', t.ink)}>{title}</p>
        {children}
      </div>
    </div>
  )
}

/** The warning for a run whose rule evaluation was incomplete: nothing was confirmed for the pairs the rules could not judge. */
export function RulesIncompleteNote({ run, at }: { run: Pick<MatchingRunResult, 'rules_incomplete' | 'rules_incomplete_reasons'>; at?: string }) {
  if (!run.rules_incomplete) return null
  return (
    <RunNotice tone="stale" title="Rules incomplete" testId="rules-incomplete">
      <p>
        The last matching run did not evaluate every matching rule: {reasonsText(run.rules_incomplete_reasons)}. Nothing was confirmed automatically for the pairs those rules could not judge; they are only suggestions
        (reason <code>rules_incomplete</code>) for you to decide.
      </p>
      {at && <p className="text-xs text-muted-foreground">Run finished {formatInstantUtc(at)}.</p>}
    </RunNotice>
  )
}

/**
 * What the latest matching run did with the rules: an error notice when it failed, a stale notice when it hit a bound or
 * its state could not be read, a quiet note when the state is not known yet
 * (the server keeps it in memory, so it is unknown after a restart until the next run), nothing when every rule was evaluated.
 * A failed read shows nothing here: the matches themselves do not depend on it.
 */
export function RulesRunState({ showUnknown }: { showUnknown?: boolean }) {
  const q = useLatestRun()
  if (!q.data) {
    return showUnknown && q.isError ? (
      <RunNotice tone="stale" title="Last run could not be read" testId="rules-run-unreadable">
        <p>
          The state of the last matching run could not be read{q.error instanceof Error ? `: ${q.error.message.replace(/[.\s]+$/, '')}` : ''}. Rules that were not all evaluated would still only be suggested, never confirmed.
        </p>
      </RunNotice>
    ) : null
  }
  if (q.data.failed) {
    // A failed run says nothing about the rules: never read it as "every rule was evaluated".
    return (
      <RunNotice tone="error" title="Last matching run failed" testId="rules-run-failed">
        <p>
          The last matching run{q.data.at ? ` (${formatInstantUtc(q.data.at)})` : ''} failed before it finished, so it is not known whether every rule was evaluated. Nothing it did not finish was changed; the next run (one follows each
          bank refresh) decides again.
        </p>
      </RunNotice>
    )
  }
  if (!q.data.ran || !q.data.run) {
    return showUnknown ? (
      <RunNotice tone="quiet" title="Last run not known yet" testId="rules-run-unknown">
        <p>
          Unknown since the server started: no matching run has finished since then, so it is not known whether every rule was evaluated (never read this as complete). The next run (one follows each bank refresh) shows it here.
        </p>
      </RunNotice>
    ) : null
  }
  if (!q.data.run.rules_incomplete) return null
  return (
    <div data-testid="rules-run-incomplete">
      <RulesIncompleteNote run={q.data.run} at={q.data.at ?? undefined} />
    </div>
  )
}

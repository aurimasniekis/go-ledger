import { cn } from '@/lib/utils'
import { formatCount } from '@/lib/format'
import { Chip } from '@/components/chips'
import { InstantText } from '@/components/formatted'
import type { MatchingRule, RuleRunOutcome, RuleRunReason } from './types'

/** Each reason code in words (ADR-0106), as the run-level notice words the run's reasons. */
export const RULE_REASON_TEXT: Record<RuleRunReason, string> = {
  evaluation_budget: 'the run reached its limit of 100,000 rule evaluations first',
  time_limit: 'the run spent its 10 seconds on rules first',
  cancelled: 'the run was cancelled first',
  evaluation_errors: 'it failed on some pairs (each counted as no match)',
  not_compiled: 'its expression no longer compiles, so it was not evaluated',
  run_failed: 'the run ended with an error',
}

const OUTCOME: Record<RuleRunOutcome, string> = { complete: 'Complete', incomplete: 'Incomplete', failed: 'Failed' }

/** The reasons in the server's order, as one sentence part. */
export const ruleReasonsText = (reasons: readonly string[]) => reasons.map((r) => RULE_REASON_TEXT[r as RuleRunReason] ?? r).join('; ')

const plural = (n: number, one: string, many = one + 's') => `${formatCount(n)} ${n === 1 ? one : many}`

/** What the rule matched, in words: "Matched 3 of 120 pairs, 2 errors" ("at least 3" when incomplete). Null when failed. */
export function runCounts(r: NonNullable<MatchingRule['last_run']>): string | null {
  if (r.evaluated === null || r.matched === null) return null
  const matched = `${r.outcome === 'incomplete' ? 'at least ' : ''}${formatCount(r.matched)}`
  return `Matched ${matched} of ${plural(r.evaluated, 'pair')}${r.errors ? `, ${plural(r.errors, 'error')}` : ''}`
}

/**
 * A rule's last run (ADR-0106): the outcome in words (Failed and Incomplete as tinted chips, never colour alone), when,
 * what it matched, the reasons, and "before your last change" when the rule changed since. Null is "Never run": no run
 * has evaluated the rule (a rule that is disabled or archived is not evaluated and keeps its earlier outcome).
 * compact: the list row (outcome and when on one line, the rest under it); otherwise the rule page's sentence.
 */
export function RuleLastRun({ r, compact = false, labelled = false, className }: { r: Pick<MatchingRule, 'last_run' | 'version'>; compact?: boolean; labelled?: boolean; className?: string }) {
  const run = r.last_run
  if (!run) {
    return (
      <span className={cn('text-muted-foreground', className)} data-testid="rule-last-run" data-outcome="never">
        {labelled ? 'Last run: never. No matching run has evaluated this rule yet.' : 'Never run'}
      </span>
    )
  }
  const counts = runCounts(run)
  const older = run.rule_version < r.version
  const chip =
    run.outcome === 'complete' ? (
      <span className="font-medium">{OUTCOME.complete}</span>
    ) : (
      <Chip className={cn('h-auto min-h-5 px-1.5 whitespace-normal', run.outcome === 'failed' ? 'bg-status-error-bg text-status-error' : 'bg-status-stale-bg text-status-stale')}>{OUTCOME[run.outcome]}</Chip>
    )
  const detail = [counts, run.reasons.length ? (counts ? `because ${ruleReasonsText(run.reasons)}` : `Because ${ruleReasonsText(run.reasons)}`) : null].filter(Boolean).join(': ')
  return (
    <span className={cn('block min-w-0 [overflow-wrap:break-word]', className)} data-testid="rule-last-run" data-outcome={run.outcome}>
      <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        {labelled && <span className="text-muted-foreground">Last run:</span>}
        {chip}
        <span className="text-muted-foreground">
          <span aria-hidden>· </span>
          <InstantText value={run.at} wrap />
        </span>
      </span>
      {detail && <span className={cn('block text-muted-foreground', compact && 'text-label')}>{detail}.</span>}
      {older && <span className={cn('block text-muted-foreground', compact && 'text-label')}>Before your last change: it ran version {run.rule_version}.</span>}
    </span>
  )
}

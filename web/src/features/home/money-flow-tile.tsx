import { Link } from '@tanstack/react-router'
import type { UseQueryResult } from '@tanstack/react-query'
import { ArrowDownLeft, ArrowUpRight, History } from 'lucide-react'
import { StatTile } from '@/components/stat-tile'
import { Money } from '@/components/money'
import { CompareBars } from '@/components/charts'
import { FailedState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import { cn } from '@/lib/utils'
import type { CashFlow } from '@/features/cash-flow/types'
import { flowTileProps, incompleteNote, type FlowTileProps } from './home-model'

const TITLE = { in: 'Money in', out: 'Money out' } as const
const ICON = { in: ArrowDownLeft, out: ArrowUpRight } as const

/**
 * W3 Money in and W4 Money out (spec v2 5.3) from `GET /cash-flow` (ADR-0088). Loading and failure are per tile; the
 * figures come from flowTileProps, which only picks server fields.
 */
export function MoneyFlowTile({ kind, query, reporting, className }: { kind: 'in' | 'out'; query: UseQueryResult<CashFlow>; reporting?: string | null; className?: string }) {
  if (query.isPending) {
    return (
      <StatTile
        label={TITLE[kind]}
        icon={ICON[kind]}
        tone={kind === 'in' ? 'paid' : 'primary'}
        className={className}
        value={
          <div role="status">
            <span className="sr-only">Loading {TITLE[kind].toLowerCase()}…</span>
            <Skeleton className="h-8 w-32" />
            <Skeleton className="mt-2 h-3 w-24" />
          </div>
        }
      />
    )
  }
  if (!query.data) {
    return (
      <StatTile
        label={TITLE[kind]}
        icon={ICON[kind]}
        tone={kind === 'in' ? 'paid' : 'primary'}
        className={className}
        value={<FailedState bare title={TITLE[kind] + ' not loaded'} error={query.error} onRetry={() => void query.refetch()} />}
      />
    )
  }
  // Called, not mounted, so the loading, failed and loaded tiles are the same StatTile and its region stays in place.
  return FlowTileView({ ...flowTileProps(query.data, kind, reporting), className })
}

/** The caveat under a comparison whose history is incomplete: the previous figure is shown, never as if it were whole. */
function Incomplete({ text, testId, className }: { text: string | null; testId: string; className?: string }) {
  if (!text) return null
  return (
    <p data-testid={testId} className={cn('mt-1 flex items-start gap-1.5 text-xs text-muted-foreground', className)}>
      <History aria-hidden className="mt-0.5 size-3.5 shrink-0 text-status-stale" />
      <span>{text}</span>
    </p>
  )
}

/**
 * The tile itself, from FlowTileProps only. The comparison is the server's previous-span figure labelled with what it is
 * ("Same days last month (1–18 Oct): 3 342.00 EUR"), with a caveat when some accounts' history starts after that span:
 * no change chip, percentage, difference or net. Each further currency is its own row (never added together). The bars
 * are geometry from the two server figures, named by month, beside them as text.
 */
export function FlowTileView({ kind, caption, compareWords, compareSpan, compareFrom, barLabels, lead, others, notes, className }: FlowTileProps & { className?: string }) {
  return (
    <StatTile
      label={TITLE[kind]}
      caption={caption}
      icon={ICON[kind]}
      tone={kind === 'in' ? 'paid' : 'primary'}
      className={className}
      value={lead ? <Money amount={lead.amount.amount} currency={lead.amount.currency} size="tile" /> : <span className="text-small text-muted-foreground">No bank accounts</span>}
      sub={
        lead ? (
          <>
            <p data-testid={'flow-' + kind + '-compare'}>
              {compareWords} <span className="whitespace-nowrap">({compareSpan}):</span> <Money amount={lead.previous.amount} currency={lead.previous.currency} size="inline" className="font-medium text-foreground" />
            </p>
            <Incomplete text={incompleteNote(lead, compareFrom)} testId={'flow-' + kind + '-incomplete'} />
          </>
        ) : undefined
      }
      footer={
        <div className="space-y-1">
          {others.length > 0 && (
            <ul className="space-y-1" data-testid={'flow-' + kind + '-others'}>
              {others.map((l) => (
                <li key={l.currency} className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <Money amount={l.amount.amount} currency={l.amount.currency} size="row" className="text-foreground" />
                  {/* The lead line already said what the span is: here the span alone ("1 Nov: 0.00 GBP"), on the same line when it fits. */}
                  <span className="ml-auto text-right">
                    <span className="whitespace-nowrap">{compareSpan}:</span> <Money amount={l.previous.amount} currency={l.previous.currency} size="inline" />
                  </span>
                  <Incomplete text={incompleteNote(l, compareFrom, incompleteNote(lead!, compareFrom) !== null)} testId={'flow-' + kind + '-incomplete-' + l.currency} className="mt-0 w-full" />
                </li>
              ))}
            </ul>
          )}
          {/* The notes cover the whole tile: under a further currency's row a rule sets them apart, so they never read as
              that currency's notes (S1b design re-review, A). */}
          <div data-testid={'flow-' + kind + '-notes'} className={cn('space-y-0.5', others.length > 0 && 'border-t border-border pt-1.5')}>
            {notes.map((n) => (
              <div key={n.key} data-testid={'flow-' + kind + '-note-' + n.key}>
                <p>{n.text}</p>
                {n.links && (
                  <ul className="mt-0.5 space-y-0.5">
                    {n.links.map((l) => (
                      <li key={l.id}>
                        <Link to="/transactions/$id" params={{ id: l.id }} className="text-link underline underline-offset-4">
                          {l.label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        </div>
      }
    >
      {lead && <CompareBars current={Number(lead.amount.amount)} previous={Number(lead.previous.amount)} labels={barLabels} className="mt-2" />}
    </StatTile>
  )
}

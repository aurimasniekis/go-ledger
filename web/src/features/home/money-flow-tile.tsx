import { Link } from '@tanstack/react-router'
import type { UseQueryResult } from '@tanstack/react-query'
import { ArrowDownLeft, ArrowUpRight } from 'lucide-react'
import { StatTile } from '@/components/stat-tile'
import { Money } from '@/components/money'
import { CompareBars } from '@/components/charts'
import { FailedState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import type { CashFlow } from '@/features/cash-flow/types'
import { flowTileProps, type FlowTileProps } from './home-model'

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

/**
 * The tile itself, from FlowTileProps only. The comparison is the server's previous-span figure with its span as the
 * label ("1-18 Oct: 3 342.00 EUR"): no change chip, percentage, difference or net. Each further currency is its own
 * row (never added together). The bars are geometry from the two server figures, beside them as text.
 */
export function FlowTileView({ kind, caption, compareLabel, lead, others, notes, className }: FlowTileProps & { className?: string }) {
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
          <p data-testid={'flow-' + kind + '-compare'}>
            {compareLabel}: <Money amount={lead.previous.amount} currency={lead.previous.currency} size="inline" className="font-medium text-foreground" />
          </p>
        ) : undefined
      }
      footer={
        <div className="space-y-2">
          {others.length > 0 && (
            <ul className="space-y-1" data-testid={'flow-' + kind + '-others'}>
              {others.map((l) => (
                <li key={l.currency} className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span>{l.currency}</span>
                  <Money amount={l.amount.amount} currency={l.amount.currency} size="row" className="text-foreground" />
                  <span className="w-full text-right">
                    {compareLabel}: <Money amount={l.previous.amount} currency={l.previous.currency} size="inline" />
                  </span>
                </li>
              ))}
            </ul>
          )}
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
      }
    >
      {lead && <CompareBars current={Number(lead.amount.amount)} previous={Number(lead.previous.amount)} className="mt-3" />}
    </StatTile>
  )
}

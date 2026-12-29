import { Link } from '@tanstack/react-router'
import type { UseQueryResult } from '@tanstack/react-query'
import { ArrowDownLeft, ArrowUpRight, History } from 'lucide-react'
import { StatTile } from '@/components/stat-tile'
import { TextWithAmounts } from '@/components/formatted'
import { Money } from '@/components/money'
import { CompareBars } from '@/components/charts'
import { FailedState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import { cn } from '@/lib/utils'
import { isZeroAmount } from '@/features/month/month'
import type { CashFlow } from '@/features/cash-flow/types'
import { flowTileProps, incompleteNote, type FlowLine, type FlowTileProps } from './home-model'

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
 * The weekly bars of one currency (spec W3/W4, ADR-0094, ADR-0092 points 12 to 19): the period's weeks against
 * compare_to's, from the server's weeks only. The bars are geometry (Number of the server's strings, for drawing only)
 * and hidden from screen readers; each has a read-out with its days and the server's amount on hover and focus, and the
 * same weeks are an sr-only table with every amount as the server sent it. Nothing is drawn without weeks, nor for a
 * currency with nothing in any week.
 */
function WeeklyBars({ kind, line, labels, periodLabel, compareLabel, size, className }: { kind: 'in' | 'out'; line: FlowLine; labels: [string, string]; periodLabel: string; compareLabel: string; size?: 'md' | 'sm'; className?: string }) {
  if (line.weeks.length === 0 && line.previousWeeks.length === 0) return null
  // Each bar: Number of the server's string for its height only, the week's days for its width, and a read-out with the
  // server's amount and the week's dates as text.
  const bars = (ws: FlowLine['weeks']) =>
    ws.map((w) => ({
      value: Number(w.amount.amount),
      days: w.days,
      offset: w.offset,
      readout: (
        <>
          {w.label}: <Money amount={w.amount.amount} currency={w.amount.currency} size="inline" className="font-medium" fit />
        </>
      ),
    }))
  // A currency with nothing in either span draws no bars: its row already says "0.00 GBP" for both (the table stays).
  const nothing = [...line.weeks, ...line.previousWeeks].every((w) => isZeroAmount(w.amount.amount))
  const groups = [
    { name: periodLabel, weeks: line.weeks },
    { name: compareLabel, weeks: line.previousWeeks },
  ]
  return (
    <div className="w-full" data-testid={'flow-' + kind + '-weeks-' + line.currency}>
      {!nothing && <CompareBars weeks={[bars(line.weeks), bars(line.previousWeeks)]} size={size} labels={labels} name={TITLE[kind] + ' by week, ' + line.currency + ', bars'} className={className} />}
      {/* sr-only on the wrapper: a table ignores the 1 px width and would widen the page at 320 px. */}
      <div className="sr-only">
        <table>
          <caption>
            {TITLE[kind]} by week, {line.currency}
          </caption>
          <thead>
            <tr>
              <th scope="col">Week</th>
              <th scope="col">{TITLE[kind]}</th>
            </tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.name}>
              <tr>
                <th scope="rowgroup" colSpan={2}>
                  {g.name}
                </th>
              </tr>
              {g.weeks.map((w) => (
                <tr key={w.from}>
                  <th scope="row">{w.label}</th>
                  <td>
                    <Money amount={w.amount.amount} currency={w.amount.currency} size="inline" fit />
                  </td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </div>
  )
}

/**
 * The tile itself, from FlowTileProps only. The comparison is the server's previous-span figure labelled with what it is
 * ("Same days last month (1–18 Oct): 3 342.00 EUR"), with a caveat when some accounts' history starts after that span:
 * no change chip, percentage, difference or net. Each further currency is its own row (never added together), with its
 * own weekly bars. The bars are the server's weeks, named by month, with the same weeks as a table for screen readers.
 */
export function FlowTileView({ kind, caption, compareLabel, compareWords, compareSpan, compareFrom, barLabels, periodLabel, lead, others, notes, className }: FlowTileProps & { className?: string }) {
  // A further currency's bars are compact, so the tiles keep the 1440x900 fold (ADR-0092).
  const weekly = (line: FlowLine, cls: string, size: 'md' | 'sm') => <WeeklyBars kind={kind} line={line} labels={barLabels} periodLabel={periodLabel} compareLabel={compareLabel} size={size} className={cls} />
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
            <p data-testid={'flow-' + kind + '-compare'} className="@container">
              {compareWords} <span className="whitespace-nowrap">({compareSpan}):</span> <Money amount={lead.previous.amount} currency={lead.previous.currency} size="inline" className="font-medium text-foreground" fit />
            </p>
            <Incomplete text={incompleteNote(lead, compareFrom)} testId={'flow-' + kind + '-incomplete'} />
          </>
        ) : undefined
      }
      footer={
        <div className="space-y-1">
          {others.length > 0 && (
            <ul className="space-y-2" data-testid={'flow-' + kind + '-others'}>
              {others.map((l) => (
                <li key={l.currency} className="@container flex flex-wrap items-baseline justify-between gap-x-2">
                  <Money amount={l.amount.amount} currency={l.amount.currency} size="row" className="text-foreground" fit />
                  {/* The lead line already said what the span is: here the span alone ("1 Nov: 0.00 GBP"), on the same line when it fits. */}
                  <span className="ml-auto text-right">
                    <span className="whitespace-nowrap">{compareSpan}:</span> <Money amount={l.previous.amount} currency={l.previous.currency} size="inline" fit alignEnd />
                  </span>
                  <Incomplete text={incompleteNote(l, compareFrom, incompleteNote(lead!, compareFrom) !== null)} testId={'flow-' + kind + '-incomplete-' + l.currency} className="mt-0 w-full" />
                  {weekly(l, 'mt-1', 'sm')}
                </li>
              ))}
            </ul>
          )}
          {/* The notes cover the whole tile: under a further currency's row a rule sets them apart, so they never read as
              that currency's notes (S1b design re-review, A). */}
          <div data-testid={'flow-' + kind + '-notes'} className={cn('space-y-0.5', others.length > 0 && 'border-t border-border pt-1.5')}>
            {notes.map((n) => (
              <div key={n.key} data-testid={'flow-' + kind + '-note-' + n.key}>
                <p><TextWithAmounts text={n.text} /></p>
                {n.see && (
                  <Link to="/transactions" search={n.see.search} className="text-link underline underline-offset-4">
                    {n.see.label}
                  </Link>
                )}
                {n.links && n.links.length > 0 && (
                  <ul className="mt-0.5 space-y-0.5">
                    {n.links.map((l) => (
                      <li key={l.id}>
                        <Link to="/transactions/$id" params={{ id: l.id }} className="text-link underline underline-offset-4">
                          <TextWithAmounts text={l.label} />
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
      {lead && weekly(lead, 'mt-1.5', 'md')}
    </StatTile>
  )
}

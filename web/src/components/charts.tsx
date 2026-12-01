import { cn } from '@/lib/utils'

/**
 * Small hand-drawn SVG charts (decision UI-4, spec v2 2.4). They take plain numbers for geometry only: callers convert
 * the server's decimal strings with Number for drawing and never show those numbers. Both are decorative (aria-hidden):
 * put the values they draw beside them as text.
 */

/** A sparkline over the values, left to right, with an optional soft fill. Flat when every value is equal. */
export function Spark({
  values,
  width = 120,
  height = 32,
  fill = false,
  fluid = false,
  className,
}: {
  values: number[]
  width?: number
  height?: number
  fill?: boolean
  /** Stretch to the container's width. */
  fluid?: boolean
  className?: string
}) {
  if (values.length < 2) return null
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  const pts = values.map((v, i) => [(i / (values.length - 1)) * (width - 2) + 1, max === min ? height / 2 : height - 2 - ((v - min) / span) * (height - 4)])
  const d = pts.map((p, i) => (i ? 'L' : 'M') + p[0]!.toFixed(1) + ' ' + p[1]!.toFixed(1)).join(' ')
  return (
    <svg
      aria-hidden
      data-chart="spark"
      viewBox={`0 0 ${width} ${height}`}
      height={height}
      width={fluid ? '100%' : width}
      preserveAspectRatio={fluid ? 'none' : undefined}
      className={cn('block shrink-0 text-chart-1', className)}
    >
      {fill && <path d={`${d} L ${width - 1} ${height} L 1 ${height} Z`} fill="currentColor" opacity={0.1} />}
      <path d={d} fill="none" stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/**
 * Two horizontal bars comparing a figure with the server's figure for an earlier span (Money in "Nov so far" against
 * "1-18 Oct"). Geometry only: the longer bar fills the width, the other is scaled to it, and both amounts are shown as
 * text beside the chart. No difference or percentage is drawn or written.
 *
 * With `weeks` it draws the two spans week by week instead (spec W3/W4, ADR-0094): the current span's weeks, then the
 * earlier span's, each group named by its label, every bar scaled to the largest week of both. The weeks are the
 * server's own, one bar each; `current` and `previous` are then unused. A week of zero is a 1 px line on the track
 * colour and any other week is at least 3 px tall, so a small amount never reads as nothing, nor nothing as a small one.
 */
export function CompareBars({
  current = 0,
  previous = 0,
  weeks,
  size = 'md',
  labels,
  className,
}: {
  current?: number
  previous?: number
  weeks?: [number[], number[]]
  /** Weekly bars only: 'sm' is the compact height for a further currency's row. */
  size?: 'md' | 'sm'
  labels?: [string, string]
  className?: string
}) {
  if (weeks) return <WeekBars weeks={weeks} size={size} labels={labels} className={className} />
  const max = Math.max(Math.abs(current), Math.abs(previous)) || 1
  const width = (v: number) => `${Math.max(2, (Math.abs(v) / max) * 100)}%`
  const bars = [
    { value: current, fill: 'bg-chart-1' },
    { value: previous, fill: 'bg-muted-foreground/45' },
  ]
  // With labels, each bar gets its name in front ("Nov", "Oct") so the pair reads without a legend; the figures beside
  // the bars carry the meaning for screen readers, so the bars stay hidden from them.
  return (
    <div aria-hidden data-chart="compare" className={cn(labels ? 'grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1' : 'space-y-1', className)}>
      {bars.map((b, i) => [
        labels ? (
          <span key={'l' + i} className="text-label leading-none text-muted-foreground">
            {labels[i]}
          </span>
        ) : null,
        <div key={'b' + i} className="h-1.5 rounded-full bg-chart-track">
          <div className={cn('h-full rounded-full', b.fill)} style={{ width: width(b.value) }} />
        </div>,
      ])}
    </div>
  )
}

const COMPARE_FILL = ['bg-chart-1', 'bg-muted-foreground/45'] as const

function WeekBars({ weeks, size, labels, className }: { weeks: [number[], number[]]; size: 'md' | 'sm'; labels?: [string, string]; className?: string }) {
  const max = Math.max(...weeks[0].map(Math.abs), ...weeks[1].map(Math.abs), 0) || 1
  // The two groups sit side by side on one line, so the tile is no taller than with the two total bars. The names
  // ("Nov", "Oct") tell the groups apart, not their colours; the amounts are in the tile's table for screen readers.
  return (
    <div aria-hidden data-chart="compare" data-variant="weeks" className={cn('grid grid-cols-2 gap-x-3', className)}>
      {weeks.map((values, i) => (
        <div key={i} data-weeks={i === 0 ? 'current' : 'previous'} className="flex min-w-0 items-end gap-1.5">
          {labels && <span className="text-label leading-none text-muted-foreground">{labels[i]}</span>}
          <div className={cn('flex min-w-0 flex-1 items-end gap-0.5', size === 'sm' ? 'h-3' : 'h-4')}>
            {values.map((v, j) => (
              <span
                key={j}
                data-bar
                className={cn('max-w-3 flex-1 rounded-[2px]', v === 0 ? 'bg-chart-track' : COMPARE_FILL[i])}
                style={{ height: v === 0 ? '1px' : `max(3px, ${(Math.abs(v) / max) * 100}%)` }}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

/** Vertical bars (e.g. weekly money in), the last one highlighted. Every bar is at least 6% tall so a zero still shows. */
export function Bars({ values, className }: { values: number[]; className?: string }) {
  const max = Math.max(...values.map((v) => Math.abs(v)), 0) || 1
  return (
    <div aria-hidden data-chart="bars" className={cn('flex h-10 items-end gap-1.5', className)}>
      {values.map((v, i) => (
        <span
          key={i}
          className={cn('flex-1 rounded-sm', i === values.length - 1 ? 'bg-chart-1' : 'bg-chart-track')}
          style={{ height: `${Math.max(6, (Math.abs(v) / max) * 100)}%` }}
        />
      ))}
    </div>
  )
}

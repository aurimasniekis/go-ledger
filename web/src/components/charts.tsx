import { useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { useGhost } from '@/lib/ghost'
import { formatCount, SEP } from '@/lib/format'

/**
 * Small hand-drawn charts (decision UI-4, spec v2 2.4). They take plain numbers for geometry only: callers convert the
 * server's decimal strings with Number for drawing and never show those numbers. Spark, AreaChart and Bars are
 * decorative (aria-hidden): put the values they draw beside them as text. ColumnChart and LineChart carry their
 * figures themselves: a text list for screen readers and one tab stop that reads them out with the arrow keys
 * (ADR-0124). Their axis figures are not drawn in Ghost mode.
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

/** One week of CompareBars' weekly form. */
export interface WeekBar {
  /** Geometry only: Number of the server's decimal string, never shown. */
  value: number
  /** The days the week covers, 1 to 7: a week the server cut at a span's end is drawn that much narrower. Default 7. */
  days?: number
  /** The days of its Monday-start week before the first day it covers (0 Monday to 6 Sunday): where a cut first week sits. */
  offset?: number
  /** The week's sighted read-out ("2–8 Nov: 2 950.00 EUR"), shown on hover and on keyboard focus. */
  readout?: ReactNode
}

/**
 * Two horizontal bars comparing a figure with the server's figure for an earlier span (Money in "Nov so far" against
 * "1-18 Oct"). Geometry only: the longer bar fills the width, the other is scaled to it, and both amounts are shown as
 * text beside the chart. No difference or percentage is drawn or written.
 *
 * With `weeks` it draws the two spans week by week instead (spec W3/W4, ADR-0094): the current span's weeks, then the
 * earlier span's, each group named by its label, every bar on one scale for both groups (see weekScale). The weeks are
 * the server's own, one bar each; `current` and `previous` are then unused. A week of zero is a 1 px line on the track
 * colour and any other week is at least 3 px tall, so a small amount never reads as nothing, nor nothing as a small one.
 * Each week has a slot of the same width in both groups, and its bar covers the slot's days it counts: a week the
 * server cut at a span's end ("1 Nov", a Sunday; "14–17 Dec", in progress) is drawn narrower, where its days fall.
 * With `name` and a read-out on every week, the chart is one tab stop: hover, or focus and the arrow keys, show a week's
 * read-out above the bars (also announced politely); the bars themselves stay hidden from screen readers.
 */
export function CompareBars({
  current = 0,
  previous = 0,
  weeks,
  size = 'md',
  labels,
  name,
  className,
}: {
  current?: number
  previous?: number
  weeks?: [(number | WeekBar)[], (number | WeekBar)[]]
  /** Weekly bars only: 'sm' is the compact height for a further currency's row. */
  size?: 'md' | 'sm'
  labels?: [string, string]
  /** Weekly bars only: the chart's accessible name; with a read-out on every week it makes the chart focusable. */
  name?: string
  className?: string
}) {
  if (weeks) {
    const asBar = (w: number | WeekBar): WeekBar => (typeof w === 'number' ? { value: w } : w)
    return <WeekBars weeks={[weeks[0].map(asBar), weeks[1].map(asBar)]} size={size} labels={labels} name={name} className={className} />
  }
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

/** A cut scale needs the largest week to be more than this many times the next largest. */
const CUT_RATIO = 3
/** A cut scale tops out at this multiple of the next largest week, which then stands at two thirds of the height. */
const CUT_HEADROOM = 1.5
/** A cut scale never tops below the largest week divided by this: a tiny week next to the outlier stays small. */
const CUT_FLOOR_DIVISOR = 8
/** A month span has at most six Monday-start weeks; every group gets at least that many slots, so slots match. */
const MIN_SLOTS = 6

/**
 * The top of the weekly bars' one scale. Linear to the largest week, unless that week is more than three times the
 * next largest: then the scale tops at 1.5 times the next largest, but never below an eighth of the largest, so one
 * outlier (a salary, a rent month) does not flatten every other week to a 3 px stub, and a tiny week next to it (a
 * 12.40 refund beside a 3 512.00 salary) is not magnified into a substantial one. Every bar under the top stays
 * proportional to every other; only the outlier is cut, drawn at full height with a break mark and said in its
 * read-out. Two or more large weeks are never cut: the rule only removes a single outlier.
 */
export function weekScale(values: number[]): { top: number; cut: boolean } {
  const sorted = values
    .map(Math.abs)
    .filter((v) => v > 0)
    .sort((a, b) => b - a)
  const [first, second] = sorted
  if (first === undefined) return { top: 1, cut: false }
  if (second !== undefined && first > CUT_RATIO * second) return { top: Math.max(second * CUT_HEADROOM, first / CUT_FLOOR_DIVISOR), cut: true }
  return { top: first, cut: false }
}

function WeekBars({ weeks, size, labels, name, className }: { weeks: [WeekBar[], WeekBar[]]; size: 'md' | 'sm'; labels?: [string, string]; name?: string; className?: string }) {
  const [active, setActive] = useState<number | null>(null)
  const scale = weekScale([...weeks[0], ...weeks[1]].map((w) => w.value))
  const slots = Math.max(MIN_SLOTS, weeks[0].length, weeks[1].length)
  const flat = weeks.flatMap((ws, g) => ws.map((w, i) => ({ w, g, i })))
  const interactive = name !== undefined && flat.length > 0 && flat.every((f) => f.w.readout !== undefined)
  const cutOf = (w: WeekBar) => scale.cut && Math.abs(w.value) > scale.top
  const shown = active !== null ? flat[active] : undefined

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const last = flat.length - 1
    // With no week shown (after Escape, or a pointer that left), an arrow shows the period's latest week again.
    const latest = Math.max(0, weeks[0].length - 1)
    const step = (d: number) => (active === null ? latest : Math.min(last, Math.max(0, active + d)))
    const next: Record<string, number | null> = { ArrowLeft: step(-1), ArrowRight: step(1), Home: 0, End: last, Escape: null }
    if (!(e.key in next)) return
    e.preventDefault()
    setActive(next[e.key]!)
  }
  const frame = interactive
    ? {
        tabIndex: 0,
        role: 'group',
        'aria-label': name,
        'aria-description': 'Use the arrow keys, Home and End to read each week',
        onKeyDown,
        // Focus starts on the latest week of the period; a pointer that already chose a week keeps it.
        onFocus: () => setActive((a) => a ?? Math.max(0, weeks[0].length - 1)),
        onBlur: () => setActive(null),
        // A touch tap leaves before it focuses: keep the tapped week (it stays until the chart loses focus).
        onPointerLeave: (e: PointerEvent<HTMLDivElement>) => {
          if (e.pointerType !== 'touch' && document.activeElement !== e.currentTarget) setActive(null)
        },
      }
    : {}

  // The two groups sit side by side on one line, so the tile is no taller than with the two total bars. The names
  // ("Nov", "Oct") tell the groups apart, not their colours; the amounts are in the tile's table for screen readers.
  // Labels have a fixed width and both groups the same number of slots, so a week is equally wide in both.
  return (
    <div {...frame} data-week-chart className={cn('relative', interactive && 'rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring', className)}>
      <div aria-hidden data-chart="compare" data-variant="weeks" className="grid grid-cols-2 gap-x-3">
        {weeks.map((values, g) => (
          <div key={g} data-weeks={g === 0 ? 'current' : 'previous'} className="flex min-w-0 items-end gap-1">
            {labels && <span className="w-6 shrink-0 text-label leading-none text-muted-foreground">{labels[g]}</span>}
            <div className={cn('grid min-w-0 flex-1 gap-0.5', size === 'sm' ? 'h-3' : 'h-4')} style={{ gridTemplateColumns: `repeat(${slots}, minmax(0, 1fr))` }}>
              {values.map((w, i) => {
                const idx = g === 0 ? i : weeks[0].length + i
                const days = Math.min(7, Math.max(1, w.days ?? 7))
                const offset = Math.min(7 - days, Math.max(0, w.offset ?? 0))
                const cut = cutOf(w)
                return (
                  <span
                    key={i}
                    data-slot
                    className={cn('relative h-full rounded-[2px]', interactive && active === idx && 'outline-1 outline-offset-1 outline-muted-foreground')}
                    onPointerEnter={interactive ? () => setActive(idx) : undefined}
                    onPointerDown={interactive ? () => setActive(idx) : undefined}
                  >
                    <span
                      data-bar
                      data-days={days}
                      data-cut={cut || undefined}
                      className={cn('absolute bottom-0 min-w-0.5 rounded-[2px]', w.value === 0 ? 'bg-chart-track' : COMPARE_FILL[g])}
                      style={{
                        left: `${(offset / 7) * 100}%`,
                        width: `${(days / 7) * 100}%`,
                        height: w.value === 0 ? '1px' : cut ? '100%' : `max(3px, ${(Math.abs(w.value) / scale.top) * 100}%)`,
                      }}
                    >
                      {/* A cut bar's break mark: a slanted gap in the tile's colour across the bar near its top, as a broken axis. */}
                      {cut && <span data-break className="absolute -inset-x-px top-[5px] h-[2px] -skew-y-[24deg] bg-surface" />}
                    </span>
                  </span>
                )
              })}
            </div>
          </div>
        ))}
      </div>
      {interactive && (
        <div
          aria-live="polite"
          data-readout
          className={cn(
            // Under the bars, so the comparison figure and its caveat above them stay readable; each line keeps to one line.
            'pointer-events-none absolute top-full z-10 mt-1.5 w-max max-w-full',
            shown && 'rounded-md border border-border bg-surface px-2 py-1 text-xs text-foreground shadow-md',
            shown?.g === 1 ? 'right-0' : 'left-0',
          )}
        >
          {shown && (
            <>
              <span className="block whitespace-nowrap">{shown.w.readout}</span>
              {cutOf(shown.w) && <span className="block whitespace-nowrap text-muted-foreground">Bar shortened to fit</span>}
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** A plain decimal as the API writes amounts ("-150.00"); anything else is not drawn. */
const DECIMAL = /^-?[0-9]+(?:[.][0-9]+)?$/

/**
 * Amounts of one currency as horizontal bars on one scale (spec v2 6.6: the outlook's bank balance beside the
 * commitments still due). Numbers come from Number for the geometry only; the figures stay the server's text beside the
 * bars, and the image is named by them. Each bar is a bare fill from a shared zero line, with no track behind it, so the
 * space to the right of the shorter bar never reads as a quantity ("room left"): the longest bar sets the scale
 * (ADR-0100). A value at or below zero draws no fill: an empty dashed track that says "below zero" (or "zero") inside
 * it, so the label beside it keeps to one line. An amount that cannot be read draws nothing but a short note (fail
 * closed: never a bar, never "zero"). Never a remainder or difference bar: the bars only sit side by side.
 */
export function SameScaleBars({ bars, label, className }: { bars: { key: string; label: string; amount: string; fill: 'chart-1' | 'chart-2' | 'neutral' }[]; label: string; className?: string }) {
  // An empty lane says why, which would tell an amount from Ghost mode's dots.
  const ghost = useGhost()
  if (!bars.every((b) => DECIMAL.test(b.amount))) {
    return (
      <p data-chart="same-scale-unavailable" className={cn('text-xs text-muted-foreground', className)}>
        No bars are drawn: an amount could not be read. The figures are the reference.
      </p>
    )
  }
  const values = bars.map((b) => Number(b.amount))
  const top = Math.max(0, ...values) || 1
  return (
    // A size container: narrower than 8rem (never at 100 % text; a phone at 200 %) each label sits above its lane, so the
    // lanes keep the chart's width instead of a sliver beside the labels, and the "zero" track stays inside the card. The
    // track's inline padding stays 8 px at any text size, so "zero" fits a narrow lane at 200 % text, and the word keeps
    // off the 17 px corner curve in a wide lane too (the chip-outline guard fails with less); rounded-chip keeps a wrapped
    // "below zero" a rounded box, not an oval through its words.
    <div role="img" aria-label={label} data-chart="same-scale" className={cn('@container', className)}>
    <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 @max-[8rem]:grid-cols-[minmax(0,1fr)]">
      {bars.map((b, i) => {
        const v = values[i]!
        return (
          <div key={b.key} aria-hidden className="contents">
            <span className="py-1 text-xs whitespace-nowrap text-muted-foreground @max-[8rem]:pb-0 @max-[8rem]:whitespace-normal">{b.label}</span>
            {/* The lane: the zero line on its left edge, joined from row to row; no background, so no remainder. */}
            <span data-lane={b.key} className="block border-l border-border-control py-1">
              {v > 0 ? (
                <span data-bar={b.key} className={cn('block h-2.5 rounded-r-full', b.fill === 'chart-1' ? 'bg-chart-1' : b.fill === 'chart-2' ? 'bg-chart-2' : 'bg-muted-foreground')} style={{ width: `${(v / top) * 100}%`, minWidth: 2 }} />
              ) : (
                <span data-empty={b.key} data-chip className="ml-1 block rounded-chip border border-dashed border-border-control px-[min(0.5rem,8px)] text-xs leading-4 text-muted-foreground">
                  {ghost ? 'no bar' : v < 0 ? 'below zero' : 'zero'}
                </span>
              )}
            </span>
          </div>
        )
      })}
    </div>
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

/**
 * A balance over time as a stepped area (spec v2 6.2, "B's area chart"): each point holds until the next one, because a
 * reported balance stands until the bank reports another. x is a time in ms, y the amount as a number, geometry only:
 * the caller lists the same points as text (the Table view) and never shows these numbers. Decorative (aria-hidden).
 */
export function AreaChart({ points, height = 180, className }: { points: { x: number; y: number }[]; height?: number; className?: string }) {
  if (points.length === 0) return null
  const width = 600
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const x0 = Math.min(...xs)
  const x1 = Math.max(...xs)
  const lo = Math.min(...ys)
  const hi = Math.max(...ys)
  const span = hi - lo
  // A flat series sits in the middle; otherwise the lowest value keeps a 10 % margin above the baseline.
  const yOf = (v: number) => (span === 0 ? height / 2 : height - 4 - ((v - lo) / span) * (height - 8) * 0.9 - (height - 8) * 0.05)
  const xOf = (v: number) => (x1 === x0 ? width - 1 : 1 + ((v - x0) / (x1 - x0)) * (width - 2))
  const pts: [number, number][] = []
  points.forEach((p, i) => {
    if (i > 0) pts.push([xOf(p.x), yOf(points[i - 1]!.y)])
    pts.push([xOf(p.x), yOf(p.y)])
  })
  // One point: a level line across the whole width.
  if (pts.length === 1) pts.unshift([1, pts[0]![1]])
  const last = pts[pts.length - 1]!
  if (last[0] < width - 1) pts.push([width - 1, last[1]])
  const d = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ')
  return (
    <svg aria-hidden data-chart="area" viewBox={`0 0 ${width} ${height}`} width="100%" height={height} preserveAspectRatio="none" className={cn('block text-chart-1', className)}>
      {/* A fill reads as a quantity held: below zero (an owed balance) there is none, only the line. */}
      {lo >= 0 && <path d={`${d} L ${width - 1} ${height} L 1 ${height} Z`} fill="currentColor" opacity={0.12} />}
      <path d={d} fill="none" stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  )
}

// ---- Spending charts (ADR-0124) ----

/** The axis' lines: zero and up to three round steps under a top that holds every value. Geometry and labels only. */
export function axisScale(values: number[]): { top: number; ticks: number[] } {
  const max = Math.max(0, ...values)
  if (!(max > 0)) return { top: 1, ticks: [0] }
  const magnitude = 10 ** Math.floor(Math.log10(max / 3))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => max / s <= 3.2)!
  const ticks = [0, 1, 2, 3].map((i) => i * step).filter((t) => t <= max)
  return { top: max * 1.06, ticks }
}

/** One tab stop over n things: the arrow keys, Home, End and Escape move through them; hover shows one. */
export function useReadOut(n: number, name: string) {
  const [active, setActive] = useState<number | null>(null)
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const step = (d: number) => (active === null ? n - 1 : Math.min(n - 1, Math.max(0, active + d)))
    const next: Record<string, number | null> = { ArrowLeft: step(-1), ArrowRight: step(1), Home: 0, End: n - 1, Escape: null }
    if (!(e.key in next)) return
    e.preventDefault()
    setActive(next[e.key]!)
  }
  return {
    active: active !== null && active < n ? active : null,
    setActive,
    frame: {
      tabIndex: 0,
      role: 'group' as const,
      'aria-label': name,
      'aria-description': 'Use the arrow keys, Home and End to read each value',
      onKeyDown,
      onFocus: () => setActive((a) => a ?? n - 1),
      onBlur: () => setActive(null),
      // A touch tap leaves before it focuses: the tapped value stays until the chart loses focus.
      onPointerLeave: (e: PointerEvent<HTMLElement>) => {
        if (e.pointerType !== 'touch' && document.activeElement !== e.currentTarget) setActive(null)
      },
    },
  }
}

export const FRAME = 'rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring'

export function ReadOut({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p aria-live="polite" data-readout className={cn('mt-2 min-h-5 text-small text-muted-foreground tabular-nums', className)}>
      {children}
    </p>
  )
}

function Axis({ top, ticks }: { top: number; ticks: number[] }) {
  const ghost = useGhost()
  return (
    <div aria-hidden data-axis className="relative text-right text-label text-muted-foreground tabular-nums">
      {!ghost &&
        ticks.map((t) => (
          <span key={t} className="absolute right-0 -translate-y-1/2" style={{ top: `${100 - (t / top) * 100}%` }}>
            {formatCount(t)}
          </span>
        ))}
    </div>
  )
}

export interface ColumnSegment {
  key: string
  /** Geometry only. */
  value: number
  /** A CSS colour. */
  color: string
  /** Drawn pale with an outline: the rest, or a month that is not the chosen one. */
  pale?: boolean
}

export interface Column {
  key: string
  /** The axis label, and its one-letter form for a narrow screen. */
  label: string
  short: string
  /** Bottom first. */
  segments: ColumnSegment[]
  /** The column's figures as text, amounts already formatted: read out, and listed for screen readers. */
  readout: string
  strong?: boolean
  /** A figure under the axis label, already formatted; shown where the columns are wide enough. */
  under?: string
}

/**
 * Columns over months on one scale from zero, each one segment or a stack, with an optional dashed line across (a
 * budget). The order of segments is the same in every column.
 */
export function ColumnChart({ name, columns, line, className }: { name: string; columns: Column[]; line?: { value: number; label: string }; className?: string }) {
  const { active, setActive, frame } = useReadOut(columns.length, name)
  const totals = columns.map((c) => c.segments.reduce((s, x) => s + Math.max(0, x.value), 0))
  const { top, ticks } = axisScale([...totals, line?.value ?? 0])
  const slots = { gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }
  return (
    <figure data-chart="columns" className={className}>
      <div {...frame} className={cn('grid grid-cols-[2.5rem_minmax(0,1fr)] gap-x-2', FRAME)}>
        <Axis top={top} ticks={ticks} />
        <div aria-hidden className="relative h-52 lg:h-64">
          {ticks.map((t) => (
            <span key={t} className="absolute inset-x-0 border-t border-border" style={{ top: `${100 - (t / top) * 100}%` }} />
          ))}
          <div className="absolute inset-0 grid gap-1 sm:gap-2.5" style={slots}>
            {columns.map((c, i) => (
              <span
                key={c.key}
                data-column={c.key}
                className={cn('relative flex h-full flex-col-reverse items-center gap-0.5', active === i && 'bg-muted')}
                onPointerEnter={() => setActive(i)}
                onPointerDown={() => setActive(i)}
              >
                {c.segments
                  .filter((s) => s.value > 0)
                  .map((s) => (
                    <span
                      key={s.key}
                      data-segment={s.key}
                      className={cn('block w-full max-w-10 shrink-0 last:rounded-t-[4px]', s.pale && 'border')}
                      style={{
                        height: `max(2px, ${(s.value / top) * 100}%)`,
                        backgroundColor: s.pale ? `color-mix(in srgb, ${s.color} 18%, transparent)` : s.color,
                        borderColor: s.pale ? s.color : undefined,
                      }}
                    />
                  ))}
              </span>
            ))}
          </div>
          {line && (
            <>
              <span data-line className="pointer-events-none absolute inset-x-0 border-t-2 border-dashed border-foreground" style={{ top: `${100 - (line.value / top) * 100}%` }} />
              <span className="pointer-events-none absolute right-0 -translate-y-full rounded bg-surface px-1.5 text-label font-semibold" style={{ top: `${100 - (line.value / top) * 100}%` }}>
                {line.label}
              </span>
            </>
          )}
        </div>
        <span />
        <div aria-hidden className="mt-1.5 grid gap-1 text-center text-label text-muted-foreground sm:gap-2.5" style={slots}>
          {columns.map((c) => (
            <span key={c.key} className={cn('min-w-0 overflow-hidden', c.strong && 'font-bold text-foreground')}>
              <span className="sm:hidden">{c.short}</span>
              <span className="max-sm:hidden">{c.label}</span>
              {c.under && <span className="block tabular-nums max-xl:hidden">{c.under}</span>}
            </span>
          ))}
        </div>
      </div>
      <ReadOut>{active === null ? null : columns[active]!.readout}</ReadOut>
      <ul className="sr-only">
        {columns.map((c) => (
          <li key={c.key}>{c.readout}</li>
        ))}
      </ul>
    </figure>
  )
}

export interface LineSeries {
  key: string
  label: string
  /** Running totals by day, geometry only. */
  values: number[]
  /** Each day's figure as text, amounts already formatted. */
  readouts: string[]
  dashed?: boolean
}

/** Running totals day by day from zero, one line per series on one scale; the first series is the one being looked at. */
export function LineChart({ name, series, days, className }: { name: string; series: LineSeries[]; days: number; className?: string }) {
  const { active, setActive, frame } = useReadOut(days, name)
  const { top, ticks } = axisScale(series.flatMap((s) => s.values))
  const x = (day: number) => (days <= 1 ? 100 : (day / days) * 100)
  const y = (v: number) => 100 - (v / top) * 100
  const path = (values: number[]) => 'M0 100' + values.map((v, i) => `L${x(i + 1).toFixed(2)} ${y(v).toFixed(2)}`).join('')
  const readout = (day: number) => series.map((s) => s.readouts[day]).filter(Boolean).join(SEP)
  const last = series[0]?.values.length ?? 0
  const marks = [1, 7, 14, 21, 28].filter((d) => d <= days)
  return (
    <figure data-chart="lines" className={className}>
      <div {...frame} className={cn('grid grid-cols-[2.5rem_minmax(0,1fr)] gap-x-2', FRAME)}>
        <Axis top={top} ticks={ticks} />
        <div
          aria-hidden
          className="relative h-52 lg:h-64"
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect()
            setActive(Math.min(days - 1, Math.max(0, Math.round(((e.clientX - box.left) / box.width) * days) - 1)))
          }}
        >
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
            {ticks.map((t) => (
              <line key={t} x1={0} x2={100} y1={y(t)} y2={y(t)} stroke="var(--border)" vectorEffect="non-scaling-stroke" />
            ))}
            {[...series].reverse().map((s) => (
              <g key={s.key} data-series={s.key}>
                {s === series[0] && s.values.length > 0 && <path d={`${path(s.values)}L${x(s.values.length).toFixed(2)} 100Z`} fill="var(--chart-1)" opacity={0.12} />}
                <path
                  d={path(s.values)}
                  fill="none"
                  stroke={s.dashed ? 'var(--muted-foreground)' : 'var(--chart-1)'}
                  strokeWidth={s.dashed ? 2 : 2.5}
                  strokeDasharray={s.dashed ? '5 5' : undefined}
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            ))}
            {active !== null && <line x1={x(active + 1)} x2={x(active + 1)} y1={0} y2={100} stroke="var(--muted-foreground)" vectorEffect="non-scaling-stroke" />}
          </svg>
          {last > 0 && <span className="absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface bg-chart-1" style={{ left: `${x(last)}%`, top: `${y(series[0]!.values[last - 1]!)}%` }} />}
        </div>
        <span />
        <div aria-hidden className="relative mt-1.5 h-4 text-label text-muted-foreground tabular-nums">
          {marks.map((d) => (
            <span key={d} className="absolute -translate-x-1/2" style={{ left: `${x(d)}%` }}>
              {d}
            </span>
          ))}
        </div>
      </div>
      <figcaption className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-small">
        {series.map((s) => (
          <span key={s.key} className="flex items-center gap-2">
            <span aria-hidden className={cn('w-5 border-t-2', s.dashed ? 'border-dashed border-muted-foreground' : 'border-chart-1')} />
            {s.label}
          </span>
        ))}
      </figcaption>
      <ReadOut>{active === null ? null : readout(active)}</ReadOut>
      <ul className="sr-only">
        {Array.from({ length: days }, (_, d) => (
          <li key={d}>{readout(d)}</li>
        ))}
      </ul>
    </figure>
  )
}

/**
 * A bar of one group against a limit or against the largest group, with an optional marker (the share of the month that
 * has passed) and the part over the limit in the overdue colour. Decorative: the figures and the state are text beside it.
 */
export function Meter({ value, max, color, marker, className }: { value: number; max: number; color: string; marker?: number; className?: string }) {
  const over = value > max
  const scale = Math.max(value, max) || 1
  const share = (v: number) => `${Math.min(100, Math.max(0, (v / scale) * 100))}%`
  return (
    <span aria-hidden data-chart="meter" data-over={over || undefined} className={cn('relative block h-2', className)}>
      <span className="flex h-full gap-0.5 overflow-hidden rounded-full bg-chart-track">
        <span data-fill className="block h-full rounded-full" style={{ width: share(Math.min(value, max)), minWidth: value > 0 ? 2 : 0, backgroundColor: color }} />
        {over && <span data-over-part className="block h-full flex-1 rounded-r-full bg-status-overdue" />}
      </span>
      {marker !== undefined && <span data-marker className="absolute -inset-y-1 w-0.5 rounded bg-foreground" style={{ left: share(max * marker) }} />}
    </span>
  )
}

/** Parts of one whole as one bar. Decorative: the legend beside it names each part with its share. */
export function ShareBar({ parts, className }: { parts: { key: string; value: number; color: string }[]; className?: string }) {
  return (
    <div aria-hidden data-chart="share" className={cn('flex h-9 gap-0.5 overflow-hidden rounded-lg', className)}>
      {parts
        .filter((p) => p.value > 0)
        .map((p) => (
          <span key={p.key} data-part={p.key} className="block h-full min-w-0.5" style={{ flexGrow: p.value, flexBasis: 0, backgroundColor: p.color }} />
        ))}
    </div>
  )
}

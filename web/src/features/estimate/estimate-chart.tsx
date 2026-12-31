import type { ReactNode } from 'react'
import { ArrowDownLeft, ArrowUpRight } from 'lucide-react'
import { FRAME, ReadOut, useReadOut } from '@/components/charts'
import { cn } from '@/lib/utils'
import { formatAmount, namedAmount } from '@/lib/format'
import { useGhost } from '@/lib/ghost'
import { isZeroAmount } from '@/features/month/month'
import { BankChip, EstimateChip, OldBankChip } from './chips'
import { countedIncomes, dateOfDay, dayNumber, outgoing, paymentsOf, roundScale, shortDay, shown, type ChartPoint } from './model'
import type { EstimateCurrency } from './types'

const HATCH = { backgroundImage: 'repeating-linear-gradient(135deg, var(--border) 0 1px, transparent 1px 8px)' }

interface Mark {
  key: string
  day: string
  value: number
  income: boolean
  title: string
  sub: string
}
type Side = 'left' | 'right'

// The share of the drawing a label takes, on the narrowest screen that shows labels.
const LABEL_WIDTH = 21
const LABEL_HEIGHT = 16

/** Puts a label left or right of its mark where neither the edge nor an earlier label is in the way; else it stays unsaid. */
function placeLabels(marks: (Mark & { x: number; y: number })[], from: number): Map<string, Side> {
  const taken: { x: number; y: number }[] = []
  const out = new Map<string, Side>()
  for (const m of marks) {
    for (const side of m.income ? (['left', 'right'] as const) : (['right', 'left'] as const)) {
      const x = side === 'left' ? m.x - LABEL_WIDTH : m.x
      if (x < from || x + LABEL_WIDTH > 101) continue
      if (taken.some((t) => Math.abs(t.x - x) < LABEL_WIDTH && Math.abs(t.y - m.y) < LABEL_HEIGHT)) continue
      if (marks.some((o) => o !== m && o.x > x && o.x < x + LABEL_WIDTH && Math.abs(o.y - m.y) < LABEL_HEIGHT / 2)) continue
      taken.push({ x, y: m.y })
      out.set(m.key, side)
      break
    }
  }
  return out
}

/**
 * The balance day by day (ADR-0127). Left of today: what the bank reported, a solid line on a plain ground. Right of it:
 * the estimate, a dashed line on a hatched ground with the word on it; so the two differ in line, ground and words, not
 * in colour alone. Every value is a line for screen readers and is read out with the arrow keys. Ghost mode draws no
 * figure on the axis or beside a mark.
 */
export function EstimateChart({ c, asOf, until, history, name, compact = false, bare = false, className }: { c: EstimateCurrency; asOf: string; until: string; history: ChartPoint[]; name: string; /** Without the names beside the marks: a card that shares the row. */ compact?: boolean; /** The line, its marks and the days only: figures and key stand beside it or a click away. */ bare?: boolean; className?: string }) {
  const ghost = useGhost()
  const s = c.standing!
  const { active, setActive, frame } = useReadOut(c.days.length, name)
  // The last day the bank was read on: with an old balance the days since are drawn as not read.
  const read = s.stale && s.balance_from < asOf ? s.balance_from : asOf
  const est: ChartPoint[] = [[asOf, Number(s.start.amount)], ...c.days.filter((d) => d.end !== null).map((d): ChartPoint => [d.date, Number(d.end!.amount)])]
  if (est.at(-1)![0] < until) est.push([until, est.at(-1)![1]])
  const hist: ChartPoint[] = [...history.filter(([d]) => d < read), [read, Number(s.balance.amount)]]
  const d0 = dayNumber(hist.length > 1 ? hist[0]![0] : dateOfDay(dayNumber(read) - (read < asOf ? 3 : 1)))
  const d1 = Math.max(dayNumber(until), dayNumber(asOf) + 1)
  const { lo, hi, ticks } = roundScale([...hist, ...est].map((p) => p[1]))
  const x = (d: string) => ((dayNumber(d) - d0) / (d1 - d0)) * 100
  const y = (v: number) => 100 - ((v - lo) / (hi - lo)) * 100
  const steps = (pts: ChartPoint[]) => pts.map(([d, v], i) => (i ? 'H' + x(d).toFixed(2) + 'V' : 'M' + x(d).toFixed(2) + ' ') + y(v).toFixed(2)).join('')
  const today = x(asOf)
  const at = (d: string) => est.filter(([e]) => e <= d).at(-1)![1]

  const byDay = new Map<string, Mark>()
  for (const i of countedIncomes(c)) {
    const day = i.counts_on!
    const had = byDay.get(day)
    byDay.set(day, { key: day, day, value: at(day), income: true, title: had ? had.title + ', ' + i.name : i.name, sub: had ? shortDay(day, asOf) : shortDay(day, asOf) + (i.amount_kind === 'about' ? ' about' : '') + ' ' + (ghost ? '' : '+') + formatAmount(i.counted.amount) })
  }
  // A day whose payments move the line by at least a quarter of its height is worth a mark of its own.
  const payments = paymentsOf(c)
  for (const d of c.days) {
    if (byDay.has(d.date) || byDay.size > 7 || Number(d.payments.amount) < (hi - lo) / 4) continue
    const on = payments.filter((p) => p.date === d.date)
    byDay.set(d.date, { key: d.date, day: d.date, value: at(d.date), income: false, title: on.length === 1 ? on[0]!.name : on.length + ' payments', sub: shortDay(d.date, asOf) + ' ' + formatAmount(outgoing(d.payments.amount)) })
  }
  const marks = [...byDay.values()].map((m) => ({ ...m, x: x(m.day), y: y(m.value) })).sort((a, b) => a.x - b.x)
  const labels = compact || bare ? new Map<string, Side>() : placeLabels(marks, today)
  const low = { x: x(s.lowest.date), y: y(Number(s.lowest.amount.amount)) }

  const span = d1 - dayNumber(asOf)
  const every = [7, 14, 28, 56, 91].find((n) => span / n <= 6) ?? 91
  const days = Array.from({ length: Math.floor((span - 2) / every) + 1 }, (_, i) => dateOfDay(dayNumber(asOf) + i * every))
  const readout = (i: number) => {
    const d = c.days[i]!
    const parts = [d.date + ':' + (d.about ? ' about ' : ' ') + (d.end ? namedAmount(d.end.amount) : '') + ' ' + c.currency]
    if (!isZeroAmount(d.income.amount)) parts.push('in ' + namedAmount(d.income.amount))
    if (!isZeroAmount(d.payments.amount)) parts.push('out ' + namedAmount(d.payments.amount))
    const ahead = [['in', shown(d.booked_ahead_in)], ['out', shown(d.booked_ahead_out)]] as const
    for (const [side, m] of ahead) if (m) parts.push('booked ahead ' + side + ' ' + namedAmount(m.amount))
    return parts.join(', ')
  }
  const chosen = active === null ? undefined : c.days[active]
  return (
    <figure data-chart="estimate" className={cn('min-w-0', className)}>
      <div {...frame} className={cn('grid gap-x-2', bare ? 'grid-cols-[0_minmax(0,1fr)] gap-x-0' : 'grid-cols-[2.25rem_minmax(0,1fr)] sm:grid-cols-[2.75rem_minmax(0,1fr)]', FRAME)}>
        <div aria-hidden data-axis className="relative text-right text-label text-muted-foreground tabular-nums">
          {!ghost &&
            !bare &&
            ticks.map((t) => (
              <span key={t} className="absolute right-0 -translate-y-1/2" style={{ top: y(t) + '%' }}>
                {formatAmount(String(t))}
              </span>
            ))}
        </div>
        <div
          aria-hidden
          className={cn('@container relative', bare ? 'h-36' : compact ? 'h-52' : 'h-56 lg:h-64')}
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect()
            const day = d0 + ((e.clientX - box.left) / box.width) * (d1 - d0)
            const i = c.days.findLastIndex((d) => dayNumber(d.date) <= day)
            setActive(i < 0 ? null : i)
          }}
        >
          <span className="absolute inset-y-0 right-0 border-l-2 border-foreground" style={{ left: today + '%', ...HATCH }} />
          {read < asOf && <span data-not-read className="absolute inset-y-0 bg-status-stale-bg" style={{ left: x(read) + '%', width: today - x(read) + '%' }} />}
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
            {ticks.map((t) => (
              <line key={t} x1={0} x2={100} y1={y(t)} y2={y(t)} stroke={t === 0 ? 'var(--border-control)' : 'var(--border)'} vectorEffect="non-scaling-stroke" />
            ))}
            {hist.length > 1 && (
              <g data-series="bank">
                <path d={steps(hist) + 'V' + y(0) + 'H' + x(hist[0]![0]).toFixed(2) + 'Z'} fill="var(--chart-1)" opacity={0.16} />
                <path d={steps(hist)} fill="none" stroke="var(--chart-1)" strokeWidth={3} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
              </g>
            )}
            <path data-series="estimate" d={steps(est)} fill="none" stroke="var(--foreground)" strokeWidth={2} strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />
            {chosen && <line x1={x(chosen.date)} x2={x(chosen.date)} y1={0} y2={100} stroke="var(--muted-foreground)" vectorEffect="non-scaling-stroke" />}
          </svg>
          <span className="absolute z-10 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface bg-chart-1" style={{ left: x(read) + '%', top: y(Number(s.balance.amount)) + '%' }} />
          {!bare && (read < asOf ? today - x(read) > 12 : today > 12) && (
            <span className={cn('absolute top-1.5 mr-2 max-sm:hidden')} style={{ right: 100 - today + '%' }}>
              {read < asOf ? <OldBankChip>Not read</OldBankChip> : <BankChip />}
            </span>
          )}
          {!bare && (
            <span className="absolute top-1.5 ml-2 @max-[10rem]:hidden" style={{ left: today + '%' }}>
              <EstimateChip />
            </span>
          )}
          {marks.map((m) => {
            const side = labels.get(m.key)
            const Icon = m.income ? ArrowDownLeft : ArrowUpRight
            return (
              <span key={m.key}>
                <span data-mark={m.income ? 'income' : 'payment'} className={cn('absolute z-10 grid size-5 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full ring-2 ring-surface max-sm:size-4', m.income ? 'bg-status-paid text-surface' : 'border-2 border-foreground bg-surface text-foreground')} style={{ left: m.x + '%', top: m.y + '%' }}>
                  <Icon className="size-3" />
                </span>
                {side && (
                  <span
                    data-mark-label
                    className={cn('absolute z-10 max-w-[9.5rem] -translate-y-1/2 rounded bg-surface px-1 text-label leading-4 whitespace-nowrap max-md:hidden', side === 'left' ? '-ml-3.5 -translate-x-full text-right' : '-mt-0.5 ml-3.5 -translate-y-full')}
                    style={{ left: m.x + '%', top: m.y + '%' }}
                  >
                    <b className="block truncate font-semibold">{m.title}</b>
                    <span className="text-muted-foreground tabular-nums">{m.sub}</span>
                  </span>
                )}
              </span>
            )
          })}
          <span data-mark="lowest" className="absolute z-10 size-3.5 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[3px] border-[3px] border-foreground bg-surface" style={{ left: low.x + '%', top: low.y + '%' }} />
        </div>
        <span />
        <div aria-hidden className="relative mt-2 h-4 text-label text-muted-foreground tabular-nums">
          {days.map((d, i) => (
            <span key={d} className={cn('absolute -translate-x-1/2 whitespace-nowrap', i === 0 ? 'font-bold text-foreground' : i % 2 === 1 && 'max-sm:hidden')} style={{ left: x(d) + '%' }}>
              {i === 0 ? 'Today' : shortDay(d, asOf)}
            </span>
          ))}
        </div>
      </div>
      <div className="lg:flex lg:items-baseline lg:justify-between lg:gap-6">
        {!bare && <Legend payment={marks.some((m) => !m.income)} income={marks.some((m) => m.income)} notRead={read < asOf} />}
        <ReadOut className={bare ? 'mt-0' : 'lg:min-w-0 lg:flex-1 lg:text-right'}>{active === null ? null : readout(active)}</ReadOut>
      </div>
      <ul className="sr-only">
        {c.days.map((d, i) => (
          <li key={d.date}>{readout(i)}</li>
        ))}
      </ul>
    </figure>
  )
}

const Key = ({ mark, children }: { mark: ReactNode; children: ReactNode }) => (
  <li className="flex items-center gap-2">
    {mark}
    {children}
  </li>
)

function Legend({ payment, income, notRead }: { payment: boolean; income: boolean; notRead: boolean }) {
  return (
    <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-muted-foreground">
      <Key mark={<span aria-hidden className="w-5 border-t-[3px] border-chart-1" />}>Reported by the bank</Key>
      <Key mark={<span aria-hidden className="w-5 border-t-2 border-dashed border-foreground" />}>Estimate</Key>
      {income && (
        <Key
          mark={
            <span aria-hidden className="grid size-4 place-items-center rounded-full bg-status-paid text-surface">
              <ArrowDownLeft className="size-2.5" />
            </span>
          }
        >
          Income expected
        </Key>
      )}
      {payment && (
        <Key
          mark={
            <span aria-hidden className="grid size-4 place-items-center rounded-full border-2 border-foreground text-foreground">
              <ArrowUpRight className="size-2.5" />
            </span>
          }
        >
          Larger commitment
        </Key>
      )}
      <Key mark={<span aria-hidden className="ml-0.5 size-2.5 rotate-45 rounded-[2px] border-2 border-foreground bg-surface" />}>Lowest point</Key>
      {notRead && <Key mark={<span aria-hidden className="h-3 w-5 border border-status-stale bg-status-stale-bg" />}>Bank not read</Key>}
    </ul>
  )
}

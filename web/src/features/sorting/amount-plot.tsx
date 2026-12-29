import { ChevronsLeftRight } from 'lucide-react'
import { NamedIcon, letterOf } from '@/components/marks'
import { useGhost } from '@/lib/ghost'
import { formatAmount, HIDDEN } from '@/lib/format'
import { toneOf } from '@/lib/tones'
import { cn } from '@/lib/utils'
import { withCents } from './rule-words'
import type { Looks } from './looks'
import type { TriedTransaction } from './types'

/** Where an amount stands on the axis. A position only: no sum is made of it. */
export const place = (value: string) => Math.abs(Number(value))

/** The end of the axis: a round number at or above the largest amount. */
export function axisEnd(largest: number): number {
  if (!(largest > 0)) return 10
  const unit = 10 ** Math.floor(Math.log10(largest))
  return [1, 2, 4, 5, 8, 10].map((n) => n * unit).find((n) => n >= largest)!
}

/**
 * Past payments by amount, with the limit between two categories (mock 4b). Each payment is the mark of the category
 * the rule gives it; one the person sorted differently has a ring. The limit moves with the handle or the arrow keys.
 */
export function AmountPlot({ items, limit, currency, looks, name, onMove }: { items: TriedTransaction[]; limit: string; currency: string; looks: Looks; name: string; onMove: (limit: string) => void }) {
  const ghost = useGhost()
  const shown = items.filter((i) => i.transaction.amount.currency === currency).sort((a, b) => place(a.transaction.amount.amount) - place(b.transaction.amount.amount))
  const at = place(limit) || 0
  const end = axisEnd(Math.max(at, ...shown.map((i) => place(i.transaction.amount.amount))))
  const left = (v: number) => Math.min(100, (100 * v) / end) + '%'
  const differs = shown.filter((i) => i.differs).length
  const said = ghost ? 'amount hidden' : formatAmount(withCents(limit || '0')) + ' ' + currency
  return (
    <figure className="rounded-xl bg-muted px-4 py-3" data-testid="amount-plot">
      <figcaption className="text-small font-semibold">
        Your {shown.length} payments{name && ' at ' + name}, by amount
        {differs > 0 && <span className="font-normal text-muted-foreground"> · a ring marks {differs === 1 ? 'the one' : 'the ' + differs} you sorted differently</span>}
      </figcaption>
      <div className="relative mx-2.5 mt-10 h-22 border-b border-border-control">
        {shown.map((i, n) => {
          const c = looks.category(i.category_id)
          return (
            <span
              key={i.transaction.id}
              aria-hidden
              data-dot={i.rule}
              className={cn(
                'absolute grid size-5 -translate-x-1/2 place-items-center text-label font-semibold text-surface',
                toneOf(c?.color).fill,
                i.rule === 0 ? 'rounded-[5px]' : 'rounded-full',
                i.differs && 'ring-2 ring-foreground ring-offset-1 ring-offset-muted',
              )}
              style={{ left: left(place(i.transaction.amount.amount)), bottom: 6 + (n % 3) * 22 }}
            >
              <NamedIcon name={c?.icon} className="size-3" fallback={letterOf(c?.name ?? '?')} />
            </span>
          )
        })}
        {at > 0 && (
          <span aria-hidden className="pointer-events-none absolute -top-5 bottom-0" style={{ left: left(at) }}>
            <span className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-foreground" />
            <span className="absolute -top-2 -translate-x-1/2 rounded-chip bg-foreground px-2 py-0.5 text-label font-semibold text-background tabular-nums">{ghost ? HIDDEN : formatAmount(withCents(limit))}</span>
            <span className="absolute -bottom-2.5 grid size-5 -translate-x-1/2 place-items-center rounded-full border-2 border-foreground bg-surface">
              <ChevronsLeftRight className="size-3" />
            </span>
          </span>
        )}
        <input
          type="range"
          aria-label="Limit"
          aria-valuetext={said}
          min={0}
          max={end}
          step={end <= 100 ? 1 : end / 100}
          value={at}
          onChange={(e) => onMove(e.target.value)}
          className="peer absolute inset-x-[-0.625rem] bottom-[-1.375rem] h-11 cursor-ew-resize opacity-0"
        />
        <span aria-hidden className="pointer-events-none absolute -inset-x-2.5 -bottom-3 h-6 rounded-full peer-focus-visible:outline-2 peer-focus-visible:outline-offset-1 peer-focus-visible:outline-ring" />
      </div>
      {!ghost && (
        <div aria-hidden className="relative mx-2.5 mt-4 h-4 text-label text-muted-foreground tabular-nums">
          {[0, 1, 2, 3, 4].map((n) => (
            <span key={n} className={cn('absolute', n === 4 ? '-translate-x-full' : n > 0 && '-translate-x-1/2')} style={{ left: n * 25 + '%' }}>
              {(end / 4) * n}
            </span>
          ))}
        </div>
      )}
    </figure>
  )
}

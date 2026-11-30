import { cn } from '@/lib/utils'
import { Money } from '@/components/money'
import { formatAmount } from '@/lib/format'

/**
 * Paid / overdue / upcoming for one currency, as one horizontal bar (spec 2.10, decision UI-4: drawn by hand, no chart
 * library) with the amounts as text. Amounts are parsed with Number for the geometry only; the numbers shown are the
 * server's decimal strings. A non-zero part is never thinner than 2 px. The bar is an image whose name carries the
 * same amounts, and the legend repeats them as text, so nothing depends on colour or on seeing the bar.
 */
export function ProgressSplit({
  currency,
  paid,
  overdue,
  upcoming,
  legend = true,
  size = 'md',
  className,
}: {
  currency: string
  paid: string
  overdue: string
  upcoming: string
  legend?: boolean
  size?: 'sm' | 'md'
  className?: string
}) {
  const parts = [
    { key: 'paid', label: 'Paid', amount: paid, bar: 'bg-status-paid', dot: 'bg-status-paid' },
    { key: 'overdue', label: 'Overdue', amount: overdue, bar: 'bg-status-overdue', dot: 'bg-status-overdue' },
    { key: 'upcoming', label: 'Upcoming', amount: upcoming, bar: 'bg-chart-1', dot: 'bg-chart-1' },
  ]
  const weight = (a: string) => Math.max(0, Math.abs(Number(a)) || 0)
  const name = parts.map((p) => `${p.label} ${formatAmount(p.amount)}`).join(', ') + ' ' + currency
  return (
    <div className={cn('min-w-0', className)}>
      <div
        role="img"
        aria-label={name}
        className={cn('flex w-full gap-0.5 overflow-hidden rounded-full bg-chart-track', size === 'md' ? 'h-3' : 'h-2')}
      >
        {parts
          .filter((p) => weight(p.amount) > 0)
          .map((p) => (
            <span key={p.key} className={p.bar} style={{ flexGrow: weight(p.amount), flexBasis: 0, minWidth: 2 }} />
          ))}
      </div>
      {legend && (
        <dl className="mt-3 grid grid-cols-3 gap-3">
          {parts.map((p) => (
            <div key={p.key} className="min-w-0">
              <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span aria-hidden className={cn('size-2 shrink-0 rounded-full', p.dot)} />
                {p.label}
              </dt>
              <dd className="mt-0.5 text-[17px] leading-6">
                <Money amount={p.amount} currency={currency} size="row" />
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  )
}

import { cn } from '@/lib/utils'
import { currencyName, formatAmount, GROUP_SEPARATOR } from '@/lib/format'

export type MoneySize = 'hero' | 'figure' | 'figure-sm' | 'row' | 'inline'

// Number and currency-code sizes per use (B): the code is smaller, lighter and muted, after a narrow no-break space.
const SIZE: Record<MoneySize, { value: string; code: string }> = {
  hero: { value: 'text-display font-semibold tracking-tight', code: 'text-lg font-medium' },
  figure: { value: 'text-figure font-semibold tracking-tight', code: 'text-small font-medium' },
  'figure-sm': { value: 'text-figure-sm font-semibold tracking-tight', code: 'text-label font-medium' },
  row: { value: 'font-semibold', code: 'text-label font-medium' },
  inline: { value: '', code: '' },
}

/**
 * A money amount in one currency, with tabular figures. The server's exact decimal string is grouped as text and
 * never parsed into a number. The sighted text is "17 473.56 EUR"; the spoken text is "17 473.56 Euro".
 *
 * - `size`: hero (balance card), figure (tiles), figure-sm (secondary figures), row (lists), inline (in a sentence).
 * - `signed`: show "+" before a positive amount (money in). A negative amount keeps the sign the server sent.
 * - `direction`: tint incoming amounts in the paid colour, for transaction lists only. Outgoing amounts are never
 *   coloured as an error: money direction is not good or bad.
 * Amounts in different currencies are never combined here.
 */
export function Money({
  amount,
  currency,
  size = 'row',
  signed = false,
  direction = false,
  className,
}: {
  amount: string
  currency: string
  size?: MoneySize
  signed?: boolean
  direction?: boolean
  className?: string
}) {
  const negative = amount.trim().startsWith('-')
  const zero = /^[-+]?0*(\.0*)?$/.test(amount.trim())
  const shown = (signed && !negative && !zero ? '+' : '') + formatAmount(amount.trim().replace(/^\+/, ''))
  const s = SIZE[size]
  return (
    <span className={cn('whitespace-nowrap tabular-nums', s.value, direction && !negative && !zero && 'text-status-paid', className)}>
      <span aria-hidden data-amount="visual">
        {shown}
        <span className={cn(s.code, size !== 'inline' && !(direction && !negative && !zero) && 'text-muted-foreground')}>
          {GROUP_SEPARATOR}
          {currency}
        </span>
      </span>
      <span className="sr-only">
        {shown} {currencyName(currency)}
      </span>
    </span>
  )
}

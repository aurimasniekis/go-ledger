import { Fragment } from 'react'
import { cn } from '@/lib/utils'
import { formatAmount, GROUP_SEPARATOR, spokenAmount } from '@/lib/format'

export type MoneySize = 'hero' | 'tile' | 'stat' | 'row' | 'inline'

// Number and currency-code sizes per use (spec v2 2.2): the code is about 0.4x the number, medium weight and muted,
// after a narrow no-break space. Hero 40 px on phones and 44 px from lg; tile 22 px on phones and 30 px from lg.
// The figure is tracked tight (-0.025em); the group separators and the code reset that to normal (see Grouped and the code span).
const SIZE: Record<MoneySize, { value: string; code: string }> = {
  hero: { value: 'text-hero-sm lg:text-hero font-semibold tracking-tight', code: 'text-base lg:text-lg font-medium' },
  tile: { value: 'text-tile-sm lg:text-tile font-semibold tracking-tight', code: 'text-label lg:text-xs font-medium' },
  stat: { value: 'text-stat font-semibold tracking-tight', code: 'text-label font-medium' },
  row: { value: 'font-semibold', code: 'text-label font-medium' },
  inline: { value: '', code: '' },
}

// A U+202F separator in its own span: normal tracking, and 0.07em of space before it, so the separator reads apart when
// the figure is tracked tight (tile and hero sizes). Used between groups and before the currency code. The characters
// are unchanged; only the spacing differs.
const SEPARATOR_CLASS = 'tracking-normal pl-[0.07em]'

/**
 * The grouped figure text, with each U+202F group separator in its own span (see SEPARATOR_CLASS).
 */
function Grouped({ text }: { text: string }) {
  return text.split(GROUP_SEPARATOR).map((part, i) => (
    <Fragment key={i}>
      {i > 0 && <span className={SEPARATOR_CLASS}>{GROUP_SEPARATOR}</span>}
      {part}
    </Fragment>
  ))
}

/**
 * A money amount in one currency, with tabular figures. The server's exact decimal string is grouped as text and
 * never parsed into a number. The sighted text is "17 473.56 EUR"; the spoken text is "17 473.56 Euro".
 *
 * - `size`: hero (the Balance), tile (stat tiles), stat (inline stats such as Paid / Upcoming), row (lists), inline (in a sentence).
 * - `signed`: show "+" before a positive amount (money in). A negative amount is shown with U+2212 and spoken as "minus".
 * - `code`: false leaves the currency code out of the sighted text ("of 2 318.45" under "1 200.00 EUR"), where the code
 *   is already beside it; the spoken text keeps it.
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
  code = true,
  className,
}: {
  amount: string
  currency: string
  size?: MoneySize
  signed?: boolean
  direction?: boolean
  code?: boolean
  className?: string
}) {
  const negative = amount.trim().startsWith('-')
  const zero = /^[-+]?0*(\.0*)?$/.test(amount.trim())
  const shown = (signed && !negative && !zero ? '+' : '') + formatAmount(amount.trim().replace(/^\+/, ''))
  const s = SIZE[size]
  return (
    <span className={cn('whitespace-nowrap tabular-nums', s.value, direction && !negative && !zero && 'text-status-paid', className)}>
      <span aria-hidden data-amount="visual">
        <Grouped text={shown} />
        {code && (
          <>
            <span className={SEPARATOR_CLASS}>{GROUP_SEPARATOR}</span>
            <span className={cn('tracking-normal', s.code, size !== 'inline' && !(direction && !negative && !zero) && 'text-muted-foreground')}>
              {currency}
            </span>
          </>
        )}
      </span>
      <span className="sr-only">
        {spokenAmount(shown, currency)}
      </span>
    </span>
  )
}

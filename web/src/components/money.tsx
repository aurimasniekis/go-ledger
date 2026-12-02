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

// Hero and tile figures fit their container (WCAG 1.4.4 with 1.4.10): they grow with the text size like every other
// size, up to the width the figure has. The font size is the smaller of the size token (--money-size, rem) and the
// container's inline size, less the room for the currency code at its own size (--money-code, rem: three letters),
// divided by the figure's width in em (about 0.6 em per character with tabular digits, 0.3 em for the separator), so a
// 320 px phone at 200 % text never scrolls sideways and the amount stays on one line. When that would make the figure
// smaller than at 100 % text (--money-base, px), the figure keeps its 100 % size (or the whole width, if less) and the
// currency code moves under it instead (a <wbr> after its separator). The figure itself never breaks: U+202F, digits, the point and a
// leading sign give no break opportunity. Below hero and tile sizes an amount stays on one line, as before. The nearest
// @container is the tile's figure slot (StatTile); without one, cqi falls back to the small viewport width.
const FIT: Partial<Record<MoneySize, { value: string }>> = {
  hero: { value: '[--money-size:var(--text-hero-sm)] [--money-base:40px] [--money-code:2.25rem] lg:[--money-size:var(--text-hero)] lg:[--money-base:44px] lg:[--money-code:2.5rem]' },
  tile: { value: '[--money-size:var(--text-tile-sm)] [--money-base:22px] [--money-code:1.75rem] lg:[--money-size:var(--text-tile)] lg:[--money-base:30px] lg:[--money-code:2rem]' },
}
const FIT_TENTHS_EM_PER_CHARACTER = 6
const FIT_TENTHS_EM_SEPARATOR = 3

/** The fitted font size of a figure of n characters (see FIT). */
function fitSize(n: number) {
  const withCode = (n * FIT_TENTHS_EM_PER_CHARACTER + FIT_TENTHS_EM_SEPARATOR) / 10
  const alone = (n * FIT_TENTHS_EM_PER_CHARACTER) / 10
  return 'max(min(var(--money-size), (100cqi - var(--money-code)) / ' + withCode + '), min(var(--money-size), 100cqi / ' + alone + ', var(--money-base)))'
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
  const fit = FIT[size]
  return (
    <span
      className={cn('tabular-nums', fit ? fit.value : 'whitespace-nowrap', s.value, direction && !negative && !zero && 'text-status-paid', className)}
      data-money-fit={fit ? '' : undefined}
      style={fit ? { fontSize: fitSize(shown.length) } : undefined}
    >
      <span aria-hidden data-amount="visual">
        <Grouped text={shown} />
        {code && (
          <>
            <span className={SEPARATOR_CLASS}>
              {GROUP_SEPARATOR}
              {fit && <wbr />}
            </span>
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

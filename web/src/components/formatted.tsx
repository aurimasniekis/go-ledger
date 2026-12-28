import { Fragment } from 'react'
import { fitRowSize } from '@/lib/fit'
import { formatAmount, formatDate, formatInstantUtc, HIDDEN, hideAmounts, spokenAmount, spokenText } from '@/lib/format'
import { useGhost } from '@/lib/ghost'

/**
 * A money amount: the sighted text is "1 124.19 EUR" (fixed narrow no-break space grouping, D38-3a) and the spoken text
 * is "1 124.19 Euro", so a screen reader does not spell the code. The amount and currency stay together on one line,
 * and amounts of different currencies are never combined here: this only displays what the server sent.
 *
 * `wrapCode`: in a narrow box (a 320 px phone at 200 % text) the figure stays whole in one no-break run and the currency
 * may move under it, so the amount never runs past its border. Use it only where the box can be narrower than the amount.
 * `fit`: with `wrapCode`, the figure also shrinks, never below 13 px, when it does not fit the nearest @container.
 */
export function Amount({ amount, currency, className, wrapCode = false, fit = false }: { amount: string; currency: string; className?: string; wrapCode?: boolean; fit?: boolean }) {
  useGhost()
  const shown = formatAmount(amount)
  return (
    <span className={`${wrapCode ? '' : 'whitespace-nowrap '}${className ?? ''}`.trim()}>
      <span aria-hidden data-amount="visual" style={fit ? { fontSize: fitRowSize(shown.length, false) } : undefined}>
        {wrapCode ? (
          <>
            <span className="whitespace-nowrap">{shown}</span> <span className="whitespace-nowrap break-normal">{currency}</span>
          </>
        ) : (
          <>
            {shown}&nbsp;{currency}
          </>
        )}
      </span>
      <span className="sr-only">
        {spokenAmount(amount, currency)}
      </span>
    </span>
  )
}

/**
 * A finished sentence that may hold amounts. As it is, or in Ghost mode with dots for each amount, which a screen reader
 * hears as "amount hidden". `every` hides every number but dates (hideAmounts).
 */
export function TextWithAmounts({ text, every }: { text: string; every?: boolean }) {
  if (!useGhost()) return text
  return hideAmounts(text, every)
    .split(HIDDEN)
    .map((part, i) => (
      <Fragment key={i}>
        {i > 0 && (
          <>
            <span aria-hidden>{HIDDEN}</span>
            <span className="sr-only">{spokenText(HIDDEN)}</span>
          </>
        )}
        {part}
      </Fragment>
    ))
}

/** The last characters of an account number: "•• 4821", read as "ending 4821". Ghost mode hides them. */
export function AccountHint({ hint }: { hint: string }) {
  return useGhost() ? (
    <>
      <span aria-hidden>{HIDDEN}</span>
      <span className="sr-only">account number hidden</span>
    </>
  ) : (
    <>
      <span aria-hidden>••</span>
      <span className="sr-only">ending</span> {hint}
    </>
  )
}

/** A calendar date (YYYY-MM-DD), shown as ISO and never broken at a hyphen, in a <time> element carrying the same value. */
export function DateText({ value, className }: { value: string; className?: string }) {
  return (
    <time dateTime={value} className={`whitespace-nowrap ${className ?? ''}`.trim()}>
      {formatDate(value)}
    </time>
  )
}

/** A moment (RFC 3339 from the server), shown as ISO date and UTC time without seconds ("2026-11-22 15:10 UTC"); the full value stays in the <time> element. */
export function InstantText({ value, className, wrap = false }: { value: string; className?: string; wrap?: boolean | 'whole-date' }) {
  // `wrap` lets the date and the time part company at their space, for narrow containers (a 320 px screen at 200% text size).
  // Beside a word on the same line ("Since …") a browser may still break the date after a hyphen: `whole-date` prevents that.
  // A no-break space keeps "UTC" with the time of day when the text wraps.
  const text = formatInstantUtc(value).replace(/ UTC$/, '\xa0UTC')
  const space = text.indexOf(' ')
  return (
    <time dateTime={value} className={(wrap ? '' : 'whitespace-nowrap ') + (className ?? '')}>
      {wrap === 'whole-date' && space > 0 ? (
        <>
          <span className="whitespace-nowrap">{text.slice(0, space)}</span>
          {text.slice(space)}
        </>
      ) : (
        text
      )}
    </time>
  )
}

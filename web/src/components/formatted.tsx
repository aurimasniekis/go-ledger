import { currencyName, formatAmount, formatDate, formatInstantUtc } from '@/lib/format'

/**
 * A money amount: the sighted text is "1 124.19 EUR" (fixed narrow no-break space grouping, D38-3a) and the spoken text
 * is "1 124.19 Euro", so a screen reader does not spell the code. The amount and currency stay together on one line,
 * and amounts of different currencies are never combined here: this only displays what the server sent.
 */
export function Amount({ amount, currency, className }: { amount: string; currency: string; className?: string }) {
  const shown = formatAmount(amount)
  return (
    <span className={`whitespace-nowrap ${className ?? ''}`.trim()}>
      <span aria-hidden data-amount="visual">
        {shown}&nbsp;{currency}
      </span>
      <span className="sr-only">
        {shown} {currencyName(currency)}
      </span>
    </span>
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

/** A relative time ("7 minutes ago"): the exact ISO instant is in the title and, as visually hidden text, in the accessible name. */
export function RelativeTime({ at, label }: { at: number | string; label: string }) {
  const iso = new Date(at).toISOString()
  const stamp = formatInstantUtc(iso)
  return (
    <time dateTime={iso} title={iso}>
      {label}
      <span className="sr-only"> ({stamp})</span>
    </time>
  )
}

/** A moment (RFC 3339 from the server), shown as ISO date and UTC time without seconds ("2026-11-22 15:10 UTC"); the full value stays in the <time> element. */
export function InstantText({ value, className, wrap = false }: { value: string; className?: string; wrap?: boolean }) {
  // `wrap` lets the date and the time part company at their space, for narrow containers (a 320 px screen at 200% text size);
  // digits and hyphens never break, so the date and the time of day each stay whole.
  return (
    <time dateTime={value} className={(wrap ? '' : 'whitespace-nowrap ') + (className ?? '')}>
      {/* a no-break space keeps "UTC" with the time of day when the text wraps */}
      {formatInstantUtc(value).replace(/ UTC$/, '\xa0UTC')}
    </time>
  )
}

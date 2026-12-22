// Instants arrive as UTC RFC 3339 text and are shown as ISO date and UTC time, whatever the locale or zone.
// The reporting timezone (an open decision) governs dates in reports, not these timestamps.
// No locale-dependent date formatting anywhere in web/src: instants.test.ts fails on a new one.

/** An instant as ISO date and UTC time ("2026-11-21 19:41 UTC"); same as formatInstantUtc. */
export function formatInstant(v: string | number | null | undefined): string {
  return formatInstantUtc(v)
}

/** An instant as ISO date and UTC time ("2026-11-21 19:41 UTC"), whatever the locale (D38-3a). */
export function formatInstantUtc(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '—'
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? '—' : d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
}

// Display only. Amounts and dates arrive from the server as exact decimal strings and ISO dates; nothing here
// parses an amount into a number or does arithmetic. Grouping is done on the decimal text itself, with a fixed
// separator, so it never depends on the browser's locale (decision D38-3a).
const DECIMAL = /^(-?)(\d+)(\.\d+)?$/
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** The minus sign shown for a negative amount: U+2212, not the hyphen-minus. Display only: a display string is never parsed back. */
export const MINUS_SIGN = String.fromCharCode(0x2212)

/** The thousands separator: U+202F narrow no-break space, so a grouped amount never breaks inside its digits. */
export const GROUP_SEPARATOR = String.fromCharCode(0x202f)

/** A calendar date is shown as ISO ("2026-11-07"), whatever the locale (D38-3a); anything else is returned as is. */
export function formatDate(iso: string): string {
  return iso
}

/** True for a well-formed ISO calendar date (YYYY-MM-DD) that exists, e.g. not 2026-02-30. */
export function isIsoDate(v: string): boolean {
  if (!ISO_DATE.test(v)) return false
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}

/** An exact decimal string with fixed-separator digit grouping and its own decimals ("1124.19" -> "1 124.19", narrow no-break space); a negative gets U+2212. Not a decimal: returned as is. */
export function formatAmount(amount: string): string {
  const m = DECIMAL.exec(amount)
  if (!m) return amount
  const grouped = m[2]!.replace(/\B(?=(\d{3})+$)/g, GROUP_SEPARATOR)
  return `${m[1] ? MINUS_SIGN : ''}${grouped}${m[3] ?? ''}`
}

/** A whole count grouped as amounts are ("1287" -> "1 287", narrow no-break space), whatever the locale. */
export function formatCount(n: number): string {
  return formatAmount(String(Math.trunc(n)))
}

/**
 * An amount as a screen reader should hear it ("minus 23.40 Euro"): the U+2212 glyph becomes the word, so a reader
 * never starts the text with a symbol it may skip. Accepts a raw decimal or an already formatted amount (a leading "+" is kept).
 */
export function spokenAmount(amount: string, currency: string): string {
  const shown = formatAmount(amount)
  const text = shown.startsWith(MINUS_SIGN) ? `minus ${shown.slice(MINUS_SIGN.length)}` : shown
  return `${text} ${currencyName(currency)}`
}

/** " · " that never starts a line: the no-break space before the dot keeps it with the phrase before it. */
export const SEP = '\u00a0· '

export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const

/** The currency's name for speech ("Euro"); the code when the runtime does not know it. */
export function currencyName(code: string): string {
  try {
    return new Intl.DisplayNames(undefined, { type: 'currency' }).of(code) ?? code
  } catch {
    return code
  }
}

/** A server's message as the start of a sentence: "password must be …" becomes "Password must be …". */
export const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

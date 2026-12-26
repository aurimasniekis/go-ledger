// The width of a figure in tenths of an em, for sizes that fit a figure to its box (components/money.tsx, formatted.tsx):
// about 0.6 em per character with tabular digits, 0.3 em for the separator before the currency code.
export const FIT_TENTHS_EM_PER_CHARACTER = 6
export const FIT_TENTHS_EM_SEPARATOR = 3

/**
 * The font size of a row or inline figure of n characters fitted to its nearest @container, with room for a smaller
 * currency code beside it (code). It is set on an element inside the amount's own span, so 1em is the size that span
 * would have had: the amount is unchanged where it fits, and shrinks, never below 13 px, only where it does not.
 */
export function fitRowSize(n: number, code: boolean) {
  const withCode = (n * FIT_TENTHS_EM_PER_CHARACTER + (code ? FIT_TENTHS_EM_SEPARATOR : 0)) / 10
  // With a code the separator may stay at the end of the figure's line, when the code moves under it.
  const alone = (n * FIT_TENTHS_EM_PER_CHARACTER + (code ? FIT_TENTHS_EM_SEPARATOR : 0)) / 10
  return 'max(min(13px, 1em), min(1em, (100cqi - ' + (code ? '1.75rem' : '0rem') + ') / ' + withCode + '), min(1em, 100cqi / ' + alone + ', max(13px, 1rem)))'
}

import type { Money } from '@/features/month/types'

// Comparing two amounts of one currency: exact, in whole digits, never in floating point (ADR-0005). What an amount means
// for a payment is the server's to say; this is only what can be told before a save.

/** Both amounts as whole numbers of the smaller one's last decimal place, and how many places that is. */
export function scaled(a: string, b: string): [bigint, bigint, number] {
  const places = Math.max(...[a, b].map((s) => (s.split('.')[1] ?? '').length))
  const digits = (s: string) => BigInt(s.split('.')[0] + (s.split('.')[1] ?? '').padEnd(places, '0'))
  return [digits(a), digits(b), places]
}

/** Which of two amounts is larger, exactly and in whole digits: -1, 0 or 1; undefined for two currencies. */
export function compareAmounts(a: Money, b: Money): -1 | 0 | 1 | undefined {
  if (a.currency !== b.currency) return undefined
  const [x, y] = scaled(a.amount, b.amount)
  return x === y ? 0 : x < y ? -1 : 1
}

/** The sum of amounts of one currency, exact; "0" without any. */
export function sumOf(amounts: string[]): string {
  const places = Math.max(0, ...amounts.map((s) => (s.split('.')[1] ?? '').length))
  const digits = (s: string) => BigInt(s.split('.')[0] + (s.split('.')[1] ?? '').padEnd(places, '0'))
  const total = amounts.reduce((n, s) => n + digits(s), 0n)
  const text = (total < 0n ? -total : total).toString().padStart(places + 1, '0')
  return (total < 0n ? '-' : '') + (places === 0 ? text : text.slice(0, -places) + '.' + text.slice(-places))
}

/** How far two amounts of one currency are apart, without a sign; undefined for two currencies. */
export function amountBetween(a: Money, b: Money): Money | undefined {
  if (a.currency !== b.currency) return undefined
  const [x, y, places] = scaled(a.amount, b.amount)
  const digits = (x > y ? x - y : y - x).toString().padStart(places + 1, '0')
  return { amount: places === 0 ? digits : digits.slice(0, -places) + '.' + digits.slice(-places), currency: a.currency }
}

/** An amount without its sign: what a payment of -12.00 paid. */
export const unsigned = (m: Money): Money => ({ amount: m.amount.replace(/^[-+]/, ''), currency: m.currency })

// Whether two values are the same one, where the server writes back another text than it was sent. Exact: no floating point.

const UNIT: Record<string, bigint> = { ns: 1n, us: 1_000n, µs: 1_000n, μs: 1_000n, ms: 1_000_000n, s: 1_000_000_000n, m: 60_000_000_000n, h: 3_600_000_000_000n }

/** A Go duration in nanoseconds, or undefined for text that is none. */
function nanoseconds(text: string): bigint | undefined {
  const [, sign, rest] = /^([+-]?)(.*)$/s.exec(text.trim())!
  if (rest === '0') return 0n
  if (!/^((\d+(\.\d*)?|\.\d+)(ns|us|µs|μs|ms|s|m|h))+$/.test(rest!)) return undefined
  let sum = 0n
  for (const [, whole, part = '', unit] of rest!.matchAll(/(\d*)(?:\.(\d*))?(ns|us|µs|μs|ms|s|m|h)/g)) sum += (BigInt(whole! + part || '0') * UNIT[unit!]!) / 10n ** BigInt(part.length)
  return sign === '-' ? -sum : sum
}

/** 3h is 3h0m0s. */
export function sameDuration(a: string, b: string): boolean {
  const n = nanoseconds(a)
  return n === undefined ? a.trim() === b.trim() : n === nanoseconds(b)
}

const decimal = (text: string) => {
  const m = /^([+-]?)0*(\d*)(?:\.(\d*?)0*)?$/.exec(text.trim())
  if (!m || !/\d/.test(text)) return undefined
  const digits = (m[2] || '0') + (m[3] ? '.' + m[3] : '')
  return (m[1] === '-' && digits !== '0' ? '-' : '') + digits
}

/** 12.5 is 12.50. */
export function sameDecimal(a: string, b: string): boolean {
  const n = decimal(a)
  return n === undefined ? a.trim() === b.trim() : n === decimal(b)
}

export type Same = Record<string, (sent: never, now: never) => boolean>

/**
 * Whether a loaded object holds every value of the merge patch that was sent. `same` compares the members the server may
 * write in another way. A member the object does not show, as a secret, is never taken for held.
 */
export const holdsSent = (sent: object, now: object, same: Same = {}): boolean =>
  Object.entries(sent).every(([k, v]) => {
    if (!(k in now)) return false
    const held = (now as Record<string, unknown>)[k]
    return same[k] ? same[k](v as never, held as never) : JSON.stringify(v) === JSON.stringify(held)
  })

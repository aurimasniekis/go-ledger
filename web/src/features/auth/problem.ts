import { ApiError, NetworkError } from '@/lib/api'

const NBSP = String.fromCharCode(160)
const count = (n: number, unit: string) => n + NBSP + unit + (n === 1 ? '' : 's')
/** Seconds below a minute, else whole minutes rounded up, so nobody is told to come back too early. */
const wait = (s: number) => (s < 60 ? count(Math.ceil(s), 'second') : count(Math.ceil(s / 60), 'minute'))
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1) + (/[.!?]$/.test(s) ? '' : '.')

/** What to tell somebody without a session about a request that failed. `form` is the server's own text, when it is about the whole form. */
export function problem(err: unknown, form = err instanceof ApiError ? err.message : undefined): string | undefined {
  if (!err) return undefined
  if (err instanceof NetworkError) return 'Cannot reach Ledger. Check that it is running and that you are connected to it, then try again.'
  if (!(err instanceof ApiError) || err.status >= 500) return 'Something went wrong on this Ledger. Try again.'
  if (err.code === 'rate_limited') return 'Too many attempts. Try again in ' + (err.retryAfter ? wait(err.retryAfter) : 'a little while') + '.'
  return form && sentence(form)
}

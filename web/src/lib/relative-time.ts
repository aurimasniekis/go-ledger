// "12 min ago" for an instant, from a pure function so it is testable with a fixed clock.
// Instants are compared as UTC milliseconds; nothing here depends on the browser's time zone.

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** Short relative text: just now, 1 min ago, N min ago, N h ago, yesterday, N days ago (under a week), then the ISO date. */
export function relativeTime(then: string | number | Date, now: number | Date = Date.now()): string {
  const t = new Date(then).getTime()
  const n = new Date(now).getTime()
  if (Number.isNaN(t)) return '—'
  const d = n - t
  // A small clock skew can put a server instant slightly in the future: it is still "just now".
  if (d < MINUTE) return 'just now'
  if (d < HOUR) return `${Math.floor(d / MINUTE)} min ago`
  if (d < DAY) return `${Math.floor(d / HOUR)} h ago`
  if (d < 2 * DAY) return 'yesterday'
  if (d < 7 * DAY) return `${Math.floor(d / DAY)} days ago`
  return new Date(t).toISOString().slice(0, 10)
}

/** The same, spelled out for screen readers: "12 minutes ago", "3 hours ago". */
export function relativeTimeSpoken(then: string | number | Date, now: number | Date = Date.now()): string {
  return relativeTime(then, now)
    .replace(/^1 min ago$/, '1 minute ago')
    .replace(/ min ago$/, ' minutes ago')
    .replace(/^1 h ago$/, '1 hour ago')
    .replace(/ h ago$/, ' hours ago')
}

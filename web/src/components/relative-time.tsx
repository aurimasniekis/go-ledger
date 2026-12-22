import { useSyncExternalStore } from 'react'
import { formatInstantUtc, isIsoDate } from '@/lib/format'
import { relativeTime, relativeTimeSpoken, timeLeft, timeLeftSpoken } from '@/lib/relative-time'

// One shared 30-second clock for every RelativeTime on the page, so a list of fifty rows sets one timer, not fifty.
const listeners = new Set<() => void>()
let now = Date.now()
let timer: ReturnType<typeof setInterval> | undefined
function subscribe(fn: () => void) {
  listeners.add(fn)
  // React reads the snapshot again after subscribing, so a page opened long after this module loaded starts current.
  now = Date.now()
  if (!timer) {
    timer = setInterval(() => {
      now = Date.now()
      listeners.forEach((l) => l())
    }, 30_000)
  }
  return () => {
    listeners.delete(fn)
    if (listeners.size === 0 && timer) {
      clearInterval(timer)
      timer = undefined
    }
  }
}
const snapshot = () => now

/** The shared 30-second clock, for components that need "now" as a number (the FreshnessPill's wording). */
export function useNow(): number {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

/**
 * An instant as relative text ("12 min ago"), refreshed every 30 seconds, in a <time> element carrying the instant.
 * The exact UTC instant is the tooltip, and screen readers hear both: "12 minutes ago, 2026-11-30 06:50 UTC".
 * `wrap="whole-date"` lets the words wrap in a narrow column, but not the date they become after a week.
 * Use it for our own fetch clock in lists and pills; detail views show the absolute instant (InstantText).
 */
export function RelativeTime({ value, className, now: fixedNow, wrap }: { value: string; className?: string; now?: number; wrap?: 'whole-date' }) {
  const live = useSyncExternalStore(subscribe, snapshot, snapshot)
  const at = fixedNow ?? live
  const exact = formatInstantUtc(value)
  const text = relativeTime(value, at)
  return (
    <time dateTime={value} title={exact} className={`${wrap ? '' : 'whitespace-nowrap'} ${className ?? ''}`.trim() || undefined}>
      <span aria-hidden className={wrap && isIsoDate(text) ? 'whitespace-nowrap' : undefined}>
        {text}
      </span>
      <span className="sr-only">
        {relativeTimeSpoken(value, at)}, {exact}
      </span>
    </time>
  )
}

/**
 * The time left until a future instant ("in 9 min"), for a deadline shown in UTC, so nobody has to convert. Same clock,
 * same tooltip and spoken form as RelativeTime: "in 9 minutes, 2026-11-30 07:10 UTC".
 */
export function TimeLeft({ value, className, now: fixedNow }: { value: string; className?: string; now?: number }) {
  const live = useSyncExternalStore(subscribe, snapshot, snapshot)
  const at = fixedNow ?? live
  const exact = formatInstantUtc(value)
  return (
    <time dateTime={value} title={exact} className={`whitespace-nowrap ${className ?? ''}`.trim()}>
      <span aria-hidden>{timeLeft(value, at)}</span>
      <span className="sr-only">
        {timeLeftSpoken(value, at)}, {exact}
      </span>
    </time>
  )
}

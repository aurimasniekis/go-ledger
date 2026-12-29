import { useEffect, useRef } from 'react'
import { cn } from '@/lib/utils'

export interface Segment<K extends string> {
  key: K
  label: string
  /** A count the server or a fully loaded list gave; left out while it is not known (never a guess). */
  count?: number
}

/**
 * The segmented control (spec v2 2.4): a rounded-xl group of pressed-state buttons that switch what one card shows (it
 * replaces tabs). Each segment says its label and, when known, its count; the pressed one is the raised surface. On a
 * phone the group scrolls sideways inside the width it gets and the segments never shrink, so nothing overflows at
 * 320 px or 200 % text; the pressed one is scrolled into view, as the pages row does. 44 px tall below lg, 36 px from lg.
 */
export function SegmentedControl<K extends string>({
  label,
  segments,
  value,
  onChange,
  busy = false,
  disabled = false,
  className,
}: {
  /** The group's accessible name ("Show"). */
  label: string
  segments: readonly Segment<K>[]
  value: K
  onChange: (k: K) => void
  /** The counts are loading: a placeholder instead of a number. */
  busy?: boolean
  /** A change in flight belongs to the shown segment: the other segments wait until it is answered. */
  disabled?: boolean
  className?: string
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const widths = segments.map((s) => s.label + (s.count ?? '')).join()
  useEffect(() => {
    const el = scroller.current
    const on = el?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (el && on && el.scrollWidth > el.clientWidth) el.scrollLeft = Math.max(0, on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2)
  }, [value, widths])
  return (
    <div ref={scroller} className={cn('relative max-w-full min-w-0 overflow-x-auto [scrollbar-width:none]', className)}>
      <div role="group" aria-label={label} aria-busy={busy || undefined} data-segmented className="inline-flex gap-1 rounded-xl border border-border bg-muted p-1">
        {segments.map((s) => {
          const on = s.key === value
          return (
            <button
              key={s.key}
              type="button"
              aria-pressed={on}
              disabled={disabled && !on}
              data-segment={s.key}
              onClick={() => onChange(s.key)}
              className={cn(
                'inline-flex h-9 shrink-0 items-center disabled:cursor-not-allowed disabled:opacity-60 gap-1.5 rounded-lg px-3 text-small font-semibold whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:h-7',
                on ? 'bg-surface text-foreground shadow-sm ring-1 ring-border-control' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {s.label}
              {s.count !== undefined ? (
                <>
                  {' '}
                  <span className="tabular-nums" data-count>
                    {s.count}
                  </span>
                </>
              ) : (
                busy && <span aria-hidden data-count-pending className="inline-block h-2.5 w-4 animate-pulse rounded-full bg-current opacity-25 motion-reduce:animate-none" />
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}

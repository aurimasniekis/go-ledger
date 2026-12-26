import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { MoveRight } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * The box of a table that can be wider than its card (large text): the box scrolls sideways, never the page. While it
 * scrolls it can take focus and is a named region, it fades at the edge that hides a column and says so in words under
 * it, so no column is cut off without a sign. A table that fits looks as it would without the box.
 */
export function SideScroll({ label, cue, className, cueClassName, testId, children }: {
  /** The region's name while it scrolls; ", scrolls sideways" is added. */
  label: string
  cue: string
  /** The box's own classes (an edge-to-edge table turns the focus ring inwards, so that the card does not clip it). */
  className?: string
  cueClassName?: string
  testId?: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const scroll = useScrollCue(ref)
  return (
    <div>
      {/* relative: the table's sr-only texts are absolutely positioned, and would escape a static scroll box and widen
          the page. */}
      <div
        ref={ref}
        data-testid={testId}
        data-overflow={scroll.more ? 'more' : undefined}
        tabIndex={scroll.scrollable ? 0 : undefined}
        role={scroll.scrollable ? 'region' : undefined}
        aria-label={scroll.scrollable ? label + ', scrolls sideways' : undefined}
        className={cn(
          'relative overflow-x-auto focus-visible:outline-2 focus-visible:outline-ring data-[overflow=more]:[mask-image:linear-gradient(to_right,black_calc(100%-2.5rem),transparent)]',
          className,
        )}
      >
        {children}
      </div>
      {scroll.scrollable && (
        <p data-testid={testId && testId + '-cue'} className={cn('mt-1 flex items-center justify-end gap-1 text-xs text-muted-foreground', cueClassName)}>
          {cue}
          <MoveRight aria-hidden className="size-3.5 shrink-0" />
        </p>
      )}
    </div>
  )
}

/**
 * Whether the content is wider than its box (scrollable) and still hides something to the right (more), kept up to date
 * on scroll and when the box or its content changes size, as the area navigation does for its row.
 */
function useScrollCue(ref: RefObject<HTMLDivElement | null>) {
  const [state, setState] = useState({ scrollable: false, more: false })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => {
      const scrollable = el.scrollWidth > el.clientWidth + 1
      const more = scrollable && el.scrollLeft + el.clientWidth < el.scrollWidth - 1
      setState((s) => (s.scrollable === scrollable && s.more === more ? s : { scrollable, more }))
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    ro?.observe(el)
    if (el.firstElementChild) ro?.observe(el.firstElementChild)
    return () => {
      el.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      ro?.disconnect()
    }
  }, [ref])
  return state
}

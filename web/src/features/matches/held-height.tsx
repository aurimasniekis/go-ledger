import { useLayoutEffect, useRef, type ReactNode } from 'react'

/**
 * Keeps a block from getting shorter, so nothing below it moves up under a resting pointer or finger. With `hold` it
 * keeps the height it had when the hold began; with `never` it keeps the tallest it has been.
 */
export function HeldHeight({ hold, never, className, children, ...rest }: { hold?: boolean; never?: boolean; className?: string; children: ReactNode; role?: string }) {
  const box = useRef<HTMLDivElement>(null)
  const last = useRef(0)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    if (!never) el.style.minHeight = hold && last.current ? last.current + 'px' : ''
    if (hold || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      // A card that is saving shows extra lines: the height to keep is the one the person pressed on.
      if (el.querySelector('[role="status"]')) return
      last.current = el.offsetHeight
      if (never && last.current > (parseFloat(el.style.minHeight) || 0)) el.style.minHeight = last.current + 'px'
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [hold, never])
  return (
    <div ref={box} className={className} {...rest}>
      {children}
    </div>
  )
}

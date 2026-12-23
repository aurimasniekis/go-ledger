import { useLayoutEffect, useRef, type ReactNode } from 'react'

/**
 * Keeps a block from getting shorter, so nothing below it moves up under a resting pointer or finger. With `never` it
 * always keeps the tallest it has been; with `hold` it does so from the height it had when the hold began. A held block
 * still grows (a form or a failure opens in it), and keeps that height when the form closes again.
 */
export function HeldHeight({ hold, never, className, children, ...rest }: { hold?: boolean; never?: boolean; className?: string; children: ReactNode; role?: string }) {
  const box = useRef<HTMLDivElement>(null)
  const last = useRef(0)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const keep = never || hold
    const grow = () => {
      if (keep && last.current > (parseFloat(el.style.minHeight) || 0)) el.style.minHeight = last.current + 'px'
    }
    if (!keep) el.style.minHeight = ''
    grow()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      // A card that is saving shows extra lines: the height to keep is the one the person pressed on.
      if (el.querySelector('[role="status"]')) return
      last.current = el.offsetHeight
      grow()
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

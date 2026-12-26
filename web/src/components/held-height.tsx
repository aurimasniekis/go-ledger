import { useLayoutEffect, useRef, type ReactNode } from 'react'

/** Put on whatever a block shows only while a save is out, so a held block does not keep the room it takes. */
export const SAVE_PENDING = { 'data-save-pending': '' } as const

/**
 * Keeps a block from getting shorter, so nothing below it moves up under a resting pointer or finger: a form or a failure
 * opens in it, and it keeps that height when the form closes again. The lines a pending save adds are not measured (the
 * height to keep is the one the person pressed on), unless `evenPending`. A new window width lays everything out again,
 * so the height is measured afresh then. In a list that keeps its place (lib/keep-place.ts), a decided block lets go of its
 * room once it is off the screen.
 */
export function HeldHeight({ evenPending, className, children, ...rest }: { evenPending?: boolean; className?: string; children: ReactNode; role?: string }) {
  const box = useRef<HTMLDivElement>(null)
  const last = useRef(0)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const grow = () => {
      if (last.current > (parseFloat(el.style.minHeight) || 0)) el.style.minHeight = last.current + 'px'
    }
    let width = window.innerWidth
    const resized = () => {
      if (window.innerWidth === width) return
      width = window.innerWidth
      el.style.minHeight = ''
      last.current = el.offsetHeight
      grow()
    }
    window.addEventListener('resize', resized)
    let ro: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (!evenPending && el.querySelector('[data-save-pending]')) return
        last.current = el.offsetHeight
        grow()
      })
      ro.observe(el)
    }
    return () => {
      window.removeEventListener('resize', resized)
      ro?.disconnect()
    }
  }, [evenPending])
  return (
    <div ref={box} className={className} {...rest}>
      {children}
    </div>
  )
}

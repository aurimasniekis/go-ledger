import { useCallback, useRef, useState, type ComponentProps } from 'react'
import { DropdownMenu } from 'radix-ui'
import { ChevronDown } from 'lucide-react'

/**
 * The panel of every row ⋯ menu: never taller than the room beside its button nor wider than the screen. When its
 * entries do not fit, they scroll above a strip with a chevron that shows while more are below. The strip is beside the
 * entries, so it covers none, and it is hidden from assistive technology, which already has every entry.
 */
export function MenuContent({ children, ...props }: ComponentProps<typeof DropdownMenu.Content>) {
  const [scroll, setScroll] = useState<'fits' | 'more' | 'end'>('fits')
  const strip = useRef<HTMLDivElement>(null)
  const watch = useCallback((el: HTMLDivElement | null) => {
    if (!el || typeof ResizeObserver === 'undefined') return
    const update = () => {
      // Judged with the strip's own height given back, so that showing it cannot change the answer.
      const fits = el.scrollHeight <= el.clientHeight + (strip.current?.offsetHeight ?? 0) + 1
      // The list's own padding below the last entry is not "more": focus on that entry leaves it out of view.
      const below = el.scrollHeight - el.scrollTop - el.clientHeight
      setScroll(fits ? 'fits' : below > parseFloat(getComputedStyle(el.firstElementChild!).paddingBottom) + 1 ? 'more' : 'end')
    }
    const sizes = new ResizeObserver(update)
    sizes.observe(el)
    sizes.observe(el.firstElementChild!)
    el.addEventListener('scroll', update, { passive: true })
    return () => {
      sizes.disconnect()
      el.removeEventListener('scroll', update)
    }
  }, [])
  return (
    <DropdownMenu.Content
      align="end"
      sideOffset={4}
      collisionPadding={8}
      className="z-50 flex max-h-(--radix-dropdown-menu-content-available-height) max-w-[calc(100vw-1rem)] min-w-[min(13rem,calc(100vw-1rem))] flex-col overflow-hidden rounded-xl border border-border bg-surface-raised text-small shadow-card"
      {...props}
    >
      <div ref={watch} data-menu-scroll className="min-h-0 overflow-y-auto">
        <div className="p-1">{children}</div>
      </div>
      {scroll !== 'fits' && (
        <div ref={strip} aria-hidden data-more-below={scroll === 'more'} className="grid h-[24px] shrink-0 place-items-center border-t border-border text-muted-foreground">
          {scroll === 'more' && <ChevronDown className="size-[20px]" />}
        </div>
      )}
    </DropdownMenu.Content>
  )
}

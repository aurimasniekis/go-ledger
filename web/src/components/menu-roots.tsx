import type { ComponentProps } from 'react'
import { DropdownMenu, Popover } from 'radix-ui'
import { useComposedRefs } from 'radix-ui/internal'
import { useEndableOpen, useSessionEnd } from '@/lib/session-end'
import { cn } from '@/lib/utils'

// Every menu and popover opens through these, so that none stays over a page whose session ended (ADR-0036).

export function MenuRoot(props: Omit<ComponentProps<typeof DropdownMenu.Root>, 'open' | 'onOpenChange'>) {
  return <DropdownMenu.Root {...useEndableOpen()} {...props} />
}

export function PopoverRoot(props: Omit<ComponentProps<typeof Popover.Root>, 'open' | 'onOpenChange'>) {
  return <Popover.Root {...useEndableOpen()} {...props} />
}

/** A popover that is there only while it is open, as an editor opened from many places is. */
export function OpenPopover({ onClose, ...props }: { onClose: () => void } & Omit<ComponentProps<typeof Popover.Root>, 'open' | 'onOpenChange'>) {
  const { over } = useSessionEnd()
  return over ? null : <Popover.Root open onOpenChange={(open) => !open && onClose()} {...props} />
}

// Radix focuses the first control without scrolling, and the panel gets its height limit only once it is placed: keep
// the focused control in view whenever the panel's size changes, on opening and when the window does.
function keepFocusInView(panel: HTMLDivElement | null) {
  if (!panel || typeof ResizeObserver === 'undefined') return
  const sizes = new ResizeObserver(() => {
    const focused = document.activeElement
    if (focused !== panel && panel.contains(focused)) focused?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
  sizes.observe(panel)
  return () => sizes.disconnect()
}

/**
 * The panel of every popover: never taller than the room beside its button (it scrolls) nor wider than the screen.
 * Scrolling past either end of it, by key, wheel or touch, does not go on to the page, which would carry it off.
 */
export function PopoverContent({ className, ref, ...props }: ComponentProps<typeof Popover.Content>) {
  // The portal hands this component a ref of its own, so both are attached.
  const panel = useComposedRefs(ref, keepFocusInView)
  return (
    <Popover.Content
      ref={panel}
      sideOffset={6}
      collisionPadding={12}
      className={cn(
        'z-50 max-h-(--radix-popover-content-available-height) max-w-[calc(100vw-24px)] scroll-py-1 overflow-y-auto overscroll-contain rounded-xl border border-border bg-surface-raised p-4 shadow-card',
        className,
      )}
      {...props}
    />
  )
}

import type { ComponentProps } from 'react'
import { DropdownMenu, Popover } from 'radix-ui'
import { useEndableOpen } from '@/lib/session-end'

// Every menu and popover opens through these, so that none stays over a page whose session ended (ADR-0036).

export function MenuRoot(props: Omit<ComponentProps<typeof DropdownMenu.Root>, 'open' | 'onOpenChange'>) {
  return <DropdownMenu.Root {...useEndableOpen()} {...props} />
}

/**
 * The panel of every popover: never taller than the room beside its button (it scrolls) nor wider than the screen.
 * Use with collisionPadding={12}.
 */
export const POPOVER_CONTENT =
  'z-50 max-h-(--radix-popover-content-available-height) max-w-[calc(100vw-24px)] overflow-y-auto rounded-xl border border-border bg-surface-raised p-4 shadow-card'

export function PopoverRoot(props: Omit<ComponentProps<typeof Popover.Root>, 'open' | 'onOpenChange'>) {
  return <Popover.Root {...useEndableOpen()} {...props} />
}

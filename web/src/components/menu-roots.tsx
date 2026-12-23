import type { ComponentProps } from 'react'
import { DropdownMenu, Popover } from 'radix-ui'
import { useEndableOpen } from '@/lib/session-end'

// Every menu and popover opens through these, so that none stays over a page whose session ended (ADR-0036).

export function MenuRoot(props: Omit<ComponentProps<typeof DropdownMenu.Root>, 'open' | 'onOpenChange'>) {
  return <DropdownMenu.Root {...useEndableOpen()} {...props} />
}

export function PopoverRoot(props: Omit<ComponentProps<typeof Popover.Root>, 'open' | 'onOpenChange'>) {
  return <Popover.Root {...useEndableOpen()} {...props} />
}

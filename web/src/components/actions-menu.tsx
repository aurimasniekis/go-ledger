import type { ReactNode } from 'react'
import { DropdownMenu } from 'radix-ui'
import { Ellipsis } from 'lucide-react'
import { MenuRoot } from '@/components/menu-roots'
import { cn } from '@/lib/utils'

export const MENU_ITEM =
  'flex min-h-[44px] cursor-default items-center rounded-lg px-3 outline-none select-none data-[disabled]:opacity-50 data-[highlighted]:bg-muted lg:min-h-9'

/** The panel of every row ⋯ menu: never taller than the room beside its button (it scrolls) nor wider than the screen. */
export const MENU_CONTENT =
  'z-50 max-h-(--radix-dropdown-menu-content-available-height) max-w-[calc(100vw-1rem)] min-w-[min(13rem,calc(100vw-1rem))] overflow-y-auto rounded-xl border border-border bg-surface-raised p-1 text-small shadow-card'

export interface MenuAction {
  key: string
  label: ReactNode
  /** Runs on choice with the ⋯ button, so a dialog it opens can give focus back to it (the menu item is gone by then). */
  onSelect?: (trigger: HTMLElement | null) => void
  /** A router link rendered as the item (asChild), instead of onSelect. */
  link?: ReactNode
  disabled?: boolean
  /** Why the action is off: turns it off and says so under its label. The item still takes focus, so the reason can be reached and read by keyboard. */
  why?: string
  /** A choice that removes or cannot be undone in place: shown in the error colour, still words first. */
  destructive?: boolean
}

/**
 * The row's ⋯ menu (spec v1 2.4 RowActions): every secondary action of one row or record in a Radix DropdownMenu,
 * named "Actions for <name>". 44 px targets below lg. Nothing is rendered when there is no action.
 */
export function ActionsMenu({ id, name, actions, className, label }: { id: string; name: string; actions: MenuAction[]; className?: string; label?: ReactNode }) {
  if (actions.length === 0) return null
  return (
    <MenuRoot>
      <DropdownMenu.Trigger
        id={id}
        aria-label={label ? undefined : 'Actions for ' + name}
        className={cn(
          'grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:size-8',
          label && 'inline-flex h-11 w-auto items-center gap-2 border border-border-control bg-surface px-3 text-sm font-medium text-foreground lg:h-9 lg:w-auto',
          className,
        )}
      >
        <Ellipsis aria-hidden className="size-4" />
        {label}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} collisionPadding={8} className={MENU_CONTENT}>
          {actions.map((a) =>
            a.link ? (
              <DropdownMenu.Item key={a.key} className={MENU_ITEM} disabled={a.disabled} asChild>
                {a.link}
              </DropdownMenu.Item>
            ) : (
              <DropdownMenu.Item
                key={a.key}
                className={cn(MENU_ITEM, a.destructive && !a.why && 'text-status-error')}
                disabled={a.disabled}
                aria-disabled={a.disabled || a.why !== undefined || undefined}
                onSelect={(e) => (a.why ? e.preventDefault() : a.onSelect?.(document.getElementById(id)))}
              >
                {a.why ? (
                  <span className="min-w-0 py-1">
                    <span className="opacity-50">{a.label}</span>
                    <span className="block text-xs text-muted-foreground">{a.why}</span>
                  </span>
                ) : (
                  a.label
                )}
              </DropdownMenu.Item>
            ),
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </MenuRoot>
  )
}

/** For a dialog or sheet opened from a menu: give focus back to the ⋯ button when it is still on the page. */
export function backTo(trigger: HTMLElement | null | undefined): () => boolean {
  return () => {
    if (trigger?.isConnected) {
      trigger.focus()
      return true
    }
    return false
  }
}

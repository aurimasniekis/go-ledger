import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** A 20 px key cap for shortcut hints ("Ctrl K"). Decorative next to a control that already names the action. */
export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        'inline-flex h-5 min-w-5 items-center justify-center rounded-md border border-border bg-surface-raised px-1.5 font-sans text-label font-medium text-muted-foreground',
        className,
      )}
    >
      {children}
    </kbd>
  )
}

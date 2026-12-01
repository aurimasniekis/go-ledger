import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

// Inputs and selects are 44 px tall below lg (touch), 36 px from lg up.
export function Input({ className, ...props }: ComponentProps<'input'>) {
  return (
    <input
      className={cn(
        'h-9 max-lg:h-11 w-full rounded-xl border border-border-control bg-surface px-3 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 aria-[invalid=true]:border-status-error',
        className,
      )}
      {...props}
    />
  )
}

export function Select({ className, ...props }: ComponentProps<'select'>) {
  return (
    <select
      className={cn(
        'h-9 max-lg:h-11 w-full rounded-xl border border-border-control bg-surface px-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 aria-[invalid=true]:border-status-error',
        className,
      )}
      {...props}
    />
  )
}

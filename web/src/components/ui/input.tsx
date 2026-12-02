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

// The browser's own arrow is replaced by the design system's chevron (Lucide chevron-down in --muted-foreground, the
// one beside every other menu trigger), so every select looks the same in every browser and theme.
export function Select({ className, ...props }: ComponentProps<'select'>) {
  return (
    <select
      className={cn(
        'h-9 max-lg:h-11 w-full appearance-none rounded-xl border border-border-control bg-surface bg-(image:--select-chevron) bg-size-[0.875rem] bg-position-[right_0.75rem_center] bg-no-repeat pl-2 pr-8 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 aria-[invalid=true]:border-status-error',
        className,
      )}
      {...props}
    />
  )
}

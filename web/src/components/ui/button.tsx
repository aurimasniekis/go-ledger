import * as React from 'react'
import { Slot } from 'radix-ui'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

// shadcn/ui Button, customised to Ledger's semantic tokens (no raw colours).
const buttonVariants = cva(
  'inline-flex max-w-full items-center justify-center gap-2 rounded-xl text-center text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/90',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
        outline: 'border border-border-control bg-transparent hover:bg-muted',
        ghost: 'hover:bg-muted',
        // Delete and other changes that cannot be undone: the error ink on an outline, the same words-and-colour cue as a ⋯ menu's Delete.
        destructive: 'border border-status-error bg-transparent text-status-error hover:bg-status-error-bg',
      },
      // 44 px targets below lg (spec v2 0.1 rule 8, WCAG 2.5.8 and the touch size the app aims for); compact from lg up.
      // The max-lg: variant is a separate tailwind-merge group, so a caller's own min-h-8 or min-h-9 never removes it.
      size: { default: 'min-h-9 px-4 py-1.5 max-lg:min-h-11', sm: 'min-h-8 px-3 py-1 max-lg:min-h-11', icon: 'size-9 max-lg:size-11' },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
)

type ButtonProps = React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean }

function Button({ className, variant, size, asChild = false, ...props }: ButtonProps) {
  const Comp = asChild ? Slot.Root : 'button'
  return <Comp className={cn(buttonVariants({ variant, size }), className)} {...props} />
}

export { Button, buttonVariants }

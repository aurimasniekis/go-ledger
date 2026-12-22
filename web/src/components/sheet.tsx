import type { ComponentProps, ReactNode } from 'react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { ReturningContent } from '@/components/ui/dialog'

/**
 * The side sheet (spec v2 2.4): a dialog that slides in from the right, 440 px wide from lg, the whole screen below lg.
 * Radix traps focus inside it, closes it on Escape and on the close button, and labels it from its title. Focus goes
 * back to what opened it (ReturningContent), or to `focusInstead` when the opener is gone (a menu item, say). On
 * opening, focus goes to the element marked `data-autofocus` inside it, otherwise to the first focusable one.
 *
 * Below lg the sheet is the whole screen and scrolls as one: its header scrolls away with the fields, so a title and
 * description that wrap at 200% text do not hold the fields and their labels out of the screen. From lg the header
 * stays in place and only the body scrolls.
 */
export const Sheet = DialogPrimitive.Root

export function SheetContent({
  title,
  description,
  children,
  className,
  focusInstead,
  ...props
}: { title: ReactNode; description?: ReactNode; focusInstead?: () => boolean } & Omit<ComponentProps<typeof DialogPrimitive.Content>, 'title'>) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-foreground/40" />
      <ReturningContent
        focusInstead={focusInstead}
        // Focus starts on the field marked data-autofocus (the form's first input), not on the close button.
        onOpenAutoFocus={(e) => {
          const target = (e.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>('[data-autofocus]')
          if (target) {
            e.preventDefault()
            target.focus()
          }
        }}
        className={cn(
          'fixed inset-0 z-50 flex flex-col bg-surface-raised text-foreground shadow-card focus:outline-none max-lg:overflow-y-auto',
          'lg:inset-y-0 lg:right-0 lg:left-auto lg:w-[440px] lg:border-l lg:border-border',
          className,
        )}
        {...props}
      >
        <div className="flex shrink-0 items-start gap-3 border-b border-border px-4 py-3 sm:px-5">
          <div className="min-w-0 flex-1">
            <DialogPrimitive.Title className="text-heading font-semibold">{title}</DialogPrimitive.Title>
            {description ? (
              <DialogPrimitive.Description className="mt-0.5 text-small text-muted-foreground">{description}</DialogPrimitive.Description>
            ) : (
              <DialogPrimitive.Description className="sr-only">{title}</DialogPrimitive.Description>
            )}
          </div>
          <DialogPrimitive.Close
            aria-label="Close"
            className="-mr-1 grid size-11 shrink-0 place-items-center rounded-xl text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:size-9"
          >
            <X aria-hidden className="size-4" />
          </DialogPrimitive.Close>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 max-lg:flex-none sm:px-5">{children}</div>
      </ReturningContent>
    </DialogPrimitive.Portal>
  )
}

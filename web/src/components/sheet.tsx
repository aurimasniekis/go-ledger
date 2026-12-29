import type { ComponentProps, ReactNode } from 'react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { ReturningContent } from '@/components/ui/dialog'
import { SessionEndedNotice } from '@/components/session-ended-notice'

/**
 * The side sheet (spec v2 2.4): a dialog that slides in from the right, 440 px wide from lg, the whole screen below lg.
 * Radix traps focus inside it, closes it on Escape and on the close button, and labels it from its title. Focus goes
 * back to what opened it (ReturningContent), or to `focusInstead` when the opener is gone (a menu item, say). On
 * opening, focus goes to the element marked `data-autofocus` inside it, otherwise to the first focusable one.
 *
 * Below lg the sheet is the whole screen and scrolls as one: its header scrolls away with the fields, so a title and
 * description that wrap at 200% text do not hold the fields and their labels out of the screen. From lg the header
 * stays in place and only the body scrolls.
 *
 * `footer` holds the actions, the primary one last, and is always in view: it stays at the bottom while the rest scrolls,
 * and below lg its buttons share the width. It is in the flow (sticky, not fixed), so the last field always scrolls clear
 * of it. `form` wraps the body and the footer in one form, so Enter in a field submits it.
 */
export const Sheet = DialogPrimitive.Root

export function SheetContent({
  title,
  description,
  children,
  className,
  focusInstead,
  footer,
  footerClassName,
  form,
  locked,
  actions,
  onEscapeKeyDown,
  ...props
}: {
  title: ReactNode
  description?: ReactNode
  focusInstead?: () => boolean
  footer?: ReactNode
  footerClassName?: string
  /** No close button, while something runs that closing cannot stop. The owner ignores onOpenChange meanwhile. */
  locked?: boolean
  /** Beside the title, before the close button. */
  actions?: ReactNode
  form?: Omit<ComponentProps<'form'>, 'children' | 'className'>
} & Omit<ComponentProps<typeof DialogPrimitive.Content>, 'title' | 'form'>) {
  const content = (
    <>
      <div data-sheet-body className={cn('min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5', footer ? 'max-lg:flex-[1_0_auto] max-lg:overflow-visible' : 'max-lg:flex-none')}>{children}</div>
      {footer && (
        <div
          data-sheet-footer
          className={cn(
            'flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-surface-raised px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] max-lg:sticky max-lg:bottom-0 max-lg:*:flex-1 max-lg:*:px-2 sm:px-5',
            footerClassName,
          )}
        >
          {footer}
        </div>
      )}
    </>
  )
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-scrim/40" />
      <ReturningContent
        data-sheet
        focusInstead={focusInstead}
        // A dialog opened over the sheet has the focus before Radix listens for Escape there (see ui/dialog.tsx): an
        // Escape from it is never the sheet's, so it neither closes the sheet nor asks to.
        onEscapeKeyDown={(e) => {
          const from = e.target instanceof Element ? e.target.closest('[role="dialog"], [role="alertdialog"]') : null
          if (from && !from.hasAttribute('data-sheet')) e.preventDefault()
          onEscapeKeyDown?.(e)
        }}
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
          // The scroll padding keeps a field reached with Tab clear of the footer.
          footer && 'max-lg:scroll-pb-24',
          className,
        )}
        {...props}
      >
        <SessionEndedNotice className="m-3 mb-0" />
        <div className="flex shrink-0 items-start gap-3 border-b border-border px-4 py-3 sm:px-5">
          <div className="min-w-0 flex-1">
            <DialogPrimitive.Title className="text-heading font-semibold">{title}</DialogPrimitive.Title>
            {description ? (
              <DialogPrimitive.Description className="mt-0.5 text-small text-muted-foreground">{description}</DialogPrimitive.Description>
            ) : (
              <DialogPrimitive.Description className="sr-only">{title}</DialogPrimitive.Description>
            )}
          </div>
          {actions}
          {!locked && (
            <DialogPrimitive.Close
              aria-label="Close"
              className="-mr-1 grid size-[44px] shrink-0 place-items-center rounded-xl text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 lg:size-9"
            >
              <X aria-hidden className="size-4" />
            </DialogPrimitive.Close>
          )}
        </div>
        {form ? (
          <form noValidate {...form} className="flex min-h-0 flex-1 flex-col max-lg:flex-[1_0_auto]">
            {content}
          </form>
        ) : (
          content
        )}
      </ReturningContent>
    </DialogPrimitive.Portal>
  )
}

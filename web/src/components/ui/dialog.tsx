import { createContext, useContext, useState, type ComponentProps, type ReactNode } from 'react'
import { AlertDialog as AlertPrimitive, Dialog as DialogPrimitive } from 'radix-ui'
import { cn } from '@/lib/utils'
import { focusFirstUsable } from '@/lib/focus'
import { SessionEndedNotice } from '@/components/session-ended-notice'
import { OfflineSaid } from '@/lib/connection'

// shadcn/ui Dialog and AlertDialog on Radix, customised to the semantic tokens. Radix traps focus and labels the
// dialog from its title and description. Radix returns focus only to a <DialogTrigger>; a dialog opened by a
// controlled flag (the usual case here) would drop focus on BODY, so both contents remember what had focus when
// they opened and give it back on close, falling back to the main region when that element is gone.
// On the level of the Sheet: a dialog that opens over one comes later in the document, so its backdrop dims the Sheet too.
// The scrim is dark in both themes, so two of them only darken the page further.
const overlay = 'fixed inset-0 z-50 bg-scrim/50'
// Below sm the buttons of an action row (`flex flex-wrap justify-end`) grow from half the row: two beside each other
// are equal, and so are stacked ones. Of three, the one left alone on a line takes all of it. Buttons only: a status
// beside them keeps its own width.
// The margin to the screen edge and the padding grow with the text size but stay within 10 % and 5 % of the screen
// width, so on a 320 px phone at 200 % text the words keep the room (they would otherwise wrap a word or two per line).
const content =
  'fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[calc(100vw-min(2rem,10vw))] max-w-lg -translate-x-1/2 -translate-y-1/2 space-y-4 overflow-y-auto rounded-lg border border-border bg-surface-raised p-[min(1.25rem,5vw)] shadow-md focus:outline-none max-sm:[&_.flex-wrap.justify-end>button]:flex-[1_1_calc(50%-0.25rem)] max-sm:[&_.flex-wrap.justify-end>button]:min-w-fit'
// A question starts on its safe button, and which button that is must show: also after a mouse press, when the browser would
// draw no ring for a focus it was given by code.
const question = '[&_button:focus]:outline-2 [&_button:focus]:outline-offset-2 [&_button:focus]:outline-ring'
// A long word ("Categorisation?") at 200 % text on a 320 px phone is wider than the dialog: the title stays within the screen.
const titleClass = 'text-[length:min(1.125rem,9vw)] leading-[min(1.75rem,14vw)] font-semibold break-words'

/**
 * Remembers the element focused when the dialog content mounted (it is still the opener at that moment).
 * It must run inside the portal: the DialogContent wrapper itself is mounted while the dialog is closed.
 */
function useReturnFocus(own?: (e: Event) => void, custom?: () => boolean) {
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null))
  return (e: Event) => {
    // A caller's own onCloseAutoFocus runs first and can opt out with preventDefault (its opener is gone).
    own?.(e)
    if (e.defaultPrevented) return
    e.preventDefault()
    // A caller that has a better target (a notice the change produced) takes focus itself and says so by returning true.
    if (custom?.()) return
    focusFirstUsable([opener])
  }
}
export function ReturningContent({ onCloseAutoFocus, focusInstead, ...props }: ComponentProps<typeof DialogPrimitive.Content> & { focusInstead?: () => boolean }) {
  const returnFocus = useReturnFocus(onCloseAutoFocus, focusInstead)
  return (
    // The shell's offline box is on the page behind: what is missing in here says so itself.
    <OfflineSaid value={false}>
      <DialogPrimitive.Content {...props} onCloseAutoFocus={returnFocus} />
    </OfflineSaid>
  )
}
function ReturningAlertContent({ onCloseAutoFocus, ...props }: ComponentProps<typeof AlertPrimitive.Content>) {
  const returnFocus = useReturnFocus(onCloseAutoFocus)
  return <AlertPrimitive.Content {...props} onCloseAutoFocus={returnFocus} />
}

export const Dialog = DialogPrimitive.Root
export const DialogTrigger = DialogPrimitive.Trigger

export function DialogContent({
  title,
  description,
  children,
  className,
  focusInstead,
  ...props
}: { title: ReactNode; description?: ReactNode; focusInstead?: () => boolean } & Omit<ComponentProps<typeof DialogPrimitive.Content>, 'title'>) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className={overlay} />
      <ReturningContent data-dialog className={cn(content, className)} focusInstead={focusInstead} {...props}>
        <SessionEndedNotice />
        <DialogPrimitive.Title className={titleClass}>{title}</DialogPrimitive.Title>
        {description ? (
          <DialogPrimitive.Description className="text-sm text-muted-foreground">{description}</DialogPrimitive.Description>
        ) : (
          <DialogPrimitive.Description className="sr-only">{title}</DialogPrimitive.Description>
        )}
        {children}
      </ReturningContent>
    </DialogPrimitive.Portal>
  )
}
export const DialogClose = DialogPrimitive.Close

// Radix listens for Escape only a render after a dialog appears, and until then the layer underneath still does, though
// focus is already on the dialog: an Escape pressed at once was lost on an alert dialog over a sheet. An alert dialog
// therefore takes an Escape from within it itself; Radix still handles one that comes from the page around it.
const DismissAlert = createContext(() => {})
export function AlertDialog({ onOpenChange, ...props }: ComponentProps<typeof AlertPrimitive.Root> & { onOpenChange: (open: boolean) => void }) {
  return (
    <DismissAlert value={() => onOpenChange(false)}>
      <AlertPrimitive.Root onOpenChange={onOpenChange} {...props} />
    </DismissAlert>
  )
}
export function AlertDialogContent({
  title,
  description,
  children,
  onCloseAutoFocus,
}: {
  title: ReactNode
  description: ReactNode
  children: ReactNode
  onCloseAutoFocus?: (e: Event) => void
}) {
  const dismiss = useContext(DismissAlert)
  return (
    <AlertPrimitive.Portal>
      <AlertPrimitive.Overlay className={overlay} />
      <ReturningAlertContent
        className={cn(content, question)}
        onCloseAutoFocus={onCloseAutoFocus}
        onEscapeKeyDown={(e) => {
          if (e.target instanceof Element && e.target.closest('[role="alertdialog"]')) e.preventDefault()
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
          e.preventDefault()
          e.stopPropagation()
          dismiss()
        }}
      >
        <SessionEndedNotice />
        <AlertPrimitive.Title className={titleClass}>{title}</AlertPrimitive.Title>
        <AlertPrimitive.Description className="text-sm text-muted-foreground">{description}</AlertPrimitive.Description>
        {children}
      </ReturningAlertContent>
    </AlertPrimitive.Portal>
  )
}
export const AlertDialogCancel = AlertPrimitive.Cancel

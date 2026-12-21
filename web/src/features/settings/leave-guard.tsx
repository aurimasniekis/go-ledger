import { useCallback, useRef } from 'react'
import { useBlocker } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/dialog'

/**
 * Asks before unsaved changes are dropped (ADR-0108): a dialog when the person follows a link or goes Back (another
 * settings group counts as leaving), and the browser's own prompt on reload or close. Focus starts on Stay, and Escape
 * means Stay. The sign-in page is let through: when a session ends there is nothing left to save to.
 * `allowOnce` lifts it for a departure the person has just been told about.
 */
export function useLeaveGuard(unsaved: boolean) {
  const allowed = useRef(false)
  const allowOnce = useCallback(() => {
    allowed.current = true
  }, [])
  const shouldBlockFn = useCallback(
    ({ current, next }: { current: { pathname: string }; next: { pathname: string } }) =>
      unsaved && !allowed.current && next.pathname !== current.pathname && next.pathname !== '/sign-in',
    [unsaved],
  )
  const enableBeforeUnload = useCallback(() => unsaved && !allowed.current, [unsaved])
  const blocker = useBlocker({ shouldBlockFn, enableBeforeUnload, withResolver: true })
  const leaving = useRef(false)
  const dialog = (
    <AlertDialog open={blocker.status === 'blocked'} onOpenChange={(o) => !o && !leaving.current && blocker.reset?.()}>
      <AlertDialogContent
        title="Leave without saving?"
        description="Your unsaved changes on this page will be lost."
        onCloseAutoFocus={(e) => {
          // After leaving, focus belongs to the new page's title.
          if (leaving.current) e.preventDefault()
          leaving.current = false
        }}
      >
        <div className="flex flex-wrap justify-end gap-2">
          <AlertDialogCancel asChild>
            <Button variant="outline">Stay</Button>
          </AlertDialogCancel>
          <Button
            onClick={() => {
              leaving.current = true
              blocker.proceed?.()
            }}
          >
            Leave without saving
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
  return { dialog, allowOnce }
}

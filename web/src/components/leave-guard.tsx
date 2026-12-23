import { useCallback, useEffect, useRef, useState } from 'react'
import { useBlocker } from '@tanstack/react-router'
import { leavingAsTold } from '@/lib/oidc'
import { pageGone } from '@/lib/page-person'
import { sessionEnd, useReportUnsaved, useSessionEnd } from '@/lib/session-end'
import { Button } from '@/components/ui/button'
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/dialog'

/**
 * Asks before unsaved changes are dropped (ADR-0108): a dialog when the person follows a link or goes Back (another
 * settings group counts as leaving), and the browser's own prompt on reload or close. Staying is the safe choice: it
 * has the primary fill (here and in the question below), focus starts on it, and Escape means it. The sign-in page is let through: when a session ends there is nothing left to save to.
 * The browser's prompt also stays away for the one departure to the identity provider that the page has just explained
 * (goToAsTold); a link followed after that asks as usual.
 */
export function useLeaveGuard(unsaved: boolean) {
  const shouldBlockFn = useCallback(
    ({ current, next }: { current: { pathname: string }; next: { pathname: string } }) =>
      unsaved && !sessionEnd().over && next.pathname !== current.pathname && next.pathname !== '/sign-in',
    [unsaved],
  )
  const enableBeforeUnload = useCallback(() => unsaved && !leavingAsTold() && !pageGone(), [unsaved])
  const blocker = useBlocker({ shouldBlockFn, enableBeforeUnload, withResolver: true })
  const leaving = useRef(false)
  useReportUnsaved(unsaved)
  // Once the session is over there is nothing to ask: a question already open goes, so it does not lie over the notice.
  const { over } = useSessionEnd()
  const { status, reset } = blocker
  useEffect(() => {
    if (over && status === 'blocked') reset?.()
  }, [over, status, reset])
  return (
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
            <Button>Stay</Button>
          </AlertDialogCancel>
          <Button
            variant="outline"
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
}

type Place = { pathname: string; search: unknown }
const samePlace = (a: Place, b: Place) => a.pathname === b.pathname && JSON.stringify(a.search) === JSON.stringify(b.search)

/**
 * The same question for a form in a Sheet (ADR-0109): it asks when the person closes the Sheet (its close button, Escape,
 * a click outside) or leaves the place it is open in, Back and another segment of the page included; the browser's own
 * prompt does it on reload or close. `request` closes at once when nothing is unsaved and does nothing while a save runs.
 * Focus starts on Keep editing, Escape means the same, and `onKeep` puts focus back where the person was typing. Cancel
 * is the explicit choice, so it calls onClose itself. The sign-in page and a departure that was explained pass, as above.
 * `losing` says what closing loses when that is not only what the person changed.
 */
export function useCloseGuard({ unsaved, pending, losing = 'What you changed in this form will be lost.', onClose, onKeep }: { unsaved: boolean; pending: boolean; losing?: string; onClose: () => void; onKeep: () => void }) {
  const [asking, setAsking] = useState(false)
  const shouldBlockFn = useCallback(({ current, next }: { current: Place; next: Place }) => unsaved && !sessionEnd().over && !samePlace(current, next) && next.pathname !== '/sign-in', [unsaved])
  const enableBeforeUnload = useCallback(() => unsaved && !leavingAsTold() && !pageGone(), [unsaved])
  const blocker = useBlocker({ shouldBlockFn, enableBeforeUnload, withResolver: true })
  const { status, reset, proceed } = blocker
  // A save that finishes under the question closes the Sheet: the navigation it held back must not stay half done.
  const release = useRef(reset)
  useEffect(() => {
    release.current = reset
  })
  useEffect(() => () => release.current?.(), [])
  const keep = () => {
    setAsking(false)
    reset?.()
  }
  useReportUnsaved(unsaved)
  const { over } = useSessionEnd()
  if (over && asking) setAsking(false)
  useEffect(() => {
    if (over && status === 'blocked') reset?.()
  }, [over, status, reset])
  return {
    request: () => {
      // A kept page stays as it is (lib/session-end).
      if (pending || over) return
      if (unsaved) setAsking(true)
      else onClose()
    },
    question: (
      <AlertDialog open={asking || status === 'blocked'} onOpenChange={(o) => !o && keep()}>
        <AlertDialogContent
          title="Close without saving?"
          description={losing}
          onCloseAutoFocus={(e) => {
            // After closing for good the Sheet is gone too, and gives focus back to what opened it.
            e.preventDefault()
            onKeep()
          }}
        >
          <div className="flex flex-wrap justify-end gap-2">
            <AlertDialogCancel asChild>
              <Button>Keep editing</Button>
            </AlertDialogCancel>
            <Button
              variant="outline"
              onClick={() => {
                proceed?.()
                onClose()
              }}
            >
              Close without saving
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    ),
  }
}

import { useEffect, useId, useLayoutEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { addNoticePlace, signInFromHeldPage, useSessionEnd } from '@/lib/session-end'
import { cn } from '@/lib/utils'

/**
 * The notice on a page kept after its session ended (ADR-0036). The page and every dialog have a place for it, and it
 * shows in the one mounted last, so no dialog lies over it or keeps the focus from it. It cannot be closed.
 */
export function SessionEndedNotice({ className }: { className?: string }) {
  const id = useId()
  const end = useSessionEnd()
  useLayoutEffect(() => addNoticePlace(id), [id])
  const shown = end.held && end.top === id
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!shown) return
    // After a question that was open has closed and given focus back to its field.
    const t = setTimeout(() => ref.current?.focus(), 50)
    return () => clearTimeout(t)
  }, [shown])
  if (!shown) return null
  return (
    <div
      ref={ref}
      role="alert"
      tabIndex={-1}
      data-session-ended
      className={cn('shrink-0 space-y-2 rounded-xl border-2 border-status-error bg-surface-raised p-3 text-sm text-foreground shadow-card [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring', className)}
    >
      <p className="font-semibold">Your session ended</p>
      <p>What you typed here and had not saved is not saved. Copy what you need, then sign in again: it will not be kept. Passwords, codes and keys have been cleared.</p>
      {end.removed && <p>The new token, key or recovery codes that were on screen have been removed and cannot be shown again. Make new ones after you sign in.</p>}
      <Button type="button" onClick={signInFromHeldPage}>
        Sign in again
      </Button>
    </div>
  )
}

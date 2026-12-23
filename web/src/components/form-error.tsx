import { useEffect, useRef } from 'react'
import { OctagonX } from 'lucide-react'
import { useSessionEnd } from '@/lib/session-end'

/**
 * A form-level error. It takes focus when it appears so keyboard and screen-reader users land on it;
 * field errors stay next to their fields.
 */
export function FormError({ message, id }: { message?: string; id?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (message) ref.current?.focus()
  }, [message])
  // On a kept page the notice already says that the session ended; the server's words for it would read as a second,
  // different problem.
  const { over, refusal } = useSessionEnd()
  if (!message || (over && refusal && message.includes(refusal))) return null
  return (
    <div
      ref={ref}
      id={id}
      role="alert"
      tabIndex={-1}
      className="flex items-start gap-2 rounded-md border border-status-error bg-status-error-bg p-3 text-sm text-status-error"
    >
      <OctagonX aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{message}</span>
    </div>
  )
}

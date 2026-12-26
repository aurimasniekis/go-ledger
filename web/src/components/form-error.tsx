import { useEffect, useRef } from 'react'
import { OctagonX } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useSessionEnd } from '@/lib/session-end'

/**
 * A code or a setting's name, such as ASPSP_ERROR or banking.redirect_url, may break after its underscores and dots, so it
 * stays inside a phone's column at 200 % text. Ordinary words are never broken.
 */
const breakable = (message: string) => message.split(/(?<=[a-z0-9][_.])(?=[a-z0-9])/i).map((part, i) => (i === 0 ? part : [<wbr key={i} />, part]))

/**
 * A form-level error. It takes focus when it appears so keyboard and screen-reader users land on it;
 * field errors stay next to their fields.
 */
export function FormError({ message, id, className, behind }: { message?: string; id?: string; className?: string; /** A question lies over it and says the same: the focus stays there. */ behind?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (message && !behind) ref.current?.focus()
  }, [message, behind])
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
      className={cn('flex items-start gap-[min(0.5rem,2.5vw)] rounded-md border border-status-error bg-status-error-bg px-[min(0.75rem,4vw)] py-3 text-sm text-status-error', className)}
    >
      {/* The band's icon size: it stops growing with the text on a narrow screen. */}
      <OctagonX aria-hidden className="mt-0.5 size-[min(1rem,6vw)] shrink-0" />
      <span>{breakable(message)}</span>
    </div>
  )
}

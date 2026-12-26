import { useEffect, useRef } from 'react'
import { StatusBadge } from '@/components/status-badge'

/** Says that an earlier save, whose answer was lost, was stored (storedText). It takes focus when it appears, as FormError does. */
export function StoredNote({ children }: { children: string }) {
  const ref = useRef<HTMLParagraphElement>(null)
  useEffect(() => ref.current?.focus(), [])
  return (
    <p ref={ref} tabIndex={-1} role="status" data-stored-note className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted p-3 text-small focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
      <StatusBadge timing={null} status="paid" label="Saved" />
      <span className="min-w-[min(9rem,100%)] flex-1 [overflow-wrap:anywhere]">{children}</span>
    </p>
  )
}

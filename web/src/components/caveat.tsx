import { Info } from 'lucide-react'
import { cn } from '@/lib/utils'

/** The one caveat sentence wherever the outlook comparison appears (spec v2 3.4). The words are fixed; do not reword. */
export const CAVEAT = 'Recorded commitments only. Not a forecast, and not money that is safe to spend.'

/**
 * The caveat with its Info icon. `short` is the form next to the hero Balance: "As each bank last reported · not money
 * that is safe to spend", with the second half in bold.
 */
export function Caveat({ short = false, className }: { short?: boolean; className?: string }) {
  return (
    <p className={cn('flex items-start gap-1.5 text-xs text-muted-foreground', short && 'text-small text-foreground', className)}>
      <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      {short ? (
        <span className="min-w-0 [overflow-wrap:anywhere]">
          As each bank last reported · <strong className="font-semibold">not money that is safe to spend</strong>
        </span>
      ) : (
        <span className="min-w-0 [overflow-wrap:anywhere]">{CAVEAT}</span>
      )}
    </p>
  )
}

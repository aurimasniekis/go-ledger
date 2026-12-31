import { Info } from 'lucide-react'
import { cn } from '@/lib/utils'

/** The one caveat sentence wherever the outlook comparison appears (spec v2 3.4). The words are fixed; do not reword. */
export const CAVEAT = 'Recorded commitments only. Not a forecast, and not money that is safe to spend.'

/** The sentence wherever a figure of the estimate stands (ADR-0127). The words are fixed; do not reword. */
export const ESTIMATE_CAVEAT = 'An estimate from recorded income and commitments. Everyday spending is not in it, and it is not money that is safe to spend.'

/**
 * The caveat with its Info icon. `short` is the form next to the hero Balance: "As each bank last reported · not money
 * that is safe to spend", with the second half in bold.
 */
export function Caveat({ short = false, estimate = false, className }: { short?: boolean; /** The estimate's own sentence. */ estimate?: boolean; className?: string }) {
  return (
    // A size container: narrower than 9rem (never at 100 % text; a phone at 200 %) the icon floats, so the lines under
    // the first take the whole width and a word such as "commitments" is not broken inside.
    <p className={cn('@container text-xs text-muted-foreground', short && 'text-small text-foreground', className)}>
      <span className="flex items-start gap-1.5 @max-[9rem]:block">
      <Info aria-hidden className="mt-0.5 size-3.5 shrink-0 @max-[9rem]:float-left @max-[9rem]:mr-1.5" />
      {short ? (
        <span className="min-w-0 [overflow-wrap:anywhere]">
          As each bank last reported · <strong className="font-semibold">not money that is safe to spend</strong>
        </span>
      ) : (
        <span className="min-w-0 [overflow-wrap:anywhere]">{estimate ? ESTIMATE_CAVEAT : CAVEAT}</span>
      )}
      </span>
    </p>
  )
}

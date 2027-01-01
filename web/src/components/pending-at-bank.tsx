import { Hourglass } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * Said beside "Paid" wherever the payment that pays it is one the bank has not booked yet (ADR-0128): it counts, and the
 * bank can still book another amount or drop it. Never in place of the status.
 */
export function PendingAtBank({ className, text = 'pending at the bank', short = false }: { className?: string; text?: string; /** A phone shows "pending"; a screen reader still gets all the words. */ short?: boolean }) {
  return (
    <span data-testid="pending-at-bank" title="The bank has not booked this payment yet" className={cn('max-w-full text-label font-medium break-words text-status-stale', className)}>
      <Hourglass aria-hidden className="mr-1 inline size-3 align-[-0.125em]" />
      {short ? (
        <>
          pending<span className="max-lg:sr-only"> at the bank</span>
        </>
      ) : (
        text
      )}
    </span>
  )
}

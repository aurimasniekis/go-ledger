import { cn } from '@/lib/utils'

/**
 * A button's label that changes while something runs ("Delete" to "Working…"). Every label it can have shares one cell, so
 * the button is as wide with each of them and neither it nor its neighbours move under a resting pointer or finger.
 */
export function SteadyLabel({ now, others }: { now: string; others: string[] }) {
  return (
    <span className="grid justify-items-center">
      {[...new Set([now, ...others])].map((label) => (
        <span key={label} aria-hidden={label !== now || undefined} className={cn('col-start-1 row-start-1', label !== now && 'invisible')}>
          {label}
        </span>
      ))}
    </span>
  )
}

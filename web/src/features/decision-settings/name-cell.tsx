import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** What names a record. For a reader, who has no Edit button, the name opens the same sheet, where every value is text. */
export function NameCell({ children, sub, strong = false, onOpen }: { children: ReactNode; sub?: ReactNode; strong?: boolean; onOpen?: () => void }) {
  const weight = strong ? 'font-semibold' : 'font-medium'
  return (
    <>
      {onOpen ? (
        <button type="button" onClick={onOpen} className={cn(weight, 'rounded-sm text-left text-link [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-lg:min-h-11')}>
          {children}
        </button>
      ) : (
        <span className={cn(weight, '[overflow-wrap:anywhere]')}>{children}</span>
      )}
      {sub}
    </>
  )
}

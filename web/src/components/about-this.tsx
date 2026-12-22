import type { ReactNode } from 'react'
import { ChevronRight, Info } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * "About this page" (spec v1 1.4 and 2.4): the longer explanation a page used to open with, moved word for word into a
 * closed disclosure under the header, so the one-line description and the data lead. A native details element: Enter
 * and Space open it, and screen readers announce it as expanded or collapsed. Copy that must always be visible (a
 * caveat, a safeguard) stays in the description instead.
 */
export function AboutThis({ summary = 'About this page', children, className }: { summary?: string; children: ReactNode; className?: string }) {
  return (
    <details className={cn('group rounded-xl border border-border bg-surface text-small', className)} data-about>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl px-3 py-2 font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring lg:min-h-9 [&::-webkit-details-marker]:hidden">
        <Info aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1">{summary}</span>
        <ChevronRight aria-hidden className="size-4 shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none" />
      </summary>
      <div className="space-y-2 px-3 pb-3 text-muted-foreground [overflow-wrap:anywhere]">{children}</div>
    </details>
  )
}

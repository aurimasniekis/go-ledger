import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

/** "Merchants ›" above a record's title (spec v2 6.2): the link back to the list it belongs to. */
export function Breadcrumb({ children }: { children: ReactNode }) {
  return (
    <nav aria-label="Breadcrumb" className="mb-1 text-small">
      <ol className="flex flex-wrap items-center gap-1">
        <li className="[&_a]:rounded-sm [&_a]:text-link [&_a:hover]:underline [&_a:focus-visible]:outline-2 [&_a:focus-visible]:outline-offset-2 [&_a:focus-visible]:outline-ring">{children}</li>
        <li aria-hidden>
          <ChevronRight className="size-3.5 text-muted-foreground" />
        </li>
      </ol>
    </nav>
  )
}

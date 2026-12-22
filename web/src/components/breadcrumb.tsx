import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * "Merchants ›" above a record's title (spec v2 6.2): the link back to the list it belongs to, then where in it the
 * record sits, when there is more to say (an account's purpose).
 *
 * It comes before the page header, beside the shell's floated top bar, so it is laid out as inline text: its lines wrap
 * around the float, and move under it when not even a word fits (1440 px at 200 % text). A flex list here would instead
 * be squeezed into the room left and run its words under the search field.
 */
export function Breadcrumb({ children, current }: { children: ReactNode; current?: ReactNode }) {
  return (
    <nav aria-label="Breadcrumb" className="mb-1 text-small">
      <ol>
        <li className="inline [&_a]:rounded-sm [&_a]:text-link [&_a:hover]:underline [&_a:focus-visible]:outline-2 [&_a:focus-visible]:outline-offset-2 [&_a:focus-visible]:outline-ring">{children}</li>
        <li aria-hidden className="inline">
          {/* No margin after the last thing on the line: at 200 % text it would push the chevron onto a line of its own. */}
          <ChevronRight className={cn('ml-1 inline size-3.5 align-middle text-muted-foreground', current && 'mr-1')} />
        </li>
        {current && <li className="inline text-muted-foreground">{current}</li>}
      </ol>
    </nav>
  )
}

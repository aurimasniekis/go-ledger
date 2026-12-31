import { Link } from '@tanstack/react-router'
import { cn } from '@/lib/utils'

/** "Going out / Expected income": the two lists of Commitments, as links that look like the segmented control. */
export function CommitmentsSwitch({ on }: { on: 'out' | 'income' }) {
  const link = (current: boolean) =>
    cn(
      'inline-flex h-9 shrink-0 items-center rounded-lg px-3 text-small font-semibold whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:h-7',
      current ? 'bg-surface text-foreground shadow-sm ring-1 ring-border-control' : 'text-muted-foreground hover:text-foreground',
    )
  return (
    <nav aria-label="Commitments" className="max-w-full">
      <ul className="inline-flex max-w-full flex-wrap gap-1 rounded-xl border border-border bg-muted p-1">
        <li>
          <Link to="/commitments" aria-current={on === 'out' ? 'page' : undefined} className={link(on === 'out')}>
            Going out
          </Link>
        </li>
        <li>
          <Link to="/commitments/income" aria-current={on === 'income' ? 'page' : undefined} className={link(on === 'income')}>
            Expected income
          </Link>
        </li>
      </ul>
    </nav>
  )
}

import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** Facts of a record: the label over the value on a narrow sheet, beside it when there is room. */
export function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="@container divide-y divide-border">
      {items.map(([k, v]) => (
        <div key={k} className="grid gap-x-4 gap-y-0.5 py-2.5 @min-[22rem]:grid-cols-[9rem_minmax(0,1fr)]">
          <dt className="text-small text-muted-foreground">{k}</dt>
          <dd className="min-w-0 text-sm [overflow-wrap:anywhere]">{v}</dd>
        </div>
      ))}
    </dl>
  )
}

/** One labelled fact in a strip of them: the label over the value, and a quiet line under it. Several go in a `dl` grid. */
export function Fact({ label, children, sub, soon }: { label: string; children: ReactNode; sub?: ReactNode; /** The value is about to matter (access that ends soon): the stale ink. */ soon?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-label text-muted-foreground">{label}</dt>
      <dd className={cn('mt-0.5 text-sm font-semibold break-words', soon && 'text-status-stale')}>{children}</dd>
      {sub && <dd className="text-xs break-words text-muted-foreground">{sub}</dd>}
    </div>
  )
}

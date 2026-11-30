import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/**
 * The top of every page (B): a large title, one quiet sub-line and an optional actions slot. From lg the actions sit on
 * the right; below lg they get their own row under the description and are at least 44 px tall (spec v2 3.2), so the
 * description keeps the full width.
 * The title is the page's only h1; pass level={2} only where a header is shown as a sample (the /design gallery).
 */
export function PageHeader({
  title,
  description,
  actions,
  level = 1,
  className,
}: {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  level?: 1 | 2
  className?: string
}) {
  const H = level === 1 ? 'h1' : 'h2'
  return (
    <header className={cn('mb-5 flex flex-col gap-3 lg:flex-row lg:items-start', className)}>
      <div className="min-w-0 flex-1">
        <H className="text-page-sm font-semibold tracking-tight lg:text-page">{title}</H>
        {description && <p className="mt-0.5 text-small text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 max-lg:*:min-h-11">{actions}</div>}
    </header>
  )
}

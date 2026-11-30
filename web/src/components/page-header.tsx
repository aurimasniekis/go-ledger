import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { useHeaderSlots } from '@/components/shell/header-slots'

/**
 * The top of every page (B, spec v2 3.1 and 3.2): a large title, one quiet sub-line and an optional actions row under
 * them (44 px tall below lg). As the page's h1 it also hosts the shell's tools: on desktop the search field,
 * FreshnessPill, theme toggle and avatar on the title's row; on a phone the avatar there and the compact pill on its own
 * line under the description (the only place a phone shows the data state, so it is never hidden).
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
  const slots = useHeaderSlots()
  const host = level === 1 ? slots : null
  const toolsRef = host?.setTools
  const pillRef = host?.setPill
  return (
    <header className={cn('mb-5', className)}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <H className="text-page-sm font-semibold tracking-tight lg:text-page">{title}</H>
          {description && <p className="mt-0.5 text-small text-muted-foreground">{description}</p>}
        </div>
        {toolsRef && <div ref={toolsRef} className="flex shrink-0 items-center gap-2" data-shell-tools />}
      </div>
      {pillRef && <div ref={pillRef} className="mt-3 empty:hidden lg:hidden" />}
      {actions && <div className="mt-3 flex flex-wrap items-center gap-2 max-lg:*:min-h-11">{actions}</div>}
    </header>
  )
}

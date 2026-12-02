import type { ReactNode, Ref } from 'react'
import { cn } from '@/lib/utils'
import { AfterTitle } from '@/components/shell/header-slots'

/**
 * The top of every page (B, spec v2 3.1 and 3.2): a large title, one quiet sub-line and an optional actions row under
 * them (44 px tall below lg). It holds the title, description and actions only (C-UI-S2B-2): the shell's top bar sits
 * beside it with the search field, FreshnessPill, theme toggle and avatar. As the page's h1 it leaves the shell a slot
 * under the description for the compact pill on a phone and the area's pages row.
 * The title is the page's only h1; pass level={2} only where a header is shown as a sample (the /design gallery).
 */
export function PageHeader({
  title,
  description,
  actions,
  level = 1,
  className,
  titleId,
  titleRef,
}: {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  level?: 1 | 2
  className?: string
  /** The title's id (for aria-labelledby) and a ref to it, so a page can return focus to its h1 (tabIndex -1). */
  titleId?: string
  titleRef?: Ref<HTMLHeadingElement>
}) {
  const H = level === 1 ? 'h1' : 'h2'
  return (
    <header className={cn('mb-5 space-y-3', className)}>
      <div className="min-w-0">
        <H id={titleId} ref={titleRef} tabIndex={titleRef ? -1 : undefined} className="text-page-sm font-semibold tracking-tight focus:outline-none lg:text-page">
          {title}
        </H>
        {description && <div className="mt-0.5 text-small text-muted-foreground">{description}</div>}
      </div>
      {level === 1 && <AfterTitle />}
      {actions && <div className="@container flex flex-wrap items-center gap-2 max-lg:*:min-h-11">{actions}</div>}
    </header>
  )
}

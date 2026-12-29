import { createContext, useContext, type CSSProperties, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/utils'
import { AfterTitle } from '@/components/shell/header-slots'

/**
 * Where a page's header goes when the page is shown inside a frame: Settings puts it above the list and the page beside
 * each other (ADR-0125). Undefined outside such a frame.
 */
export const HeaderPlace = createContext<HTMLElement | undefined>(undefined)

// The width of a title character in em for the fit (Inter semibold, with a margin: "Commitments" is 6.7 em at 11).
const TITLE_EM_PER_CHARACTER = 0.65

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
  pending = false,
}: {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  level?: 1 | 2
  className?: string
  /** The title's id (for aria-labelledby) and a ref to it, so a page can return focus to its h1 (tabIndex -1). */
  titleId?: string
  titleRef?: Ref<HTMLHeadingElement>
  /** The heading stands in while the page loads: the shell waits for the settled page before it moves focus there. */
  pending?: boolean
}) {
  const H = level === 1 ? 'h1' : 'h2'
  // Below lg a text title fits its longest word on one line (a phone at 200 % text: "Commitments" is wider than the
  // column), like a fitted Money figure: the size token, or less when the column (the viewport less the shell's 1rem
  // gutters) is narrower than the longest word at about TITLE_EM_PER_CHARACTER em a character, but never below the
  // title's 100 % size (22 px). At 100 % text every title word fits, so nothing changes there; from lg the column is
  // wide enough. The header is not a size container: that would make it a block formatting context beside the shell's
  // floated avatar. No break-words either: beside the avatar it would break the word instead of moving the title under it.
  // A title that is not plain text keeps the token, as before.
  const place = useContext(HeaderPlace)
  const longest = typeof title === 'string' ? Math.max(0, ...title.split(/\s+/).map((w) => w.length)) : 0
  const header = (
    <header className={cn('mb-5 space-y-3', className)}>
      <div className="min-w-0">
        <H
          id={titleId}
          ref={titleRef}
          data-heading-pending={pending ? '' : undefined}
          tabIndex={titleRef ? -1 : undefined}
          data-title-fit={longest > 0 ? '' : undefined}
          className={cn(
            'text-page-sm font-semibold tracking-tight focus:outline-none lg:text-page',
            longest > 0 && '[--title-size:max(22px,min(var(--text-page-sm),(100vw_-_2rem)/var(--title-em)))] lg:[--title-size:var(--text-page)]',
          )}
          style={longest > 0 ? ({ '--title-em': (longest * TITLE_EM_PER_CHARACTER).toFixed(2), fontSize: 'var(--title-size)' } as CSSProperties) : undefined}
        >
          {title}
        </H>
        {description && <div className="mt-0.5 text-small text-muted-foreground">{description}</div>}
      </div>
      {level === 1 && <AfterTitle />}
      {actions && <div className="@container flex flex-wrap items-center gap-2 max-lg:*:min-h-11">{actions}</div>}
    </header>
  )
  return place ? createPortal(header, place) : header
}

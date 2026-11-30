import { useRef, useState, type ReactNode } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import { Dialog } from 'radix-ui'
import { CalendarCheck, ChevronRight, Menu, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useMe } from '@/lib/auth'
import { reviewCount, useAttention } from '@/lib/attention'
import { ACCOUNT_PAGES, activeArea, moreAreas, phoneTabs, visibleAreas, type AreaPage, type VisibleArea } from './nav-model'

const clean = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p)

/** Whether a page of an area is the one shown: its own path or one under it (the decision settings belong to Settings). */
export function pageCurrent(to: string, pathname: string): boolean {
  const p = clean(pathname)
  if (p === to || (to !== '/' && p.startsWith(to + '/'))) return true
  return to === '/admin/settings' && p === '/settings/decisions'
}

function usePathname() {
  return useRouterState({ select: (s) => s.location.pathname })
}

/** The areas this user sees, and the Review count. Until /me loads, only the areas every user has are shown. */
export function useNavigation() {
  const me = useMe()
  const grants = me.data?.grants
  const attention = useAttention(grants)
  const review = reviewCount(attention.data)
  return { areas: visibleAreas(grants), review }
}

function ReviewBadge({ count, urgent, className }: { count: number; urgent: boolean; className?: string }) {
  if (count <= 0) return null
  return (
    <span
      aria-hidden
      data-tone={urgent ? 'overdue' : 'upcoming'}
      className={cn(
        'absolute grid h-4 min-w-4 place-items-center rounded-full px-1 text-[10px] leading-4 font-bold text-surface tabular-nums ring-2 ring-surface',
        urgent ? 'bg-status-overdue' : 'bg-status-upcoming',
        className,
      )}
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}

/** ", 4 waiting" for the accessible name of Review (and of More when it holds Review). */
const waiting = (count: number) => (count > 0 ? `, ${count} waiting` : '')

const RAIL_ITEM =
  'relative flex w-[76px] flex-col items-center gap-1 rounded-xl py-2 text-label focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'

/**
 * The desktop icon rail (spec v2 1.1, 2.3): a card 88 px wide, 12 px from the edges, one item per area the grants
 * allow, Settings at its foot. The current area is filled with the primary colour and has aria-current="page".
 */
export function Rail() {
  const { areas, review } = useNavigation()
  const pathname = usePathname()
  const current = activeArea(pathname)
  const item = (a: VisibleArea) => {
    const on = a.key === current
    const link = (
      <Link
        key={a.key}
        to={a.to}
        aria-current={on ? 'page' : undefined}
        // "Review, 4 waiting": the count joins the visible label in the name (an sr-only span would be read with a stray space).
        aria-label={a.key === 'review' && review.count > 0 ? a.label + waiting(review.count) : undefined}
        className={cn(RAIL_ITEM, on ? 'bg-primary font-semibold text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground')}
      >
        <a.icon aria-hidden className="size-5" />
        {a.label}
      </Link>
    )
    // The badge sits beside the link, not in it: the link's name is its visible label (WCAG 2.5.3), the count is in aria-label.
    if (a.key !== 'review') return link
    return (
      <div key={a.key} className="relative">
        {link}
        <ReviewBadge {...review} className="pointer-events-none top-1 right-3" />
      </div>
    )
  }
  return (
    <nav
      aria-label="Main"
      data-shell="rail"
      className="fixed inset-y-3 left-3 z-20 hidden w-[88px] flex-col items-center gap-0.5 overflow-y-auto rounded-card border border-border bg-surface py-4 shadow-card lg:flex"
    >
      <Link
        to="/"
        aria-label="Ledger, home"
        className="mb-4 grid size-10 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <CalendarCheck aria-hidden className="size-5" />
      </Link>
      {areas.filter((a) => !a.foot).map(item)}
      <div className="mt-auto flex flex-col items-center gap-1 pt-2">{areas.filter((a) => a.foot).map(item)}</div>
    </nav>
  )
}

const TAB = 'relative flex min-h-14 flex-col items-center justify-center gap-0.5 py-1 text-label focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring'

/**
 * The phone tab bar (spec v2 1.2): Home, Accounts, Transactions, Month and More, each at least 44 px tall (56 here),
 * a 20 px icon over an 11 px label. More opens the More sheet and carries the Review count.
 */
export function TabBar() {
  const { areas, review } = useNavigation()
  const pathname = usePathname()
  const current = activeArea(pathname)
  const tabs = phoneTabs(areas)
  const more = moreAreas(areas)
  const moreCurrent = (!!current && more.some((a) => a.key === current)) || ACCOUNT_PAGES.some((p) => pageCurrent(p.to, pathname))
  return (
    <nav
      aria-label="Main"
      data-shell="tabs"
      className="fixed inset-x-0 bottom-0 z-20 grid border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden"
      style={{ gridTemplateColumns: `repeat(${tabs.length + 1}, minmax(0, 1fr))` }}
    >
      {tabs.map((a) => {
        const on = a.key === current
        return (
          <Link key={a.key} to={a.to} aria-current={on ? 'page' : undefined} className={cn(TAB, on ? 'font-semibold text-primary' : 'text-muted-foreground')}>
            <a.icon aria-hidden className="size-5" />
            {a.label}
          </Link>
        )
      })}
      <MoreSheet areas={more} review={review} current={moreCurrent} />
    </nav>
  )
}

const SHEET_ROW =
  'flex min-h-13 items-center gap-3 rounded-xl px-3 text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring'

function SheetLink({ page, current: on, icon: Icon, badge, onPick }: { page: AreaPage | { to: string; label: string }; current: boolean; icon?: VisibleArea['icon']; badge?: { count: number; urgent: boolean }; onPick: () => void }) {
  return (
    <li className="relative">
      <Link
        to={page.to}
        onClick={onPick}
        aria-current={on ? 'page' : undefined}
        aria-label={badge && badge.count > 0 ? page.label + waiting(badge.count) : undefined}
        className={cn(SHEET_ROW, on ? 'bg-secondary font-semibold text-secondary-foreground' : 'hover:bg-muted')}
      >
        {Icon && (
          <span className="relative grid size-9 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground">
            <Icon aria-hidden className="size-5" />
          </span>
        )}
        <span className="min-w-0 flex-1">{page.label}</span>
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </Link>
      {badge && badge.count > 0 && (
        <span
          aria-hidden
          className={cn(
            'pointer-events-none absolute top-1/2 right-10 grid h-5 min-w-5 -translate-y-1/2 place-items-center rounded-full px-1.5 text-label font-bold text-surface tabular-nums',
            badge.urgent ? 'bg-status-overdue' : 'bg-status-upcoming',
          )}
        >
          {badge.count}
        </span>
      )}
    </li>
  )
}

/**
 * The More sheet (spec v2 1.2): a bottom sheet (Radix Dialog) with every area that is not a tab, the pages of
 * Organise and Settings, and the account pages. It traps focus, closes on Escape (focus back on More) and on choosing
 * a page (focus then goes to the new page's title).
 */
export function MoreSheet({ areas, review, current }: { areas: VisibleArea[]; review: { count: number; urgent: boolean }; current: boolean }) {
  const pathname = usePathname()
  // Open for one place only: navigating elsewhere closes it without an effect.
  const [openAt, setOpenAt] = useState<string | null>(null)
  const open = openAt === pathname
  const navigating = useRef(false)
  const pick = () => {
    navigating.current = true
    setOpenAt(null)
  }
  const single = areas.filter((a) => a.visiblePages.length === 1 || a.key === 'review')
  const grouped = areas.filter((a) => a.visiblePages.length > 1 && a.key !== 'review')
  return (
    <Dialog.Root open={open} onOpenChange={(o) => setOpenAt(o ? pathname : null)}>
      <div className="relative grid">
        <Dialog.Trigger aria-label={review.count > 0 ? 'More' + waiting(review.count) : undefined} className={cn(TAB, current ? 'font-semibold text-primary' : 'text-muted-foreground')}>
          <Menu aria-hidden className="size-5" />
          More
        </Dialog.Trigger>
        <ReviewBadge {...review} className="pointer-events-none top-1 left-1/2 ml-2" />
      </div>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-foreground/40" />
        <Dialog.Content
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            // After choosing a page, focus belongs to that page's title, not to More.
            if (navigating.current) {
              navigating.current = false
              e.preventDefault()
            }
          }}
          className="fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto rounded-t-[20px] border-t border-border bg-surface-raised px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-card focus:outline-none"
        >
          <div aria-hidden className="mx-auto mb-2 h-1 w-10 rounded-full bg-border" />
          <div className="flex items-center gap-2">
            <Dialog.Title className="flex-1 text-heading font-semibold">More</Dialog.Title>
            <Dialog.Close
              aria-label="Close"
              className="grid size-11 place-items-center rounded-xl text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <X aria-hidden className="size-5" />
            </Dialog.Close>
          </div>
          <nav aria-label="More" className="mt-2 space-y-4">
            {single.length > 0 && (
              <ul className="space-y-1">
                {single.map((a) => (
                  <SheetLink key={a.key} page={{ to: a.to, label: a.label }} current={a.active.test(clean(pathname))} icon={a.icon} badge={a.key === 'review' ? review : undefined} onPick={pick} />
                ))}
              </ul>
            )}
            {grouped.map((a) => (
              <SheetGroup key={a.key} label={a.label}>
                {a.visiblePages.map((p) => (
                  <SheetLink key={p.to} page={p} current={pageCurrent(p.to, pathname)} onPick={pick} />
                ))}
              </SheetGroup>
            ))}
            <SheetGroup label="Your account">
              {ACCOUNT_PAGES.map((p) => (
                <SheetLink key={p.to} page={p} current={pageCurrent(p.to, pathname)} onPick={pick} />
              ))}
            </SheetGroup>
          </nav>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function SheetGroup({ label, children }: { label: string; children: ReactNode }) {
  const id = `more-${label.replace(/\W+/g, '-').toLowerCase()}`
  return (
    <div>
      <h3 id={id} className="px-3 pb-1 text-label font-semibold tracking-wider text-muted-foreground uppercase">
        {label}
      </h3>
      <ul aria-labelledby={id} className="space-y-1">
        {children}
      </ul>
    </div>
  )
}

/**
 * The pages of the current area when it has more than one (Review, Organise, Settings) as a segmented row of links at
 * the top of the page, so each stays one step away on every screen size. Scrolls sideways on a phone; items never shrink.
 */
export function AreaNav() {
  const { areas } = useNavigation()
  const pathname = usePathname()
  const key = activeArea(pathname)
  const area = areas.find((a) => a.key === key)
  if (!area || area.visiblePages.length < 2) return null
  return (
    <nav aria-label={`${area.label} pages`} className="mb-4 -mx-1 overflow-x-auto px-1 pb-1">
      <ul className="inline-flex gap-1 rounded-xl border border-border bg-surface p-1 shadow-card">
        {area.visiblePages.map((p) => {
          const on = pageCurrent(p.to, pathname)
          return (
            <li key={p.to} className="shrink-0">
              <Link
                to={p.to}
                aria-current={on ? 'page' : undefined}
                className={cn(
                  'flex min-h-11 items-center rounded-lg px-3 text-sm whitespace-nowrap lg:min-h-8',
                  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                  on ? 'bg-secondary font-semibold text-secondary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                {p.label}
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

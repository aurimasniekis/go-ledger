import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import { Dialog } from 'radix-ui'
import { CalendarCheck, ChevronRight, Menu, X } from 'lucide-react'
import { useSessionEnd } from '@/lib/session-end'
import { cn } from '@/lib/utils'
import { useMe } from '@/lib/auth'
import { reviewCount, useAttention, type Attention } from '@/lib/attention'
import { SearchTrigger, openPalette } from './palette'
import { RemProbe, TabLabelViewer, useTabLabelViewer, type ViewerShown } from './tab-label-viewer'
import { ACCOUNT_PAGES, activeArea, moreAreas, phoneTabs, visibleAreas, type AreaPage, type VisibleArea } from './nav-model'

const clean = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p)

/** Whether a page of an area is the one shown: its own path or one under it. At most one page of an area is current. */
export function pageCurrent(to: string, pathname: string): boolean {
  const p = clean(pathname)
  // Settings › Purposes is its own page of the area, not a runtime settings group.
  if (to === '/admin/settings' && p === '/admin/settings/purposes') return false
  return p === to || (to !== '/' && p.startsWith(to + '/'))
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
  return { areas: visibleAreas(grants), review, attention: attention.data }
}

/**
 * The count on each Review page's segment (spec v2 6.5, C-UI-S2B-2), from the same members as the rail badge, so a
 * reader sees which page the badge's number is on: matches to review (the server's to_review: suggested or needing review,
 * each match once) on Payment matches, pending suggestions on Suggestions and open alerts on Alerts. Undefined when the
 * member is absent (no grant) or nothing waits.
 */
export function reviewPageCount(to: string, a: Attention | undefined, tab?: string): number | undefined {
  if (!a) return undefined
  let n: number | undefined
  if (to === '/matches' && a.matches) n = a.matches.to_review
  if (to === '/assistant') n = a.assistant_questions ?? undefined
  if (to === '/suggestions' && tab === 'alerts' && a.alerts_open !== null) n = a.alerts_open.reduce((s, x) => s + x.count, 0)
  else if (to === '/suggestions' && a.suggestions_pending !== null) n = a.suggestions_pending
  return n && n > 0 ? n : undefined
}

// The rail's badge is in rem and grows with the rail's labels; the tab bar's stays at 10 px with its 11 px labels.
const BADGE_SIZE = {
  rem: 'h-4 min-w-4 px-1 text-[0.625rem] leading-4',
  px: 'h-[16px] min-w-[16px] px-[4px] text-[10px] leading-[16px]',
}

function ReviewBadge({ count, urgent, size = 'px', className }: { count: number; urgent: boolean; size?: keyof typeof BADGE_SIZE; className?: string }) {
  if (count <= 0) return null
  return (
    <span
      aria-hidden
      data-tone={urgent ? 'overdue' : 'upcoming'}
      className={cn(
        'absolute grid place-items-center rounded-full font-bold text-surface tabular-nums ring-2 ring-surface',
        BADGE_SIZE[size],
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

// The rail is in rem (C-UI-TS-1): 5.5rem wide (88 px at 100 %), items 4.75rem, labels 0.6875rem (11 px), so its labels
// grow with the text size like every other text; at 200 % "Transactions" still fits on one line. The content beside it
// is offset in rem as well (app-shell.tsx).
const RAIL_ITEM =
  'relative flex w-[4.75rem] flex-col items-center gap-1 rounded-xl py-2 text-center text-[0.6875rem] leading-4 break-words focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'

/**
 * The desktop icon rail (spec v2 1.1, 2.3): a card 5.5rem (88 px) wide, 12 px from the edges, one item per area the
 * grants allow, Settings at its foot. The current area is filled with the primary colour and has aria-current="page".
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
        <ReviewBadge {...review} size="rem" className="pointer-events-none top-1 right-3" />
      </div>
    )
  }
  return (
    <nav
      aria-label="Main"
      data-shell="rail"
      className="fixed inset-y-3 left-3 z-20 hidden w-[5.5rem] flex-col items-center gap-0.5 overflow-y-auto rounded-card border border-border bg-surface py-4 shadow-card lg:flex"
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

// The tab-bar labels (and the Review badge on More) stay at 11 px (10 px) whatever the text size, line height included:
// five tabs share a 320 px phone, so a label at 200 % ("Transactions" is about 140 px) would run into its neighbours.
// A documented WCAG 1.4.4 exception for this bar only (C-UI-TS-1, docs/design-system.md, Type): page zoom still
// enlarges it, each tab's accessible name is its label, the current page's name is the scaled h1, and the More sheet
// carries every other destination at the full text size.
// Rounded and inset like the rail items, so the ring is never a square cut off by the screen edge (S2b visual review).
const TAB =
  'relative flex min-h-14 flex-col items-center justify-center gap-0.5 rounded-2xl py-1 text-[11px] leading-[16px] focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-ring'

// A tab held (touch, pen) while the label viewer shows takes the pressed fill; keyboard focus keeps its ring instead.
const TAB_HELD = 'bg-secondary text-secondary-foreground'
const held = (shown: ViewerShown, key: string) => shown?.via === 'touch' && shown.key === key

/**
 * For a text field reached with Tab the browser only brings the caret into view, so the rest of the field can stay under
 * the bar. This brings the whole field up, once the browser has done its part; the scroll padding in index.css says how
 * far. A press or a tap is left alone, and so is everything from lg up, where there is no bar, except on a page with the
 * unsaved bar (settings), which covers the foot of the page at every width.
 */
function useWholeFieldOnTab() {
  useEffect(() => {
    let tabbed = false
    const key = (e: KeyboardEvent) => (tabbed = e.key === 'Tab')
    const press = () => (tabbed = false)
    // Leaving the window forgets the Tab: coming back focuses the field again, and that must not scroll the page.
    const leave = () => (tabbed = false)
    const focus = ({ target }: FocusEvent) => {
      if (!tabbed || !(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return
      if (window.matchMedia?.('(width < 64rem)').matches || document.querySelector('[data-unsaved-bar]')) requestAnimationFrame(() => target.scrollIntoView({ block: 'nearest' }))
    }
    document.addEventListener('keydown', key, true)
    document.addEventListener('pointerdown', press, true)
    document.addEventListener('focusin', focus)
    window.addEventListener('blur', leave)
    return () => {
      document.removeEventListener('keydown', key, true)
      document.removeEventListener('pointerdown', press, true)
      document.removeEventListener('focusin', focus)
      window.removeEventListener('blur', leave)
    }
  }, [])
}

/**
 * The phone tab bar (spec v2 1.2): Home, Accounts, Transactions, Month and More, each at least 44 px tall (56 here),
 * a 20 px icon over an 11 px label. More opens the More sheet and carries the Review count. Above 100 % text, holding a
 * tab or keeping keyboard focus on it shows its label at the text size above the bar (tab-label-viewer.tsx).
 */
export function TabBar() {
  const { areas, review } = useNavigation()
  const pathname = usePathname()
  const current = activeArea(pathname)
  const tabs = phoneTabs(areas)
  const more = moreAreas(areas)
  const moreCurrent = (!!current && more.some((a) => a.key === current)) || ACCOUNT_PAGES.some((p) => pageCurrent(p.to, pathname))
  const viewer = useTabLabelViewer()
  useWholeFieldOnTab()
  return (
    <nav
      aria-label="Main"
      data-shell="tabs"
      data-label-viewer={viewer.enabled ? 'on' : undefined}
      {...viewer.navProps}
      className={cn(
        'fixed inset-x-0 bottom-0 z-20 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden',
        // While the viewer is on, a long press belongs to it: no scrolling from the bar, no text selection, no callout.
        viewer.enabled && 'touch-none select-none [-webkit-touch-callout:none] [&_[data-tab]]:[-webkit-touch-callout:none]',
      )}
    >
      <RemProbe probe={viewer.probe} />
      <TabLabelViewer shown={viewer.shown} tabs={[...tabs, { key: 'more', label: 'More', icon: Menu }]} current={moreCurrent ? 'more' : (current ?? undefined)} review={review} />
      {/* At most 480 px wide and centred, so on a tablet the five labels do not drift apart. */}
      <div className="mx-auto grid max-w-120" style={{ gridTemplateColumns: `repeat(${tabs.length + 1}, minmax(0, 1fr))` }}>
      {tabs.map((a) => {
        const on = a.key === current
        return (
          <Link key={a.key} to={a.to} data-tab={a.key} aria-current={on ? 'page' : undefined} className={cn(TAB, on ? 'font-semibold text-primary' : 'text-muted-foreground', held(viewer.shown, a.key) && TAB_HELD)}>
            <a.icon aria-hidden className="size-5" />
            {a.label}
          </Link>
        )
      })}
      <MoreSheet areas={more} review={review} current={moreCurrent} held={held(viewer.shown, 'more')} />
      </div>
    </nav>
  )
}

// The row's padding and gaps are 12 px (0.75rem) on any phone at 100 % text and never more than 3.75 % of the screen,
// so at 200 % text a 320 px phone keeps about 220 px for the label ("Commitments" on one line).
const SHEET_ROW =
  'flex min-h-13 items-center gap-[min(0.75rem,3.75vw)] rounded-xl px-[min(0.75rem,3.75vw)] text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring'

function SheetLink({ page, current: on, icon: Icon, badge, onPick }: { page: AreaPage | { to: string; label: string }; current: boolean; icon?: VisibleArea['icon']; badge?: { count: number; urgent: boolean }; onPick: (to: string) => void }) {
  return (
    <li className="relative">
      <Link
        to={page.to}
        onClick={() => onPick(page.to)}
        activeOptions={{ exact: true }}
        aria-current={on ? 'page' : undefined}
        aria-label={badge && badge.count > 0 ? page.label + waiting(badge.count) : undefined}
        className={cn(SHEET_ROW, on ? 'bg-secondary font-semibold text-secondary-foreground' : 'hover:bg-muted')}
      >
        {/* One row style throughout (S2b visual review): an area row carries its icon inline, like the group headings. */}
        {/* Below 17rem of sheet (a phone at 200 % text; a 320 px phone at 100 % has 18rem) the icon gives its room to the label. */}
        {Icon && <Icon aria-hidden className={cn('size-5 shrink-0 @max-[17rem]:hidden', on ? 'text-secondary-foreground' : 'text-muted-foreground')} />}
        {/* The label wraps (200 % text); the count sits in the row's flow before the chevron, so it never covers either. */}
        <span className="min-w-0 flex-1 py-1 break-words">{page.label}</span>
        {badge && badge.count > 0 && (
          <span
            aria-hidden
            className={cn(
              'grid h-5 min-w-5 shrink-0 place-items-center rounded-full px-1.5 text-label font-bold text-surface tabular-nums',
              badge.urgent ? 'bg-status-overdue' : 'bg-status-upcoming',
            )}
          >
            {badge.count}
          </span>
        )}
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </Link>
    </li>
  )
}

/**
 * The More sheet (spec v2 1.2): a bottom sheet (Radix Dialog) with every area that is not a tab, the pages of
 * Organise and Settings, and the account pages. It traps focus, closes on Escape (focus back on More) and on choosing
 * a page (focus then goes to the new page's title; choosing the page already shown returns it to More).
 */
export function MoreSheet({ areas, review, current, held = false }: { areas: VisibleArea[]; review: { count: number; urgent: boolean }; current: boolean; held?: boolean }) {
  const pathname = usePathname()
  // Open for one place only: navigating elsewhere closes it without an effect.
  const [openAt, setOpenAt] = useState<string | null>(null)
  // A session that ends closes the sheet: it has no place for the notice and would lie over it (lib/session-end).
  const { over } = useSessionEnd()
  if (over && openAt !== null) setOpenAt(null)
  const open = !over && openAt === pathname
  const navigating = useRef(false)
  const finding = useRef(false)
  const pick = (to: string) => {
    // Only a real navigation hands focus to the new page's h1; the same page would leave it on <body> (S2b code review).
    navigating.current = clean(to) !== clean(pathname)
    setOpenAt(null)
  }
  const single = areas.filter((a) => a.visiblePages.length === 1 || a.key === 'review')
  const grouped = areas.filter((a) => a.visiblePages.length > 1 && a.key !== 'review')
  return (
    <Dialog.Root open={open} onOpenChange={(o) => setOpenAt(o ? pathname : null)}>
      <div className="relative grid">
        <Dialog.Trigger data-tab="more" aria-label={review.count > 0 ? 'More' + waiting(review.count) : undefined} className={cn(TAB, current ? 'font-semibold text-primary' : 'text-muted-foreground', held && TAB_HELD)}>
          <Menu aria-hidden className="size-5" />
          More
        </Dialog.Trigger>
        <ReviewBadge {...review} className="pointer-events-none top-[4px] left-1/2 ml-[8px]" />
      </div>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-scrim/40" />
        <Dialog.Content
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            // After choosing a page, focus belongs to that page's title, not to More.
            if (navigating.current) {
              navigating.current = false
              e.preventDefault()
            }
            // The palette opens once More has the focus again, so that closing it leads back there.
            if (finding.current) {
              finding.current = false
              setTimeout(openPalette)
            }
          }}
          className="fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto rounded-t-[20px] border-t border-border bg-surface-raised px-[min(1rem,5vw)] pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-card focus:outline-none"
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
          <SearchTrigger
            inSheet
            className="mt-1 h-auto min-h-11 w-full py-2 xl:w-full"
            onClick={() => {
              finding.current = true
              setOpenAt(null)
            }}
          />
          <nav aria-label="More" className="mt-3 space-y-4 @container">
            {single.length > 0 && (
              <ul className="space-y-1">
                {single.map((a) => (
                  <SheetLink key={a.key} page={{ to: a.to, label: a.label }} current={a.active.test(clean(pathname))} icon={a.icon} badge={a.key === 'review' ? review : undefined} onPick={pick} />
                ))}
              </ul>
            )}
            {grouped.map((a) => (
              <SheetGroup key={a.key} label={a.label} icon={a.icon}>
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

function SheetGroup({ label, icon: Icon, children }: { label: string; icon?: VisibleArea['icon']; children: ReactNode }) {
  const id = `more-${label.replace(/\W+/g, '-').toLowerCase()}`
  return (
    <div>
      <h3 id={id} className="flex items-center gap-2 px-[min(0.75rem,3.75vw)] pb-1 text-label font-semibold tracking-wider text-muted-foreground uppercase">
        {Icon && <Icon aria-hidden className="size-4" />}
        {label}
      </h3>
      <ul aria-labelledby={id} className="space-y-1">
        {children}
      </ul>
    </div>
  )
}

/**
 * The pages of the current area when it has more than one (Review, Organise, Settings) as a segmented row of links under
 * the page title (C-UI-S2B-2: the shell puts it in the page's AfterTitle slot), so each stays one step away on every
 * screen size. Review's segments carry their counts. On a phone the row scrolls sideways, items never shrink, the
 * current one is scrolled into view and a fade at the edge shows there is more.
 */
export function AreaNav() {
  const { areas, attention } = useNavigation()
  const pathname = usePathname()
  const tab = useRouterState({ select: (s): string => String((s.location.search as Record<string, unknown>).tab ?? '') })
  const key = activeArea(pathname)
  const area = areas.find((a) => a.key === key)
  const scroller = useRef<HTMLElement>(null)
  const [more, setMore] = useState(false)
  const pages = area && area.visiblePages.length > 1 ? area.visiblePages : null
  const pageKey = pages?.map((p) => p.to).join(' ')
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const update = () => setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 1)
    const current = el.querySelector<HTMLElement>('[aria-current="page"]')
    if (current && el.scrollWidth > el.clientWidth) el.scrollLeft = Math.max(0, current.offsetLeft - (el.clientWidth - current.offsetWidth) / 2)
    update()
    el.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      el.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [pathname, pageKey])
  if (!area || !pages) return null
  return (
    <nav
      ref={scroller}
      aria-label={`${area.label} pages`}
      data-overflow={more ? 'more' : undefined}
      className="relative -mx-1 max-w-[calc(100%+0.5rem)] overflow-x-auto px-1 pb-1 data-[overflow=more]:[mask-image:linear-gradient(to_right,black_calc(100%-2.5rem),transparent)]"
    >
      <ul className="inline-flex gap-1 rounded-xl border border-border bg-surface p-1 shadow-card">
        {pages.map((p) => {
          // A page that is a tab of another page's route is current only on its tab, and that route's own page only off it.
          const tabbed = pages.some((o) => o.search && o.to === p.to && o.search.tab === tab)
          const on = pageCurrent(p.to, pathname) && (p.search ? p.search.tab === tab : !tabbed)
          const count = area.key === 'review' ? reviewPageCount(p.to, attention, p.search?.tab) : undefined
          return (
            <li key={p.to + (p.search ? '?tab=' + p.search.tab : '')} className="shrink-0">
              <Link
                to={p.to}
                search={(p.search ?? {}) as never}
                // The router marks a link current on a path prefix too, so Purposes would have two current pages: ours decides.
                activeOptions={{ exact: true }}
                aria-current={on ? 'page' : undefined}
                className={cn(
                  // Tighter below sm, so a three-page row (Review) fits a 390 px phone without scrolling.
                  'flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm whitespace-nowrap sm:gap-1.5 sm:px-3 lg:min-h-8',
                  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                  on ? 'bg-secondary font-semibold text-secondary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                {p.label}
                {/* The count is part of the visible label, so the name reads "Payment matches 3 waiting" (WCAG 2.5.3). */}
                {count !== undefined && (
                  <>
                    {' '}
                    <span className="text-small font-semibold tabular-nums opacity-80">{count > 99 ? '99+' : count}</span>
                    {' '}
                    <span className="sr-only">waiting</span>
                  </>
                )}
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

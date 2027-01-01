import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useAnnounce } from '@/components/announcer'
import { Button } from '@/components/ui/button'
import { useOnline } from '@/lib/connection'
import { DESKTOP } from '@/lib/media'
import { cn } from '@/lib/utils'

/** How far below the screen the end of a list counts as near. */
export const NEAR = '0px 0px 400px 0px'

/** The box that scrolls a sheet (components/sheet.tsx): its body from lg, the whole sheet below. For `root`. */
export const sheetBox = (end: Element) => end.closest(window.matchMedia?.(DESKTOP).matches ? '[data-sheet-body]' : '[data-sheet]')

/** The server's default page (ADR-0011): more rows than this means the list has been paged. */
const PAGE = 50

export interface PagedQuery {
  hasNextPage: boolean
  isFetching: boolean
  isFetchingNextPage: boolean
  isError: boolean
  isFetchNextPageError: boolean
  dataUpdatedAt: number
  fetchNextPage: () => unknown
}

const onVisibility = (cb: () => void) => {
  document.addEventListener('visibilitychange', cb)
  return () => document.removeEventListener('visibilitychange', cb)
}

/**
 * Whether the keyboard focus is on something below the end of the list. More rows would push it down, off the screen, so
 * nothing loads by itself while it is there: this keeps what follows a long list within reach of the keyboard.
 */
function focusIsBelow(end: Element) {
  const at = document.activeElement
  if (!at || at === document.body || end.contains(at) || at.closest('main') !== end.closest('main')) return false
  if (!(end.compareDocumentPosition(at) & Node.DOCUMENT_POSITION_FOLLOWING)) return false
  // A panel beside the list comes later in the page but is not below it.
  return at.getBoundingClientRect().top >= end.getBoundingClientRect().bottom && at.getBoundingClientRect().height > 0
}

/** Where each history entry's list was when a link was followed from it. Forgotten with the page. */
const places = new Map<string, number>()
const entry = () => (window.history.state as { __TSR_key?: string } | null)?.__TSR_key

/**
 * Back from a page that was opened from the list returns to the same place: the router puts a page at its top, so the
 * place is noted when a link is followed and applied once when the list is drawn again on the same history entry. The
 * history itself is not written to: the router would take that for a navigation and scroll to the top.
 */
function usePlaceOnBack() {
  useLayoutEffect(() => {
    const at = entry()
    const y = at === undefined ? undefined : places.get(at)
    if (at !== undefined && y !== undefined) {
      // After the router's own scroll to the top. Forgotten only then: an effect run twice still applies it.
      requestAnimationFrame(() => {
        places.delete(at)
        window.scrollTo(0, y)
      })
    }
    const follow = (e: MouseEvent) => {
      const key = entry()
      const link = e.target instanceof Element ? e.target.closest('a[href]') : null
      // Opened in another tab or window, this page is not left: there is no place to come back to.
      if (key !== undefined && link && !link.getAttribute('target') && !(e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)) places.set(key, window.scrollY)
    }
    document.addEventListener('click', follow, true)
    return () => document.removeEventListener('click', follow, true)
  }, [])
}

/**
 * The end of a cursor-paged list (ADR-0083, point 9): the next page loads by itself when this comes near the screen, also when the
 * first page does not fill it. One page at a time, and never while the list is loading, the page is hidden, the browser is
 * offline or a load has failed: after a failure only "Try again" asks again. It moves no focus while loading, and it says
 * "loading" to a screen reader once, not for every page.
 *
 * Give it a `key` when the same place shows another list (a filter), so that an old failure is not carried over.
 */
export function MoreRows({
  query,
  noun,
  loaded,
  count,
  onRetry,
  root,
  className,
}: {
  query: PagedQuery
  /** What the rows are, in the plural: "transactions". */
  noun: string
  /** How many rows are on the page. */
  loaded: number
  /** How many are shown, said in every state; it then also says where the list ends. */
  count?: ReactNode
  /** Called before "Try again" asks, for a list that moves the focus to the first new row. */
  onRetry?: () => void
  /** The box that scrolls, when it is not the page (a sheet). Give a function that does not change between renders. */
  root?: (end: Element) => Element | null
  className?: string
}) {
  const { hasNextPage, isFetching, isFetchingNextPage, isError, isFetchNextPageError, dataUpdatedAt, fetchNextPage } = query
  const announce = useAnnounce()
  const online = useOnline()
  const visible = useSyncExternalStore(onVisibility, () => document.visibilityState !== 'hidden')
  const end = useRef<HTMLDivElement>(null)
  const retry = useRef<HTMLButtonElement>(null)
  const said = useRef(false)
  usePlaceOnBack()

  // A failure is remembered until "Try again" has worked: a later read of the list (the window comes back, a poll)
  // clears the query's error, and must not start loading again by itself.
  const [failed, setFailed] = useState(isFetchNextPageError)
  if (isFetchNextPageError && !failed) setFailed(true)
  // Whether this list has had a further page: only then is its end worth saying.
  const [paged, setPaged] = useState(hasNextPage || loaded > PAGE)
  if (hasNextPage && !paged) setPaged(true)

  const auto = hasNextPage && !failed && !isFetching && !isError && online && visible
  useEffect(() => {
    const el = end.current
    // A browser without it keeps the button below.
    if (!auto || !el || typeof IntersectionObserver === 'undefined') return
    let asked = false
    const watch = new IntersectionObserver(
      (seen) => {
        if (asked || !seen.some((s) => s.isIntersecting) || focusIsBelow(el)) return
        asked = true
        watch.disconnect()
        if (!said.current) announce(`Loading more ${noun}…`)
        said.current = true
        void fetchNextPage()
      },
      { root: root?.(el), rootMargin: NEAR },
    )
    watch.observe(el)
    // The focus left what is below the list: look again.
    const again = () => {
      if (asked) return
      watch.unobserve(el)
      watch.observe(el)
    }
    document.addEventListener('focusin', again)
    return () => {
      document.removeEventListener('focusin', again)
      watch.disconnect()
    }
    // `loaded` and `dataUpdatedAt`: a new observer after every page looks at where the end is now.
  }, [auto, loaded, dataUpdatedAt, fetchNextPage, announce, noun, root])

  useEffect(() => {
    if (hasNextPage || !said.current) return
    said.current = false
    announce(`All ${noun} are loaded.`)
  }, [hasNextPage, announce, noun])

  const ask = async () => {
    if (isFetching) return
    onRetry?.()
    const answer = (await fetchNextPage()) as { isError?: boolean } | undefined
    if (answer?.isError) return
    // The button goes away with the failure: the focus that is on it stays at the end of the list.
    if (document.activeElement === retry.current) end.current?.focus({ preventScroll: true })
    setFailed(false)
  }
  const button = failed || typeof IntersectionObserver === 'undefined'
  let line: ReactNode = null
  if (!hasNextPage) line = count === undefined && paged && loaded > 0 ? `All ${noun} are shown.` : null
  // The sentence stays while "Try again" asks: a shorter row at the foot of the page would move what is being read.
  else if (failed) line = <span role="alert">Could not load more {noun}. The ones above are unchanged.</span>
  else if (isFetchingNextPage) line = `Loading more ${noun}…`
  else if (!online) line = `You are offline. More ${noun} load when the connection is back.`
  else if (isError) line = `More ${noun} wait until the list can be read again.`

  return (
    // No scroll anchor: anchored to this line, the browser would follow it down as rows arrive above it.
    <div ref={end} tabIndex={-1} data-more-rows className={cn('flex min-h-9 flex-wrap items-center gap-x-3 gap-y-2 rounded-sm text-small text-muted-foreground [overflow-anchor:none] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring', !count && !line && !hasNextPage && 'hidden', className)}>
      {count !== undefined && <span>{count}</span>}
      {line && <span className="min-w-0">{line}</span>}
      {hasNextPage && button && (
        <Button ref={retry} variant="outline" size="sm" className="h-auto whitespace-normal text-foreground" aria-disabled={isFetching || undefined} onClick={() => void ask()}>
          {isFetchingNextPage ? 'Loading…' : failed ? 'Try again' : 'Load more'}
        </Button>
      )}
    </div>
  )
}

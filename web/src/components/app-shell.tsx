import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Outlet, useNavigate, useRouterState, useSearch } from '@tanstack/react-router'
import { useQueryClient, type Query } from '@tanstack/react-query'
import { WifiOff } from 'lucide-react'
import { RuleEditorHost } from '@/features/sorting/rule-editor-host'
import { AnnouncerProvider, useAnnounce } from '@/components/announcer'
import { ToastProvider } from '@/components/toast'
import { MeUnreadLine, MeUnreadProvider } from '@/components/me-unread'
import { DisconnectedState } from '@/components/state-panels'
import { OfflineSaid, isNetworkError, useOnline } from '@/lib/connection'
import { cn } from '@/lib/utils'
import { oidcErrorMessage } from '@/lib/oidc'
import { useMe, useSession } from '@/lib/auth'
import { ReportingZoneContext } from '@/lib/reporting-zone'
import { Button } from '@/components/ui/button'
import { FormError } from '@/components/form-error'
import { SteadyLabel } from '@/components/steady-label'
import { AreaNav, Rail, TabBar } from '@/components/shell/navigation'
import { CommandHost, SearchTrigger } from '@/components/shell/palette'
import { AccountMenu, GhostNote, GhostToggle, ThemeToggle } from '@/components/shell/top-bar'
import { FreshnessPill } from '@/components/shell/freshness-pill'
import { SLOT_ON_DESKTOP, ShellSlotsContext, type ShellSlots } from '@/components/shell/header-slots'
import { SignedOutHeader } from '@/components/signed-out'
import { useBarRoom, type BarRoom } from '@/components/shell/bar-room'
import { HiddenFieldNote } from '@/components/amount-input'
import { MoneyScope } from '@/components/money'
import { setIconsOn } from '@/lib/icons'
import { documentTitle } from '@/components/shell/nav-model'
import { isSignInPath } from '@/lib/way-back'

/**
 * The app shell (spec v2 3, ADR-0091): the icon rail on desktop, the tab bar and More sheet on phones, and the top bar
 * (search, FreshnessPill, theme, avatar) beside the page title on every page (C-UI-S2B-2). Under the title, in the
 * page's AfterTitle slot, go the compact pill on a phone and the area's pages row. Nobody signed out sees navigation (the links
 * would only bounce back to sign-in): the sign-in page gets the brand, the Ghost mode and theme toggles only. It also holds the
 * live-region announcer, the toasts, the reporting time zone, the document title, focus on the new page's h1, and the
 * offline states, which keep the last data on screen.
 */
export function AppShell() {
  const session = useSession()
  const me = useMe()
  const signedIn = !!session.data
  const navigable = signedIn && !session.data?.two_factor.enrollment_required
  const zone = me.data?.reporting?.timezone || 'UTC'
  // Nothing is asked of the icon service before /me says that icons are on (ADR-0121).
  const icons = me.data?.appearance?.icons ?? false
  useEffect(() => setIconsOn(icons), [icons])
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const slots = useMemo<ShellSlots>(
    () => ({
      register: (el) => {
        setSlot(el)
        return () => setSlot((cur) => (cur === el ? null : cur))
      },
    }),
    [],
  )
  const [column, setColumn] = useState<HTMLElement | null>(null)
  const room = useBarRoom(column)
  usePageTitleAndFocus(signedIn)
  const { said, trying, retry } = useOfflineMissing(navigable)
  return (
    <AnnouncerProvider>
      <ReportingZoneContext.Provider value={zone}>
        <ShellSlotsContext.Provider value={navigable ? slots : null}>
          <ToastProvider>
            <MeUnreadProvider me={me}>
              <div className="min-h-screen">
                <a
                  href="#main"
                  className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-xl focus:bg-surface focus:px-3 focus:py-2 focus:shadow-card"
                >
                  Skip to content
                </a>
                {navigable && <Rail />}
                <div className={navigable ? 'lg:pr-3 lg:pl-[6.75rem]' : undefined}>
                  <div ref={setColumn} className={navigable ? 'mx-auto max-w-[1320px] has-[[data-page=wide]]:max-w-[1760px] px-4 pt-4 pb-24 lg:px-4 lg:pt-5 lg:pb-8' : 'mx-auto max-w-[1320px] px-4 pt-4 pb-8 lg:pt-5'}>
                    <GhostNote always={room !== 'words'} />
                    <HiddenFieldNote />
                    {signedIn ? <TopBar navigable={navigable} room={room} /> : <SignedOutHeader />}
                    {/* Signed out, the sign-in card says these itself. */}
                    {signedIn && <OfflineBanner said={said} />}
                    {signedIn && <OidcOutcome />}
                    <main id="main" tabIndex={-1} className="focus:outline-none">
                      {said && <OfflineUnavailable trying={trying} retry={retry} />}
                      {navigable && !slot && (
                        // At least 12rem wide (or the column): beside the floated avatar on a page without a title above it (a
                        // transaction at 200 % text), the slot moves under the avatar instead of squeezing the pill.
                        <div data-shell-after-title className={cn('mb-4 flex min-w-[min(12rem,100%)] flex-col items-start gap-3 empty:hidden', SLOT_ON_DESKTOP)}>
                          <UnderTitle />
                        </div>
                      )}
                      {/* The page's money figures keep their order (hero, tile, stat) at any text size: see MoneyScope. */}
                      <OfflineSaid value={said}>
                        <MoneyScope>
                          <Outlet />
                        </MoneyScope>
                      </OfflineSaid>
                    </main>
                    {navigable && slot && createPortal(<UnderTitle />, slot)}
                  </div>
                </div>
                {navigable && <TabBar />}
                {navigable && <CommandHost />}
                {navigable && <RuleEditorHost />}
              </div>
            </MeUnreadProvider>
          </ToastProvider>
        </ShellSlotsContext.Provider>
      </ReportingZoneContext.Provider>
    </AnnouncerProvider>
  )
}

/**
 * The top bar (spec v2 3.1, C-UI-S2B-2), the same on every page and never a row of its own: it floats at the top right
 * of the content column, so the page's h1 and description sit on its left. On desktop it holds the search field, the
 * FreshnessPill, the Ghost mode and theme toggles and the avatar; on a phone only the avatar, to the right of the h1 (3.2). It is never
 * wider than the column (long pill at 200 % text): the search field gives up its width first, then the pill wraps.
 * Ghost mode's button gives way before the pill has to (shell/bar-room.ts).
 */
function TopBar({ navigable, room }: { navigable: boolean; room: BarRoom }) {
  return (
    <header data-shell-topbar className="float-right mb-2 ml-3 flex max-w-full items-center gap-2 lg:ml-6">
      {navigable && <SearchTrigger className="min-w-11 shrink-[100000] max-lg:hidden" />}
      {navigable && <FreshnessPill className="max-w-96 min-w-0 max-lg:hidden" />}
      <GhostToggle words={room === 'words'} className={cn('max-lg:hidden', room === 'none' && 'hidden')} />
      <ThemeToggle className="max-lg:hidden" />
      <AccountMenu />
    </header>
  )
}

/** What the shell puts under the page title: the compact pill (phones only) and the area's pages row. */
function UnderTitle() {
  return (
    <>
      <FreshnessPill compact className="lg:hidden" />
      <AreaNav />
      <MeUnreadLine />
    </>
  )
}

/**
 * Every route sets a unique "<Page> - Ledger" title, and after a navigation focus moves to the new page's h1 (spec v2 8,
 * S2b), so a screen reader starts at the new page. A first load keeps the browser's focus. A page that has already put
 * focus inside itself, or an open dialog, keeps it. A query-only change (filters, the month) is not a navigation.
 * Until there is a session the title is only "Ledger", so it does not tell a known address from an unknown one.
 */
function usePageTitleAndFocus(signedIn: boolean) {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  useEffect(() => {
    document.title = signedIn || isSignInPath(pathname) ? documentTitle(pathname) : 'Ledger'
  }, [pathname, signedIn])
  // Focus waits for the new page to be rendered (the resolved location), not just for the address to change.
  // The first resolved page (after any redirect, such as "/" to the month) is the initial load: focus stays put.
  const shown = useRouterState({ select: (s) => s.resolvedLocation?.pathname })
  const first = useRef(true)
  useEffect(() => {
    if (!shown) return
    if (first.current) {
      first.current = false
      return
    }
    const main = document.getElementById('main')
    if (!main) return
    let obs: MutationObserver | undefined
    // Where focus was once the navigation was over: anywhere else later, the person has put it there.
    let before: Element | null = null
    const tryFocus = () => {
      const h1 = main.querySelector('h1')
      // The heading over a page that is still loading stands in for the one to come: wait until the page has settled
      // (loaded, failed or not found), so that one heading is focused and announced.
      if (!h1 || h1.hasAttribute('data-heading-pending')) return false
      const active = document.activeElement
      // Focus the page put inside itself stays; focus on the shell's own links under the title (the area's pages row,
      // the pill) does not count: they persist across pages, so the new page's h1 takes it (S2b code review).
      if (active && active !== main && main.contains(active) && !active.closest('[data-shell-after-title], [data-settings-list]')) return true
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return true
      if (active !== before && active !== document.body) return true
      if (!h1.hasAttribute('tabindex')) {
        h1.setAttribute('tabindex', '-1')
        h1.setAttribute('data-route-focus', '')
      }
      // Focus without scrolling. On a real navigation the router has already taken the page to the top. On Back, the page has
      // restored its own position (the phone's feed), and the heading may be off screen: focusing it must not move that position.
      h1.focus({ preventScroll: true })
      return true
    }
    // A key, a press or a scroll while the page loads: the person has moved on, and focus is not taken from them.
    const INPUT = ['keydown', 'pointerdown', 'wheel'] as const
    const stop = () => {
      obs?.disconnect()
      for (const type of INPUT) document.removeEventListener(type, stop, true)
    }
    // After the frame, so a closing sheet or menu has given focus back first.
    const frame = requestAnimationFrame(() => {
      before = document.activeElement
      if (tryFocus()) return
      obs = new MutationObserver(() => {
        if (tryFocus()) stop()
      })
      obs.observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-heading-pending'] })
      for (const type of INPUT) document.addEventListener(type, stop, true)
    })
    return () => {
      cancelAnimationFrame(frame)
      stop()
    }
  }, [shown])
}

/**
 * The outcome of a provider round trip (re-authentication, link, sign-in error) on whatever page the
 * user lands on (ADR-0033). Sign-in and Account security already show their own errors, and the
 * security page its own link confirmation, so those are left to them. A confirmed identity does not
 * mean the action that needed it ran: the message says so.
 */
function OidcOutcome() {
  const search = useSearch({ strict: false }) as { oidc?: unknown; oidc_error?: unknown }
  const path = useRouterState({ select: (s) => s.location.pathname })
  const navigate = useNavigate()
  const own = isSignInPath(path) || path === '/account/security'
  const error = typeof search.oidc_error === 'string' && !own ? oidcErrorMessage(search.oidc_error) : null
  const reauthed = search.oidc === 'reauthenticated'
  if (!error && !reauthed) return null
  const dismiss = () =>
    void navigate({ to: '.', search: ((prev: Record<string, unknown>) => ({ ...prev, oidc: undefined, oidc_error: undefined })) as never, replace: true })
  return (
    <div className="clear-both mb-4 flex flex-wrap items-start gap-2">
      <div className="min-w-0 flex-1">
        {error ? (
          <FormError message={error} />
        ) : (
          <p role="status" className="rounded-xl border border-border bg-surface p-3 text-sm">
            Your identity was confirmed with the identity provider. The action that needed it has not been repeated yet; run it again.
          </p>
        )}
      </div>
      <Button type="button" variant="outline" onClick={dismiss}>
        Dismiss
      </Button>
    </div>
  )
}

/** Shown while the browser reports no network. Screens keep showing what they last loaded, labelled with its age. */
function OfflineBanner({ said }: { said: boolean }) {
  const online = useOnline()
  const announce = useAnnounce()
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    announce(online ? 'Connection restored.' : 'You are offline. Changes cannot be saved until the connection is back.', online ? 'polite' : 'assertive')
  }, [online, announce])
  if (online || said) return null
  return (
    <div className="clear-both mb-4">
      <DisconnectedState what="the network">
        You are offline. Pages keep the data they last loaded, with its age; nothing can be saved until the connection is back.
      </DisconnectedState>
    </div>
  )
}

/**
 * Whether something of a page opened while offline has nothing to show (spec v2 8, S2b): the browser reports no network and
 * a request of the page really failed to reach the server (ADR-0116). One box then says it for the banner and for every
 * part of the page. It loads by itself when the network returns, or with "Try again": Ledger may answer on this machine
 * while the browser reports no network.
 */
function useOfflineMissing(navigable: boolean) {
  const online = useOnline()
  const qc = useQueryClient()
  const path = useRouterState({ select: (s) => s.location.pathname })
  const cache = qc.getQueryCache()
  const subscribe = useCallback((fn: () => void) => cache.subscribe(fn), [cache])
  const failed = useSyncExternalStore(subscribe, () => cache.getAll().some((q) => q.getObserversCount() > 0 && neverLoaded(q)))
  // The query library only notices a return of a network it saw go: a page opened without one is loaded again here.
  useEffect(() => {
    if (online) void qc.refetchQueries({ type: 'active', predicate: neverLoaded }, { cancelRefetch: false })
  }, [online, qc])
  // The page a try runs for: a query that is asked again has no error meanwhile, and the box would go and come back.
  const [tryingFor, setTryingFor] = useState<string>()
  const trying = tryingFor === path
  const retry = () => {
    if (trying) return
    setTryingFor(path)
    void qc.refetchQueries({ type: 'active', predicate: neverLoaded }).finally(() => setTryingFor((p) => (p === path ? undefined : p)))
  }
  return { said: navigable && !online && (failed || trying), trying, retry }
}
const neverLoaded = (q: Query) => q.state.data === undefined && isNetworkError(q.state.error)

function OfflineUnavailable({ trying, retry }: { trying: boolean; retry: () => void }) {
  return (
    <section aria-labelledby="offline-unavailable" role="status" className="clear-both mb-4 flex items-start gap-3 rounded-card border border-border bg-surface p-4 shadow-card">
      <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
        <WifiOff className="size-5" />
      </span>
      <div className="min-w-0">
        <h2 id="offline-unavailable" className="text-heading font-semibold">
          Not available offline
        </h2>
        <p className="mt-0.5 text-small text-muted-foreground">
          Ledger could not be reached. What is missing here was not loaded before; it loads by itself when the network returns. Nothing can be saved until then.
        </p>
        <Button type="button" variant="outline" size="sm" className="mt-3 aria-disabled:*:opacity-50" aria-disabled={trying || undefined} onClick={retry}>
          <SteadyLabel now={trying ? 'Trying again…' : 'Try again'} others={['Try again', 'Trying again…']} />
        </Button>
      </div>
    </section>
  )
}

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Link, Outlet, useNavigate, useRouterState, useSearch } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { CalendarCheck, WifiOff } from 'lucide-react'
import { AnnouncerProvider, useAnnounce } from '@/components/announcer'
import { ToastProvider } from '@/components/toast'
import { DisconnectedState } from '@/components/state-panels'
import { useOnline } from '@/lib/connection'
import { oidcErrorMessage } from '@/lib/oidc'
import { useMe, useSession } from '@/lib/auth'
import { ReportingZoneContext } from '@/lib/reporting-zone'
import { Button } from '@/components/ui/button'
import { FormError } from '@/components/form-error'
import { AreaNav, Rail, TabBar } from '@/components/shell/navigation'
import { AccountMenu, SearchPlaceholder, ThemeToggle } from '@/components/shell/top-bar'
import { FreshnessPill } from '@/components/shell/freshness-pill'
import { HeaderSlotsContext, type HeaderSlots } from '@/components/shell/header-slots'
import { documentTitle } from '@/components/shell/nav-model'

/**
 * The app shell (spec v2 3, ADR-0091): the icon rail on desktop, the tab bar and More sheet on phones, and the top-bar
 * tools (search, FreshnessPill, theme, avatar) on the page title's row. Nobody signed out sees navigation (the links
 * would only bounce back to sign-in): the sign-in page gets the brand and the theme toggle only. It also holds the
 * live-region announcer, the toasts, the reporting time zone, the document title, focus on the new page's h1, and the
 * offline states, which keep the last data on screen.
 */
export function AppShell() {
  const session = useSession()
  const me = useMe()
  const signedIn = !!session.data
  const navigable = signedIn && !session.data?.two_factor.enrollment_required
  const zone = me.data?.reporting?.timezone || 'UTC'
  const [tools, setTools] = useState<HTMLElement | null>(null)
  const [pill, setPill] = useState<HTMLElement | null>(null)
  const slots = useMemo<HeaderSlots>(() => ({ setTools, setPill }), [])
  usePageTitleAndFocus()
  return (
    <AnnouncerProvider>
      <ReportingZoneContext.Provider value={zone}>
        <HeaderSlotsContext.Provider value={signedIn ? slots : null}>
          <ToastProvider>
            <div className="min-h-screen">
              <a
                href="#main"
                className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-xl focus:bg-surface focus:px-3 focus:py-2 focus:shadow-card"
              >
                Skip to content
              </a>
              {navigable && <Rail />}
              <div className={navigable ? 'lg:pr-3 lg:pl-[108px]' : undefined}>
                <div className={navigable ? 'mx-auto max-w-[1320px] px-4 pt-4 pb-24 lg:px-4 lg:pt-5 lg:pb-8' : 'mx-auto max-w-5xl px-4 pt-4 pb-8'}>
                  {signedIn ? <SignedInTools navigable={navigable} tools={tools} pill={pill} /> : <SignedOutHeader />}
                  <OfflineBanner />
                  <OidcOutcome />
                  <main id="main" tabIndex={-1} className="focus:outline-none">
                    {navigable && <OfflineUnavailable />}
                    {navigable && <AreaNav />}
                    <Outlet />
                  </main>
                </div>
              </div>
              {navigable && <TabBar />}
            </div>
          </ToastProvider>
        </HeaderSlotsContext.Provider>
      </ReportingZoneContext.Provider>
    </AnnouncerProvider>
  )
}

function SignedOutHeader() {
  return (
    <header className="mb-6 flex flex-wrap items-center gap-3">
      <Link to="/" className="flex min-h-11 items-center gap-2 rounded-xl font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        <span aria-hidden className="grid size-9 place-items-center rounded-xl bg-primary text-primary-foreground">
          <CalendarCheck className="size-5" />
        </span>
        Ledger
      </Link>
      <ThemeToggle className="ml-auto" />
    </header>
  )
}

/**
 * The top-bar tools. A page with a PageHeader gives the shell two slots (header-slots.tsx) and the tools go there, on the
 * title's row as in spec v2 3.1 and 3.2; any other page gets them in a row of their own above it.
 */
function SignedInTools({ navigable, tools, pill }: { navigable: boolean; tools: HTMLElement | null; pill: HTMLElement | null }) {
  const desktop = (
    <>
      {navigable && <SearchPlaceholder className="max-lg:hidden" />}
      {navigable && <FreshnessPill className="max-lg:hidden" />}
      <ThemeToggle className="max-lg:hidden" />
      <AccountMenu />
    </>
  )
  const compact = navigable ? <FreshnessPill compact className="lg:hidden" /> : null
  if (tools) {
    return (
      <>
        {createPortal(desktop, tools)}
        {pill && compact && createPortal(compact, pill)}
      </>
    )
  }
  return (
    <header className="mb-4 flex flex-wrap items-center justify-end gap-2" data-shell-tools>
      {compact && <div className="mr-auto min-w-0 lg:hidden">{compact}</div>}
      {desktop}
    </header>
  )
}

/**
 * Every route sets a unique "<Page> - Ledger" title, and after a navigation focus moves to the new page's h1 (spec v2 8,
 * S2b), so a screen reader starts at the new page. A first load keeps the browser's focus. A page that has already put
 * focus inside itself, or an open dialog, keeps it. A query-only change (filters, the month) is not a navigation.
 */
function usePageTitleAndFocus() {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const notFound = useRouterState({ select: (s) => s.matches.some((m) => m.status === 'notFound') || s.matches.at(-1)?.routeId === '__root__' })
  useEffect(() => {
    document.title = documentTitle(pathname, notFound)
  }, [pathname, notFound])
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
    const tryFocus = () => {
      const h1 = main.querySelector('h1')
      if (!h1) return false
      const active = document.activeElement
      if (active && active !== main && main.contains(active)) return true
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return true
      if (!h1.hasAttribute('tabindex')) {
        h1.setAttribute('tabindex', '-1')
        h1.setAttribute('data-route-focus', '')
      }
      h1.focus()
      return true
    }
    let obs: MutationObserver | undefined
    // After the frame, so a closing sheet or menu has given focus back first.
    const frame = requestAnimationFrame(() => {
      if (tryFocus()) return
      obs = new MutationObserver(() => {
        if (tryFocus()) obs?.disconnect()
      })
      obs.observe(main, { childList: true, subtree: true })
    })
    const stop = setTimeout(() => obs?.disconnect(), 5000)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(stop)
      obs?.disconnect()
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
  const own = path === '/sign-in' || path === '/account/security'
  const error = typeof search.oidc_error === 'string' && !own ? oidcErrorMessage(search.oidc_error) : null
  const reauthed = search.oidc === 'reauthenticated'
  if (!error && !reauthed) return null
  const dismiss = () =>
    void navigate({ to: '.', search: ((prev: Record<string, unknown>) => ({ ...prev, oidc: undefined, oidc_error: undefined })) as never, replace: true })
  return (
    <div className="mb-4 flex flex-wrap items-start gap-2">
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
function OfflineBanner() {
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
  if (online) return null
  return (
    <div className="mb-4">
      <DisconnectedState what="the network">
        You are offline. Pages keep the data they last loaded, with its age; nothing can be saved until the connection is back.
      </DisconnectedState>
    </div>
  )
}

/**
 * A page opened while offline that has nothing cached yet (spec v2 8, S2b): its queries are paused until the network
 * returns, so instead of an endless "Loading" the page says it is not available offline. It loads by itself when the
 * connection is back.
 */
function OfflineUnavailable() {
  const online = useOnline()
  const qc = useQueryClient()
  const cache = qc.getQueryCache()
  const subscribe = useCallback((fn: () => void) => cache.subscribe(fn), [cache])
  const waiting = useSyncExternalStore(subscribe, () =>
    cache.getAll().some((q) => q.getObserversCount() > 0 && q.state.fetchStatus === 'paused' && q.state.data === undefined),
  )
  if (online || !waiting) return null
  return (
    <section aria-labelledby="offline-unavailable" role="status" className="mb-4 flex items-start gap-3 rounded-card border border-border bg-surface p-4 shadow-card">
      <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
        <WifiOff className="size-5" />
      </span>
      <div className="min-w-0">
        <h2 id="offline-unavailable" className="text-heading font-semibold">
          Not available offline
        </h2>
        <p className="mt-0.5 text-small text-muted-foreground">
          This page has not been loaded while you were online, so there is nothing to show yet. It loads by itself when the connection is back.
        </p>
      </div>
    </section>
  )
}

import { useState } from 'react'
import { Link, Outlet, useRouterState } from '@tanstack/react-router'
import { ArrowLeft, CircleAlert, Clock } from 'lucide-react'
import { holds, useMe } from '@/lib/auth'
import { cn } from '@/lib/utils'
import { HeaderPlace } from '@/components/page-header'
import { useRatesStatus } from '@/features/rates/api'
import { useSettingsList } from './api'
import { SETTINGS_PAGES, visibleSettings, type SettingsPage } from './nav'
import type { SettingsGroupSummary } from './types'

/** What the list says about a page that needs a look: only exceptions, a healthy page says nothing. */
export function useSettingsProblems() {
  const grants = useMe().data?.grants
  const list = useSettingsList(holds(grants, 'settings:read') || holds(grants, 'integrations:read'))
  const rates = useRatesStatus(holds(grants, 'rates:read'))
  return (page: SettingsPage): { label: string; tone: 'error' | 'stale' }[] => {
    const mine: SettingsGroupSummary[] = list.data?.filter((g) => page.groups?.includes(g.group)) ?? []
    const out: { label: string; tone: 'error' | 'stale' }[] = []
    if (mine.some((g) => g.apply_state.state === 'failed')) out.push({ label: 'Not applied', tone: 'error' })
    if (mine.some((g) => g.apply_state.state === 'restart_required')) out.push({ label: 'Restart needed', tone: 'stale' })
    if (page.to === '/settings/exchange-rates' && rates.data?.last_run?.outcome === 'failed') out.push({ label: 'Last refresh failed', tone: 'error' })
    return out
  }
}

/** The list beside the page, from lg up. */
function SideList() {
  const grants = useMe().data?.grants
  const problems = useSettingsProblems()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  return (
    <nav aria-label="Settings pages" data-settings-list className="rounded-card border border-border bg-surface p-2 shadow-card max-lg:hidden">
      {visibleSettings(grants).map((g, n) => (
        <div key={g.title} role="group" aria-label={g.title} className={cn(n > 0 && 'mt-2 border-t border-border pt-2')}>
          <p aria-hidden className="px-2.5 py-1 text-label font-semibold tracking-wider text-muted-foreground uppercase">
            {g.title}
          </p>
          <ul>
            {g.pages.map((p) => {
              const on = pathname === p.to || pathname.startsWith(p.to + '/')
              const [first] = problems(p)
              return (
                <li key={p.to}>
                  <Link
                    to={p.to}
                    aria-current={on ? 'page' : undefined}
                    className={cn(
                      'flex min-h-8 items-center gap-2.5 rounded-lg px-2.5 py-1 text-small focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                      on ? 'bg-primary font-semibold text-primary-foreground' : 'text-foreground hover:bg-muted',
                    )}
                  >
                    <p.icon aria-hidden className={cn('size-4 shrink-0', !on && 'text-muted-foreground')} />
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{p.label}</span>
                    {first && (
                      <>
                        {first.tone === 'error' ? <CircleAlert aria-hidden className={cn('size-4 shrink-0', !on && 'text-status-error')} /> : <Clock aria-hidden className={cn('size-4 shrink-0', !on && 'text-status-stale')} />}
                        <span className="sr-only">, {first.label.toLowerCase()}</span>
                      </>
                    )}
                  </Link>
                </li>
              )
            })}
          </ul>
        </div>
      ))}
    </nav>
  )
}

/**
 * Settings (ADR-0125): one list in groups beside the page on a wide screen, a page of its own on a phone, with a way
 * back from each page. The page's header sits above both.
 */
export function SettingsLayout() {
  const pathname = useRouterState({ select: (s) => s.location.pathname.replace(/\/+$/, '') })
  const [place, setPlace] = useState<HTMLElement | null>(null)
  const index = pathname === '/settings'
  const page = SETTINGS_PAGES.find((p) => pathname === p.to)
  return (
    <div>
      {!index && (
        <Link to="/settings" className="mb-1 inline-flex min-h-6 items-center gap-1 rounded-sm text-small text-link hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:hidden">
          <ArrowLeft aria-hidden className="size-3.5" />
          Settings
        </Link>
      )}
      <div ref={setPlace} />
      <div className="lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:items-start lg:gap-6">
        <SideList />
        <div className={cn('min-w-0', page?.narrow && 'max-w-[60rem]')}>
          {/* The page's header is drawn above both columns, so the page is drawn once that place exists. */}
          {place && (
            <HeaderPlace.Provider value={place}>
              <Outlet />
            </HeaderPlace.Provider>
          )}
        </div>
      </div>
    </div>
  )
}

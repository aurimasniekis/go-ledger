import { useCallback, useEffect, useRef, useState } from 'react'
import { Bell, BellOff, Bot, Inbox, Landmark, Sparkles, X, type LucideIcon } from 'lucide-react'
import { Section } from '@/components/card'
import { HeldHeight } from '@/components/held-height'
import { useKeepPlace } from '@/lib/keep-place'
import { keepPlaces, type Place } from '@/features/matches/stable-queue'
import { Button } from '@/components/ui/button'
import { QueryState, Unread, useUnread } from '@/components/query-state'
import { EmptyState } from '@/components/state-panels'
import { AfterTitle } from '@/components/shell/header-slots'
import { useAttention } from '@/lib/attention'
import { useOnline } from '@/lib/connection'
import { holds, useMe } from '@/lib/auth'
import { usePagedList } from '@/lib/paged'
import { cn } from '@/lib/utils'
import { useAllDefinitions } from '@/features/organisation/api'
import { decisionsKey } from './api'
import { SuggestionCard, type Names } from './suggestion-card'
import { AlertCard } from './alert-card'
import type { Alert, Suggestion } from './types'

type View = 'review' | 'decided' | 'alerts' | 'closed-alerts'
const VIEWS: Record<'suggestions' | 'alerts', { view: View; label: string; empty: string }[]> = {
  suggestions: [
    { view: 'review', label: 'To review', empty: 'No suggestions are waiting for you. Suggestions appear here when a model proposes a category or labels.' },
    { view: 'decided', label: 'Decided', empty: 'Nothing has been decided yet.' },
  ],
  alerts: [
    { view: 'alerts', label: 'Open', empty: 'No open alerts.' },
    { view: 'closed-alerts', label: 'Closed', empty: 'No closed alerts.' },
  ],
}
const PARAMS: Record<View, { path: string; state: string[] }> = {
  review: { path: '/api/v1/suggestions', state: ['pending'] },
  decided: { path: '/api/v1/suggestions', state: ['accepted', 'rejected', 'superseded', 'reverted'] },
  alerts: { path: '/api/v1/alerts', state: ['open'] },
  'closed-alerts': { path: '/api/v1/alerts', state: ['dismissed', 'resolved'] },
}

interface Queue {
  view: View
  settled: boolean
  places: Place<Suggestion>[]
  saved: Record<string, Suggestion>
}

const samePlaces = (a: readonly Place<Suggestion>[], b: readonly Place<Suggestion>[]) => a.length === b.length && a.every((p, i) => p.id === b[i]!.id && p.item === b[i]!.item && p.gone === b[i]!.gone)

/**
 * Model suggestions to review and in-app alerts (ADR-0067, spec v2 6.8): two tabs of one route, as the Review pages row
 * shows them (?tab=alerts). A suggestion is a proposal, never an assignment; the provider and model behind it are shown
 * with it. Reading needs decisions:read.
 */
export function SuggestionsPage({ tab }: { tab?: 'alerts' } = {}) {
  const online = useOnline()
  const me = useMe()
  const unread = useUnread(me, 'your permissions')
  const grants = me.data?.grants
  const attention = useAttention(grants)
  const kind = tab === 'alerts' ? 'alerts' : 'suggestions'
  const [view, setView] = useState<View>(kind === 'alerts' ? 'alerts' : 'review')
  // One notice for the alerts: a save, or a refusal. It lives here because the reload after an action can remove the card that raised it.
  const [done, setDoneState] = useState<{ text: string; refused: boolean } | null>(null)
  const setDone = (text: string | null) => setDoneState(text ? { text, refused: false } : null)
  const setFailed = (text: string) => setDoneState({ text, refused: true })
  const doneRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (done) doneRef.current?.focus()
  }, [done])
  const isAlerts = kind === 'alerts'
  const cfg = PARAMS[view]
  const q = usePagedList<Suggestion | Alert>([...decisionsKey, view], cfg.path, { state: cfg.state })
  const orgRead = holds(grants, 'organisation:read')
  const cats = useAllDefinitions('category', undefined, orgRead && !isAlerts)
  const labs = useAllDefinitions('label', undefined, orgRead && !isAlerts)
  const names: Names = {
    categories: cats.items,
    labels: labs.items,
    complete: cats.complete && labs.complete,
    // While /me is on its way the grant is not known yet, so the names are still loading.
    unavailable: me.isFetched && (!orgRead || cats.query.isError || labs.query.isError),
  }
  // Suggestions keep their cards in place until the view is left (stable-queue.ts); what each came to is said on it.
  const [queue, setQueue] = useState<Queue>({ view, settled: false, places: [], saved: {} })
  if (queue.view !== view) setQueue({ view, settled: false, places: [], saved: {} })
  else if (!isAlerts && q.data) {
    // Until the first list has settled (it may be an earlier visit's cache) the order is still the server's.
    const settled = queue.settled || !q.isFetching
    const places = keepPlaces(settled && queue.settled ? queue.places : [], q.data as Suggestion[], queue.saved)
    if (settled !== queue.settled || !samePlaces(places, queue.places)) setQueue({ ...queue, settled, places })
  }
  const places = queue.view === view ? queue.places : []
  const onAnswered = useCallback((s: Suggestion) => setQueue((c) => ({ ...c, settled: true, saved: { ...c.saved, [s.id]: s } })), [])
  const list = useRef<HTMLUListElement>(null)
  useKeepPlace(list, view)
  const views = VIEWS[kind]
  const current = views.find((v) => v.view === view)!
  const offline = !online
  const a = attention.data
  // The server's counts (B1): pending suggestions and open alerts; the decided and closed lists have none, so they show none.
  const counts: Partial<Record<View, number>> = {
    ...(a?.suggestions_pending != null ? { review: a.suggestions_pending } : {}),
    ...(a?.alerts_open ? { alerts: a.alerts_open.reduce((n, x) => n + x.count, 0) } : {}),
  }

  return (
    <section aria-labelledby="suggestions-title">
      <header className="mb-5 space-y-3">
        <div className="min-w-0">
          {/* The h1 names the Review segment, as /matches does (design review R1, spec v2 6.8). */}
          <h1 id="suggestions-title" tabIndex={-1} className="text-page-sm font-semibold tracking-tight focus:outline-none lg:text-page">
            {isAlerts ? 'Alerts' : 'Suggestions'}
          </h1>
          <p className="mt-0.5 text-small text-muted-foreground" data-testid="hint-line">
            {isAlerts
              ? "Alerts are Ledger's own notices about your data; wording a model adds is labelled and never replaces them."
              : "A suggestion is a model's proposal for a category or labels: never an assignment until you accept it."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {/* The Review pages row scrolls inside the width it gets, never past it (320 px, 200 % text). */}
          <div className="max-w-full min-w-0">
            <AfterTitle />
          </div>
          <div role="group" aria-label="Show" className="flex min-w-0 flex-wrap gap-2">
            {views.map((v) => {
              const on = v.view === view
              const n = counts[v.view]
              return (
                <button
                  key={v.view}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    setView(v.view)
                    setDone(null)
                  }}
                  className={cn(
                    'inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-small font-semibold whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:h-9',
                    on ? 'border-transparent bg-primary text-primary-foreground' : 'border-border bg-surface text-foreground hover:bg-muted',
                  )}
                >
                  {v.label}
                  {n !== undefined && (
                    <>
                      {' '}
                      <span className="tabular-nums">{n}</span>
                    </>
                  )}
                </button>
              )
            })}
          </div>
        </div>
      </header>
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="min-w-0 space-y-3">
        {offline && <p role="status" className="text-small text-muted-foreground">You are offline. What is shown is the last data that loaded; every action is off until the connection is back.</p>}
        {/* Without /me no action is offered and no grant can be named as the reason. */}
        {unread && (
          <Unread query={me} label="your permissions" held={isAlerts ? 'Alerts cannot be dismissed until they load.' : 'Suggestions cannot be decided until they load.'} />
        )}
        {names.unavailable && !isAlerts && me.data && (
          <p role="note" className="text-small text-muted-foreground">
            Category and label names could not be read{orgRead ? '' : ' (needs the organisation read grant)'}, so choices show as identifiers and giving your own answer is off.
          </p>
        )}
        {done && (
          <div ref={doneRef} tabIndex={-1} role={done.refused ? 'alert' : 'status'} className={cn('flex items-start gap-2 rounded-xl border bg-surface p-3 text-sm shadow-card', done.refused ? 'border-status-error/50' : 'border-border')}>
            <span className="min-w-0 flex-1">{done.text}</span>
            <Button variant="ghost" size="sm" onClick={() => setDone(null)}>
              <X aria-hidden className="size-4" />
              Dismiss
            </Button>
          </div>
        )}
        <QueryState query={q} label={isAlerts ? 'alerts' : 'suggestions'}>
          {(items) =>
            (isAlerts ? items : places).length === 0 ? (
              <EmptyState level={2} id="suggestions-empty" title={isAlerts ? 'Nothing to look at' : 'Nothing to review'} icon={isAlerts ? Bell : Inbox}>
                {current.empty}
              </EmptyState>
            ) : (
              <>
                <ul ref={list} className="space-y-3" aria-label={isAlerts ? (view === 'alerts' ? 'Open alerts' : 'Closed alerts') : view === 'review' ? 'Suggestions to review' : 'Decided suggestions'}>
                  {isAlerts
                    ? items.map((it) => (
                        <li key={it.id}>
                          <AlertCard alert={it as Alert} grants={grants} offline={offline} onSaved={setDone} onFailed={setFailed} />
                        </li>
                      ))
                    : places.map((p) => (
                        <li key={p.id} data-place="">
                          <HeldHeight className="flex flex-col">
                            <SuggestionCard suggestion={p.item} gone={p.gone} names={names} grants={grants} offline={offline} onAnswered={onAnswered} />
                          </HeldHeight>
                        </li>
                      ))}
                </ul>
                {view === 'review' && !q.hasNextPage && places.every((p) => p.gone || p.item.state !== 'pending') && (
                  <p className="text-small text-muted-foreground">Nothing left to review. The cards above stay until you leave this view.</p>
                )}
                {q.hasNextPage && (
                  <Button variant="outline" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
                    {q.isFetchingNextPage ? 'Loading…' : 'Load more'}
                  </Button>
                )}
              </>
            )
          }
        </QueryState>
      </div>
      <aside aria-label={isAlerts ? 'About alerts' : 'About suggestions'} className="min-w-0">
        <HowItWorks alerts={isAlerts} />
      </aside>
      </div>
    </section>
  )
}

/** The rules of the segment (the right column, as on /matches): what a suggestion or an alert is, and is not. */
function HowItWorks({ alerts }: { alerts: boolean }) {
  const rules: [LucideIcon, string][] = alerts
    ? [
        [Bell, "An alert is Ledger's own notice about your data, worded from its facts."],
        [Bot, 'Wording a model adds is labelled with its provider and model and never replaces the message.'],
        [BellOff, 'An alert closes by itself once it is no longer true. Dismissing is final; it stays in Closed.'],
      ]
    : [
        [Sparkles, "A suggestion is a model's proposal: nothing is assigned until you accept it or give your own answer."],
        [Bot, 'Every suggestion names the provider and model that made it.'],
        [Landmark, 'Categories and labels organise your data; the bank facts stay as the bank reported them.'],
      ]
  return (
    <Section title={alerts ? 'How alerts work' : 'How suggestions work'} className="text-sm">
      <ul className="space-y-2.5">
        {rules.map(([Icon, text], i) => (
          <li key={i} className="flex gap-2 text-small text-muted-foreground">
            <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-link" />
            <span>{text}</span>
          </li>
        ))}
      </ul>
    </Section>
  )
}

import { useCallback, useEffect, useRef, useState } from 'react'
import { MoreRows } from '@/components/more-rows'
import { useQueryClient } from '@tanstack/react-query'
import { Bell, BellOff, Bot, Inbox, Landmark, Sparkles, type LucideIcon } from 'lucide-react'
import { Section } from '@/components/card'
import { HeldHeight } from '@/components/held-height'
import { useKeepPlace } from '@/lib/keep-place'
import { keepPlaces, type Place } from '@/features/matches/stable-queue'
import { Button } from '@/components/ui/button'
import { QueryState, Unread, useUnread } from '@/components/query-state'
import { EmptyState } from '@/components/state-panels'
import { AfterTitle } from '@/components/shell/header-slots'
import { attentionKey, useAttention } from '@/lib/attention'
import { useOnline } from '@/lib/connection'
import { holds, useMe } from '@/lib/auth'
import { usePagedList } from '@/lib/paged'
import { cn } from '@/lib/utils'
import { useAllDefinitions } from '@/features/organisation/api'
import { decisionsKey, runKey, useLatestRun } from './api'
import { AskDialog } from './ask-dialog'
import { RunPanel } from './run-panel'
import { WhyEmpty } from './why-empty'
import { SuggestionCard, type Names } from './suggestion-card'
import { AlertCard, KIND } from './alert-card'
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

type Item = Suggestion | Alert

interface Queue {
  view: View
  settled: boolean
  places: Place<Item>[]
  saved: Record<string, Item>
  /** Alerts only: they stand under headings by kind. */
  grouped: boolean
}

const samePlaces = (a: readonly Place<Item>[], b: readonly Place<Item>[]) => a.length === b.length && a.every((p, i) => p.id === b[i]!.id && p.item === b[i]!.item && p.gone === b[i]!.gone)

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
  const isAlerts = kind === 'alerts'
  const cfg = PARAMS[view]
  const q = usePagedList<Item>([...decisionsKey, view], cfg.path, { state: cfg.state })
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
  // Cards keep their places until the view is left (stable-queue.ts); what each came to is said on it.
  const [queue, setQueue] = useState<Queue>({ view, settled: false, places: [], saved: {}, grouped: false })
  // Several kinds of alert stand under their kind.
  const order = Object.keys(KIND)
  const kindOf = (p: Place<Item>) => (p.item as Alert).kind
  if (queue.view !== view) setQueue({ view, settled: false, places: [], saved: {}, grouped: false })
  else if (q.data) {
    // Until the first list has settled (it may be an earlier visit's cache) the order is still the server's.
    const settled = queue.settled || !q.isFetching
    const before = settled && queue.settled ? queue.places : []
    let places = keepPlaces(before, q.data, queue.saved)
    // Only what is new is put in order by kind, below what is there: a further page never inserts among shown cards.
    if (isAlerts) places = [...places.slice(0, before.length), ...places.slice(before.length).sort((a, b) => order.indexOf(kindOf(a)) - order.indexOf(kindOf(b)))]
    // Headings that came or went with a further page would move the cards, so a paged list has them from the start.
    const grouped = queue.grouped || (isAlerts && (q.hasNextPage || new Set(places.map(kindOf)).size > 1))
    if (settled !== queue.settled || grouped !== queue.grouped || !samePlaces(places, queue.places)) setQueue({ ...queue, settled, places, grouped })
  }
  const shown = queue.view === view ? queue.places : []
  const grouped = isAlerts && queue.grouped
  const places = shown
  const onAnswered = useCallback((s: Item) => setQueue((c) => ({ ...c, settled: true, saved: { ...c.saved, [s.id]: s } })), [])
  const list = useRef<HTMLUListElement>(null)
  useKeepPlace(list, view)
  const views = VIEWS[kind]
  const current = views.find((v) => v.view === view)!
  const offline = !online
  // Asking about stored transactions (ADR-0120): the Suggestions tab only, and starting needs decisions:write.
  const canAsk = !isAlerts && holds(grants, 'decisions:write')
  const run = useLatestRun(!isAlerts && holds(grants, 'decisions:read'))
  const current_run = run.data?.run ?? null
  const going = !!current_run && current_run.state !== 'finished'
  const [asking, setAsking] = useState(false)
  // A run lives in the server's memory: one that was going and is gone was ended by a restart.
  // Once a run is seen finished there is nothing left to lose.
  const [watched, setWatched] = useState<string | null>(null)
  if (going && watched !== current_run!.id) setWatched(current_run!.id)
  else if (current_run && !going && watched) setWatched(null)
  const lost = !!watched && !!run.data && !current_run
  // New suggestions come into the list as the run makes them, without a reload.
  const qc = useQueryClient()
  const news = current_run && [current_run.id, current_run.state, ...current_run.tasks.map((t) => t.suggested + t.applied)].join()
  const seen = useRef(news)
  useEffect(() => {
    if (!news || seen.current === news) return
    const first = seen.current === null || seen.current === undefined
    seen.current = news
    if (first && current_run?.state === 'finished') return
    void qc.invalidateQueries({ queryKey: decisionsKey })
    void qc.invalidateQueries({ queryKey: attentionKey })
  }, [news, current_run?.state, qc])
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
                  onClick={() => setView(v.view)}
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
          {canAsk && (
            <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-3">
              <Button
                variant="outline"
                className="h-auto min-h-9 max-w-full bg-surface py-1 text-left font-semibold whitespace-normal aria-disabled:cursor-not-allowed aria-disabled:opacity-50 max-sm:size-11 max-sm:p-0"
                aria-disabled={going || undefined}
                disabled={offline || !me.data?.reporting}
                onClick={() => !going && setAsking(true)}
              >
                <Sparkles aria-hidden className="size-4" />
                {/* An icon button on a phone, as Run matching is; the name stays the words. */}
                <span className="max-sm:sr-only">{going ? 'Asking…' : 'Ask for suggestions'}</span>
              </Button>
            </div>
          )}
        </div>
        {asking && me.data?.reporting && (
          <AskDialog
            today={me.data.reporting.today}
            grants={grants}
            offline={offline}
            onClose={() => setAsking(false)}
            onStarted={(r) => {
              // The start's answer is the latest run: an older "no run" must not read as a restart.
              qc.setQueryData([...runKey, 'latest'], { ran: true, run: r })
              setWatched(r.id)
              setAsking(false)
            }}
          />
        )}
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
        {lost && (
          <p role="status" className="text-small">
            The run that was asking is gone: Ledger restarted, so how it ended is not known. Nothing continues by itself.
          </p>
        )}
        {view === 'alerts' && places.length > 0 && grants && (
          <p className="text-small text-muted-foreground" data-testid="dismiss-note">
            {holds(grants, 'decisions:write') ? 'Dismissing is final: it cannot be undone from here. A dismissed alert stays under Closed.' : 'Dismissing needs the decisions write grant.'}
          </p>
        )}
        {current_run && !isAlerts && <RunPanel key={current_run.id} run={current_run} grants={grants} offline={offline} />}
        <QueryState query={q} label={isAlerts ? 'alerts' : 'suggestions'}>
          {() =>
            places.length === 0 ? (
              <EmptyState level={2} id="suggestions-empty" title={isAlerts ? 'Nothing to look at' : 'Nothing to review'} icon={isAlerts ? Bell : Inbox}>
                {view === 'review' && holds(grants, 'decisions:read') ? <WhyEmpty grants={grants} onAsk={canAsk && !going && !offline ? () => setAsking(true) : undefined} /> : current.empty}
              </EmptyState>
            ) : (
              <>
                <ul ref={list} className="space-y-3" aria-label={isAlerts ? (view === 'alerts' ? 'Open alerts' : 'Closed alerts') : view === 'review' ? 'Suggestions to review' : 'Decided suggestions'}>
                  {places.map((p, i) => (
                    <li key={p.id} data-place="">
                      {grouped && (i === 0 || kindOf(places[i - 1]!) !== kindOf(p)) && <h2 className="mb-2 text-small font-semibold text-muted-foreground">{KIND[kindOf(p)]}</h2>}
                      <HeldHeight className="flex flex-col">
                        {isAlerts ? (
                          <AlertCard alert={p.item as Alert} grouped={grouped} gone={p.gone} grants={grants} offline={offline} onAnswered={onAnswered} />
                        ) : (
                          <SuggestionCard suggestion={p.item as Suggestion} gone={p.gone} names={names} grants={grants} offline={offline} onAnswered={onAnswered} />
                        )}
                      </HeldHeight>
                    </li>
                  ))}
                </ul>
                {(view === 'review' || view === 'alerts') && !q.hasNextPage && places.every((p) => p.gone || p.item.state !== (isAlerts ? 'open' : 'pending')) && (
                  <p className="text-small text-muted-foreground">{isAlerts ? 'No alert is open any more.' : 'Nothing left to review.'} The cards above stay until you leave this view.</p>
                )}
                <MoreRows key={view} query={q} noun={isAlerts ? 'alerts' : 'suggestions'} loaded={places.length} />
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
        [BellOff, 'An alert closes by itself once it no longer applies.'],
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

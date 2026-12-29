import { useEffect, useRef, useState, type ReactNode } from 'react'
import { mayBeSaved } from '@/lib/saves'
import { Banknote, Building2, CircleCheck, CircleOff, Clock, History, Layers, RefreshCw } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { formatInstant } from '@/lib/format'
import { relativeTime } from '@/lib/relative-time'
import { cn } from '@/lib/utils'
import { AboutThis } from '@/components/about-this'
import { Section } from '@/components/card'
import { DateText, InstantText } from '@/components/formatted'
import { PageHeader } from '@/components/page-header'
import { NoAccess, PageState } from '@/components/page-state'
import { QueryState, Unread } from '@/components/query-state'
import { Records, Settled, Sub } from '@/components/records'
import { RelativeTime, useNow } from '@/components/relative-time'
import { StatTile } from '@/components/stat-tile'
import { EmptyState } from '@/components/state-panels'
import { Button } from '@/components/ui/button'
import { Band } from '@/components/band'
import { SettingsGroupSection } from '@/features/settings/group-page'
import { Flag } from '@/features/settings/shared'
import { useRates, useRatesStatus, useRefreshRates } from './api'
import type { CachedRate, RatesRun, RatesStatus } from './types'

const STALE_REASON: Record<NonNullable<CachedRate['stale_reason']>, string> = {
  not_retrieved_recently: 'Not retrieved recently',
  rate_date_too_old: 'Rate date too old',
}

const RUN_OUTCOME: Record<RatesRun['outcome'], string> = {
  succeeded: 'succeeded',
  partial: 'partly succeeded',
  failed: 'failed',
}

const ERROR_KIND: Record<string, string> = {
  unavailable: 'the rate provider did not answer',
  rate_limited: 'the rate provider asked for a pause',
  permanent: 'the rate provider refused or sent an unusable answer',
  internal: 'Ledger could not run the refresh',
}

const currencies = (n: number) => `${n} ${n === 1 ? 'currency' : 'currencies'}`
const reasonOf = (run: RatesRun) => (run.error ? ': ' + (ERROR_KIND[run.error.kind] ?? run.error.kind) : '')

/** The Refresh now control (administrators): one request at a time, at most one a minute, and every outcome is said in words. */
function useRefreshControl(status: RatesStatus | undefined) {
  const refresh = useRefreshRates()
  // The wall-clock time a refused refresh may be retried: kept so the button stays off until then.
  const [retryAt, setRetryAt] = useState<number | null>(null)
  const [waiting, setWaiting] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // Do not set state on an unmounted page when the wait ends.
  useEffect(() => () => clearTimeout(timer.current), [])
  const notRunnable = status !== undefined && !status.refresh_available
  const blocked = refresh.isPending || waiting || notRunnable
  const run = () => {
    if (blocked) return
    refresh.mutate(undefined, {
      onSuccess: () => {
        setRetryAt(null)
        setWaiting(false)
      },
      onError: (e) => {
        if (e instanceof ApiError && e.status === 429) {
          const at = Date.now() + (e.retryAfter ?? 60) * 1000
          setRetryAt(at)
          setWaiting(true)
          clearTimeout(timer.current)
          timer.current = setTimeout(() => setWaiting(false), at - Date.now() + 50)
        }
      },
    })
  }
  // The button stays focusable while it cannot act (aria-disabled, as the matches UI does), so keyboard focus is not lost.
  const button = (
    <>
      <Button variant="outline" className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50" aria-disabled={blocked || undefined} aria-describedby="rates-refresh-help" onClick={run}>
        <RefreshCw aria-hidden className="size-4 shrink-0" />
        {refresh.isPending ? 'Refreshing…' : 'Refresh now'}
      </Button>
      <span id="rates-refresh-help" hidden>
        {notRunnable ? 'No refresh can run: the rate provider is off or no reporting currency is set.' : 'Asks the provider for fresh rates. Allowed once a minute.'}
      </span>
    </>
  )
  return { button, result: <RefreshResult refresh={refresh} retryAt={retryAt} />, done: refresh.data }
}

/** What the last press of Refresh now did, in a band where the other bands of the page are. */
function RefreshResult({ refresh, retryAt }: { refresh: ReturnType<typeof useRefreshRates>; retryAt: number | null }) {
  const run = refresh.data
  const err = refresh.error
  const refused = (title: ReactNode, text: ReactNode) => (
    <div role="alert">
      <Band tone="stale" icon={History} title={title}>
        {text}
      </Band>
    </div>
  )
  return (
    <>
      <div role="status" data-testid="rates-refresh-result">
        {refresh.isPending && <span className="sr-only">Asking the rate provider for fresh rates…</span>}
        {run?.outcome === 'succeeded' && (
          <Band
            tone="neutral"
            icon={CircleCheck}
            title={
              <>
                Refreshed {currencies(run.currencies_refreshed)} at <time dateTime={run.finished_at}>{formatInstant(run.finished_at)}</time>
              </>
            }
          >
            The list below is up to date; earlier values of revised rates are kept.
          </Band>
        )}
        {run && run.outcome !== 'succeeded' && (
          <Band tone="stale" icon={History} title={`The refresh ${RUN_OUTCOME[run.outcome]}${reasonOf(run)}`}>
            {currencies(run.currencies_refreshed)} {run.currencies_refreshed === 1 ? 'was' : 'were'} refreshed. Rates it could not fetch keep their cached values and age, and may be stale. You can try again in a minute.
          </Band>
        )}
      </div>
      {!err || refresh.isPending
        ? null
        : !(err instanceof ApiError)
          ? refused('The refresh is not confirmed', `${err.message.replace(/[.\s]+$/, '')}. It may have run: check the list before you try again.`)
          : err.status === 429
            ? refused(
                'Refreshed a moment ago, so this one was not run',
                <>
                  Nothing changed.
                  {retryAt !== null && (
                    <>
                      {' '}
                      You can try again at <InstantText value={new Date(retryAt).toISOString()} wrap />.
                    </>
                  )}
                </>,
              )
            : err.code === 'refresh_in_progress'
              ? refused('A refresh is already running', 'Nothing changed; wait a moment and check the list.')
              : err.code === 'rates_refresh_unavailable'
                ? refused('Exchange rates cannot be refreshed right now', 'The provider is off, not set up or unavailable. Nothing changed and the cached rates are still shown. You can try again later.')
                : mayBeSaved(err)
                  ? refused('The refresh is not confirmed', err.message.replace(/[.\s]+$/, '') + '. It may have run: check the list before you try again.')
                  : refused('The refresh could not be started', err.message.replace(/[.\s]+$/, '') + '. Nothing changed.')}
    </>
  )
}

/** Why the rates may be old: the provider is off, no refresh can run, or the last one did not (fully) work. */
function StatusBand({ s, canSettings, told }: { s: RatesStatus; canSettings: boolean; /** The run whose result is on the page already. */ told: RatesRun | undefined }) {
  if (!s.enabled)
    return (
      <Band
        tone="neutral"
        icon={CircleOff}
        title="The rate provider is off"
        action={
          canSettings && (
            <a href="#rate-provider" className="text-sm font-medium text-link underline">
              Exchange-rate provider
            </a>
          )
        }
      >
        The rates below were cached while it was on. Nothing refreshes them.
      </Band>
    )
  const run = s.last_run
  return (
    <>
      {!s.refresh_available && (
        <Band tone="neutral" icon={CircleOff} title="No refresh can run">
          No reporting currency is set.
        </Band>
      )}
      {run && run.outcome !== 'succeeded' && run.finished_at !== told?.finished_at && (
        <Band tone="stale" icon={History} title={`The last refresh ${RUN_OUTCOME[run.outcome]}${reasonOf(run)}${run.error ? ` (${run.error.code})` : ''}`}>
          Tried {formatInstant(run.finished_at)} ({run.trigger}), {currencies(run.currencies_refreshed)} refreshed. The cached rates below are kept. A stale rate is never used in a converted total, so those totals leave amounts out and say why.
        </Band>
      )}
    </>
  )
}

/**
 * A tile's value in words, at the size of a tile's figure. `fit` is for a name in one word ("frankfurter"): where it would
 * not fit its tile (320 px at 200 % text) it gets smaller instead of breaking, as a page title does.
 */
const big = (value: ReactNode, fit = false) => (
  <p data-title-fit={fit || undefined} className={cn('text-stat font-semibold tabular-nums [overflow-wrap:anywhere]', fit && 'text-[length:min(var(--text-stat),17cqi)]')}>
    {value}
  </p>
)

function Tiles({ s }: { s: RatesStatus }) {
  const now = useNow()
  const run = s.last_run
  const failed = s.enabled && run !== null && run.outcome !== 'succeeded'
  // By the room the page has, not the screen's: the settings list takes its share of a wide screen.
  return (
    <div className="@container mb-4">
      <div className="grid gap-3 @min-[22rem]:grid-cols-2 sm:gap-4 @4xl:grid-cols-4">
      <StatTile label="Provider" icon={Building2} value={big(s.enabled ? s.provider : 'Off', true)} sub={s.source && <p>Source: {s.source}</p>} />
      <StatTile
        label="Last refresh"
        icon={failed ? undefined : Clock}
        tone={failed ? 'stale' : 'primary'}
        value={big(s.last_success_at ? <RelativeTime value={s.last_success_at} className="!whitespace-normal" /> : 'None yet')}
        sub={
          s.last_success_at ? (
            <>
              {/* After a week the figure is the date itself, so only the time is left to say. */}
              <p>{/^\d{4}-/.test(relativeTime(s.last_success_at, now)) ? formatInstant(s.last_success_at).slice(11) : formatInstant(s.last_success_at)}</p>
              <p>{run?.outcome === 'succeeded' ? `${run.trigger === 'scheduled' ? 'Scheduled' : 'Manual'}, ${currencies(run.currencies_refreshed)}` : 'The last one that fully worked'}</p>
            </>
          ) : (
            <p>{failed ? 'None has fully worked since Ledger started' : 'No refresh has finished since Ledger started'}</p>
          )
        }
      />
      <StatTile
        label="Reporting currency"
        icon={Banknote}
        value={big(s.reporting_currency ?? 'Not set')}
        sub={<p>{s.reporting_currency ? 'New rates are fetched to this' : 'No rate can be fetched without it'}</p>}
      />
      <StatTile label="Stale after" icon={Layers} value={big(s.stale_after_days === 1 ? '1 day' : `${s.stale_after_days} days`)} sub={<p>A stale rate is never used in a converted total</p>} />
      </div>
    </div>
  )
}

const pair = (r: CachedRate) => `${r.base}/${r.quote}`
const source = (r: CachedRate) => `${r.provider} / ${r.source}`
const value = (r: CachedRate) => (
  <>
    <span className="font-medium tabular-nums">{r.value}</span>
    {r.previous && <Sub>was {r.previous.value}</Sub>}
  </>
)
const freshness = (r: CachedRate) =>
  r.stale ? (
    <>
      <Flag tone="stale" icon={History}>Stale</Flag>
      {r.stale_reason && <Sub className="mt-0.5">{STALE_REASON[r.stale_reason]}</Sub>}
    </>
  ) : (
    <Settled>Current</Settled>
  )

/**
 * Settings › Exchange rates (ADR-0125): the cached rates with provenance, rate date, retrieval time and freshness
 * (ADR-0048, ADR-0109, D-FX-R), for administrators, and below them where they come from.
 */
export function RatesPage() {
  const me = useMe()
  if (!me.data)
    return (
      <PageState titleId="rates-title" title="Exchange rates" loading={me.isPending}>
        <Unread query={me} label="your permissions" />
      </PageState>
    )
  const rates = holds(me.data.grants, 'rates:read')
  const settings = holds(me.data.grants, 'settings:read')
  const provider = settings && (
    <div id="rate-provider" className="mt-6">
      <SettingsGroupSection name="rates" />
    </div>
  )
  if (!rates) {
    return (
      <PageState titleId="rates-title" title="Exchange rates">
        <NoAccess>
          You are not permitted to see the cached exchange rates: they are for administrators. Converted totals in the outlook and month views are not affected and still show the rate each one used.
        </NoAccess>
        {provider}
      </PageState>
    )
  }
  return (
    <>
      <RatesContent canRefresh={holds(me.data.grants, 'rates:write')} canSettings={settings} />
      {provider}
    </>
  )
}

function RatesContent({ canRefresh, canSettings }: { canRefresh: boolean; canSettings: boolean }) {
  const status = useRatesStatus()
  const list = useRates()
  const refresh = useRefreshControl(status.data)
  return (
    <section aria-labelledby="rates-title">
      <PageHeader
        title="Exchange rates"
        titleId="rates-title"
        description="Published reference rates for converted totals. They are not what a bank or card would charge."
        actions={canRefresh && refresh.button}
      />
      {canRefresh && refresh.result}
      {/* Keeps a failed or loading panel apart from the card below. */}
      <div className={status.data ? undefined : 'mb-4'}>
        <QueryState query={status} label="the rate provider status" stamp="none">
          {(s) => (
            <div>
              <StatusBand s={s} canSettings={canSettings} told={refresh.done} />
              <Tiles s={s} />
            </div>
          )}
        </QueryState>
      </div>
      <Section title="Cached rates" flush>
        {/* The table runs to the card's edge; what is said while it loads or fails does not. */}
        <div className={list.data ? undefined : 'px-4 pb-4 sm:px-5'}>
          <QueryState bare query={list} label="exchange rates" stamp="none">
            {(rates) =>
              rates.length === 0 ? (
                <div className="px-4 pb-4 sm:px-5">
                  <EmptyState id="rates-empty" level={3} title="No exchange rates cached yet">
                    {status.data && !status.data.enabled
                      ? 'The rate provider is off, so nothing has been fetched. Amounts in other currencies are left out of converted totals and say why.'
                      : 'Rates are fetched when a converted total needs one and by the daily refresh. None has been retrieved yet.'}
                  </EmptyState>
                </div>
              ) : (
                <div>
                  <Records
                    caption="Cached exchange rates, newest rate date first within each pair"
                    rows={rates}
                    keyOf={(r) => [r.provider, r.source, r.base, r.quote, r.date].join('|')}
                    columns={[
                      { head: 'Pair', width: 'w-[14%]', cell: (r) => <span className="font-medium">{pair(r)}</span> },
                      { head: 'Rate', width: 'w-[13%]', right: true, cell: value },
                      { head: 'Rate date', width: 'w-[15%]', cell: (r) => <DateText value={r.date} /> },
                      { head: 'Retrieved', width: 'w-[21%]', cell: (r) => <InstantText value={r.retrieved_at} wrap /> },
                      { head: 'Source', cell: source },
                      { head: 'Freshness', width: 'w-[18%]', cell: freshness },
                    ]}
                    block={(r) => (
                      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                        <div className="min-w-[min(9rem,100%)] flex-1">
                          <span className="font-semibold">{pair(r)}</span>
                          <Sub>
                            For <DateText value={r.date} />
                          </Sub>
                        </div>
                        <div className="ml-auto space-y-1 text-right">
                          {value(r)}
                          <div>{freshness(r)}</div>
                        </div>
                        <Sub className="basis-full">
                          Retrieved <InstantText value={r.retrieved_at} wrap /> · {source(r)}
                        </Sub>
                      </div>
                    )}
                  />
                  {list.hasNextPage && (
                    <div className="border-t border-border px-4 py-3 sm:px-5">
                      <Button variant="outline" size="sm" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                        {list.isFetchingNextPage ? 'Loading…' : 'Load more rates'}
                      </Button>
                    </div>
                  )}
                </div>
              )
            }
          </QueryState>
        </div>
      </Section>
      <AboutThis className="mt-4" summary="When a rate is stale, and what a refresh does">
        {status.data && (
          <p>
            A rate is stale when it was not retrieved for {status.data.stale_after_days} days, or is dated more than {status.data.stale_after_days} days ago.
          </p>
        )}
        <p>A refresh asks the provider for fresh rates, at most once a minute. It only adds or revises cached rates; nothing is deleted, and a rate it revises keeps the value it replaced.</p>
      </AboutThis>
    </section>
  )
}

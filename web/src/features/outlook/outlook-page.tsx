import { Fragment, useEffect, useId, useState, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { CircleCheck, History, Info, RefreshCw, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/input'
import { NoReadBand } from '@/components/band'
import { PageHeader } from '@/components/page-header'
import { Section } from '@/components/card'
import { Caveat } from '@/components/caveat'
import { Money } from '@/components/money'
import { SideScroll } from '@/components/side-scroll'
import { CorrectionChip, FreshnessLine } from '@/components/chips'
import { supersededByRenewal, shownFreshness } from '@/features/banking/diagnosis'
import { StatusBadge } from '@/components/status-badge'
import { DisconnectedState, EmptyState, FailedState, LoadingState } from '@/components/state-panels'
import { DateText } from '@/components/formatted'
import { RelativeTime } from '@/components/relative-time'
import { isNetworkError, useOnline } from '@/lib/connection'
import { useApplicationOff, type BankOff } from '@/features/banking/application-off'
import { holds, useMe } from '@/lib/auth'
import { SEP } from '@/lib/format'
import { useMediaQuery, DESKTOP } from '@/lib/media'

import { cn } from '@/lib/utils'
import { useAllDefinitions } from '@/features/organisation/api'
import { STALE_AFTER_MS } from '@/features/month/month-board'
import { ageLabel, isZeroAmount, monthLabel, shiftMonth, utcStamp } from '@/features/month/month'
import type { Money as MoneyT } from '@/features/month/types'
import { balanceCaption, balanceLines, countsInBalance, leftOutNote, isOwedPurpose, NOT_IN_BALANCE, NOT_IN_OWED, plural, accountsFetch, type BalanceLine } from '@/features/home/home-model'
import { bankTypeText, purposeLabel } from '@/features/bank-data/purposes'
import { useEstimate, useOutlookItems } from '@/features/estimate/api'
import { Comparison, EstimateView, type CurrencyWords } from '@/features/estimate/estimate-view'
import { MadeOf, type ListProps } from '@/features/estimate/made-of'
import { monthEnd } from '@/features/estimate/model'
import { useIncomes } from '@/features/income/api'
import { sliceBucket, useOutlook } from './api'
import type { ExchangeRate, FreshnessState, Outlook, OutlookAccount, OutlookConverted, OutlookCurrency } from './types'

/** Tailwind's xl (80rem): from here one currency's card and the accounts it counts sit side by side. */
const WIDE = '(min-width: 80rem)'

/** The staleness threshold as people say it: "24 h", "90 min", "3 days". */
function durationLabel(seconds: number): string {
  if (seconds >= 2 * 86400 && seconds % 86400 === 0) return seconds / 86400 + ' days'
  if (seconds % 3600 === 0) return seconds / 3600 + ' h'
  if (seconds % 60 === 0) return seconds / 60 + ' min'
  return seconds + ' s'
}

/** What a balance that is not fresh is counted as: what its account reads as, and a renewal not yet fetched apart. */
type NotFresh = Exclude<FreshnessState, 'fresh'> | 'application_off' | 'renewed'

/** How each of them reads in a count: "1 needs reconnect". */
const NOT_FRESH_WORD: Record<NotFresh, string> = {
  disconnected: 'disconnected',
  reconnect_required: 'needs reconnect',
  failed: 'last refresh failed',
  application_off: 'with application off',
  renewed: 'not fetched since renewal',
  stale: 'stale',
  never_refreshed: 'not fetched yet',
}
/** Worst first, the order of the parts of a note. */
const NOT_FRESH_ORDER = Object.keys(NOT_FRESH_WORD) as NotFresh[]

/**
 * What one account counts as, read as its own freshness line reads it (accountsFetch). Undefined when it reads as
 * disconnected and it is not known why: the bank may only have its application turned off.
 */
function notFreshState(a: OutlookAccount, bank: BankOff): NotFresh | undefined {
  if (bank.behind.has(a.connection_id)) return 'application_off'
  const c = bank.of?.(a.connection_id)
  const shown = shownFreshness(a.freshness, a.freshness.last_error_kind, c)
  if (shown === 'disconnected') return c?.status === 'disconnected' ? 'disconnected' : undefined
  // A renewal supersedes an old refusal: the figures are from before it, and no threshold made them old.
  if (shown === 'stale' && c && supersededByRenewal(a.freshness, a.freshness.last_error_kind, c)) return 'renewed'
  return shown === 'fresh' ? undefined : shown
}

/**
 * The states of the counted accounts that hold a balance in one of the currencies and whose data is not fresh, one
 * entry per balance. It mirrors the server's count (stale_account_count, stale_balance_account_count).
 */
function notFreshStates(accounts: OutlookAccount[], currencies: string[], bank: BankOff): (NotFresh | undefined)[] {
  const out: (NotFresh | undefined)[] = []
  for (const a of accounts) {
    if (!a.counted || !a.freshness.stale || a.freshness.state === 'fresh') continue
    const state = notFreshState(a, bank)
    for (const b of a.balances) if (currencies.includes(b.amount.currency)) out.push(state)
  }
  return out
}

/**
 * Says what is not fresh, by state, so that an account that was refreshed recently but is now disconnected or needs
 * reconnecting is never described as "not refreshed in 24 h". "Not refreshed in <threshold>" is used only when every
 * one is stale; when the states cannot be matched to the server's count, or one is not known, the count is said without
 * a reason.
 */
function notFreshLabel(stale: number, total: number, staleAfter: number | null, states: (NotFresh | undefined)[]): string {
  const head = stale + ' of ' + total + (total === 1 ? ' balance' : ' balances')
  if (states.length !== stale || states.includes(undefined)) return head + ' not fresh'
  if (staleAfter && states.every((s) => s === 'stale')) return head + ' not refreshed in ' + durationLabel(staleAfter)
  const parts = NOT_FRESH_ORDER.map((s) => [s, states.filter((x) => x === s).length] as const)
    .filter(([, n]) => n > 0)
    .map(([s, n]) => n + ' ' + NOT_FRESH_WORD[s])
  return head + ' not fresh: ' + parts.join(', ')
}

const NOT_COUNTED: Record<NonNullable<OutlookAccount['not_counted_reason']>, string> = {
  no_balance: 'Not counted: the bank has reported no balance for this account.',
  no_longer_reported: 'Not counted: the bank no longer reports this account.',
  disconnected: 'Not counted: the bank is disconnected.',
  unsupported_balance_type: 'Not counted: the bank reports only a balance type Ledger cannot interpret.',
  purpose_not_counted: "Not counted: this account's purpose does not count toward the balance.",
  owed: 'Not counted: a credit card or loan is money owed and is never added to the balance.',
}

const EXCLUDED_REASON: Record<string, string> = {
  not_retrieved_recently: 'the exchange rate was last retrieved too long ago',
  rate_date_too_old: 'the newest exchange rate is too old',
  unconfirmed: 'the exchange rate could not be confirmed',
  not_cached: 'no exchange rate is available and the rate provider could not be reached',
  not_published: 'the rate provider publishes no rate for it',
  no_provider: 'no exchange-rate provider is configured',
  conversion_failed: 'the conversion failed',
  conversion_timed_out: 'the rate was not obtained in time',
}

// Stacked under its label, the figure's cell is the box it fits (Money, `fit`).
const FIGURE = '@min-[16rem]:text-right @max-[16rem]:@container'
const PILLISH = 'h-11 w-auto min-w-0 max-w-full rounded-xl pr-8 pl-3 text-small font-medium lg:h-9'

/** The months the "through" select offers: from the month of as_of to twelve months on, and the one shown if later. */
function throughMonths(asOf: string, shown: string): string[] {
  const first = asOf.slice(0, 7)
  const out: string[] = []
  for (let m = first, i = 0; i <= 12 || m <= shown; m = shiftMonth(m, 1), i++) {
    out.push(m)
    if (i > 240) break
  }
  return out
}

/** The /outlook screen (spec v2 6.6, S7): bank balances compared with recorded commitments still due, one card per currency. */
export function OutlookPage({ through, currency, bucket: address }: { through?: string; currency?: string; bucket?: string }) {
  const navigate = useNavigate()
  // A bucket id the server would refuse is not a slice: it is never sent, and the address is corrected below (the router keeps the raw value).
  const bucket = sliceBucket(address)
  const refusedBucket = address !== undefined && bucket === undefined
  useEffect(() => {
    if (refusedBucket) void navigate({ to: '/outlook', search: { ...(through ? { through } : {}), ...(currency ? { currency } : {}) }, replace: true })
  }, [refusedBucket, navigate, through, currency])
  const q = useOutlook(through, currency, bucket)
  const me = useMe()
  const grants = me.data?.grants
  const canReadOrganisation = holds(grants, 'organisation:read')
  // Without connections:read the server leaves every balance and account out; the page says so above the figures.
  const noBankRead = !!me.data && !holds(grants, 'connections:read')
  const buckets = useAllDefinitions('bucket', undefined, canReadOrganisation)
  // The rates page is administrator-only (D-FX-R): the totals above carry their own rates, so only the link depends on the grant.
  const canSeeRates = holds(grants, 'rates:read')
  const online = useOnline()
  // Income has no buckets, so a slice has no estimate (ADR-0127); neither has a caller who may not read income.
  const canEstimate = !bucket && holds(grants, 'income:read') && holds(grants, 'commitments:read')
  const month = through ?? me.data?.reporting?.today?.slice(0, 7)
  const estimate = useEstimate(month && monthEnd(month), currency, canEstimate && !!month)
  const items = useOutlookItems(month, bucket, !!month && holds(grants, 'commitments:read'))
  // Without a recorded income the page reads as the comparison alone: there is nothing to estimate from. That none comes
  // before the last day shown is another thing, so then the recorded ones are asked for.
  const inWindow = !!estimate.data?.currencies.some((c) => c.incomes.length > 0)
  const recorded = useIncomes(canEstimate && !!estimate.data && !inWindow)
  const expects = inWindow || !!recorded.data?.some((i) => !i.end_date || i.end_date >= estimate.data!.as_of)
  const estimated = canEstimate && expects ? estimate.data : undefined
  // All answers together, so that the page is not drawn once without the estimate and once with it.
  const waiting = [estimate, recorded].some((x) => x.isPending && x.fetchStatus === 'fetching')
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  const shownThrough = q.data?.window.through ?? through
  const search = (over: { through?: string; bucket?: string; currency?: string }) => {
    const t = 'through' in over ? over.through : through
    const c = 'currency' in over ? over.currency : currency
    const b = 'bucket' in over ? over.bucket : bucket
    return { ...(t ? { through: t } : {}), ...(c ? { currency: c } : {}), ...(b ? { bucket: b } : {}) }
  }
  const go = (over: { through?: string; bucket?: string; currency?: string }) => void navigate({ to: '/outlook', search: search(over) })
  const slice = q.data?.slice ?? null
  const bucketChoice = canReadOrganisation && (buckets.items.length > 0 || bucket) && (
    <BucketSelect value={bucket ?? ''} onChange={(v) => go({ bucket: v || undefined })}>
      <option value="">Everything (no slice)</option>
      {buckets.items.map((b) => (
        <option key={b.id} value={b.id}>
          {b.name}
          {b.archived ? ' (archived)' : ''}
        </option>
      ))}
    </BucketSelect>
  )
  const data = waiting ? undefined : q.data
  // Converting is only offered where it means something: more than one currency, or a conversion already asked for.
  const convertible = data ? [...new Set([...data.currencies.map((l) => l.currency), ...(data.converted ? [data.converted.currency] : []), ...(currency ? [currency] : [])])] : []
  const offerConvert = !!data && (data.currencies.length > 1 || !!currency)
  const reporting = me.data?.reporting?.currency
  const bank = useApplicationOff()
  const words = (d: Outlook): CurrencyWords => {
    const lines = balanceLines(d, reporting, bank)
    return {
      bank: (code) => {
        const l = d.currencies.find((x) => x.currency === code)
        return l && <BankLine l={l} data={d} line={lines.find((x) => x.currency === code)} bank={bank} />
      },
      notes: (l) => <ComparisonNotes l={l} data={d} />,
    }
  }

  const wide = useMediaQuery(WIDE)
  const beside = wide && !!data && !estimated && data.currencies.length === 1 && data.balances.shown && data.accounts.length > 0
  const firstMonth = data?.as_of.slice(0, 7)
  const quick = firstMonth ? ([[firstMonth, 'End of ' + monthLabel(firstMonth).split(' ')[0]], [shiftMonth(firstMonth, 1), 'End of ' + monthLabel(shiftMonth(firstMonth, 1)).split(' ')[0]], [shiftMonth(firstMonth, 2), 'Three months']] as const) : []
  const actions = (
    <>
      {data && shownThrough && (
        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
          <LabelledSelect label="Until" className="@max-[12.5rem]:basis-full" selectClassName={cn(NARROW_SELECT, 'tabular-nums')} value={shownThrough} onChange={(v) => go({ through: v })}>
            {throughMonths(data.as_of, shownThrough).map((m) => (
              <option key={m} value={m}>
                {monthEnd(m)}
              </option>
            ))}
          </LabelledSelect>
          {/* The last days asked for most often, one press away where there is room for them. */}
          <div role="group" aria-label="Until" className="inline-flex max-w-full flex-wrap gap-1 rounded-xl border border-border bg-muted p-1 max-sm:hidden">
            {quick.map(([m, label]) => (
              <button
                key={m}
                type="button"
                aria-pressed={shownThrough === m}
                onClick={() => go({ through: m })}
                className={cn(
                  'min-h-8 rounded-lg px-3 text-small font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-lg:min-h-11',
                  shownThrough === m ? 'border border-border-control bg-surface font-semibold text-foreground' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
      {offerConvert && (
        <LabelledSelect label="Convert to" className="max-sm:order-2 @max-[12.5rem]:flex-wrap" selectClassName={NARROW_SELECT} value={currency ?? data?.converted?.currency ?? ''} onChange={(v) => go({ currency: v || undefined })}>
          {!currency && !data?.converted && <option value="">Not converted</option>}
          {convertible.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </LabelledSelect>
      )}
      {data && bucketChoice}
      {/* An icon button below sm (its name stays "Refresh"), so the action row stays short on a phone. */}
      <Button variant="outline" className="max-sm:size-11 max-sm:px-0" onClick={() => void Promise.all([q.refetch(), items.refetch(), ...(canEstimate ? [estimate.refetch()] : [])])} disabled={q.isFetching || !online}>
        <RefreshCw aria-hidden className={'size-4' + (q.isFetching ? ' motion-safe:animate-spin' : '')} />
        <span className="max-sm:sr-only">{q.isFetching && data ? 'Refreshing…' : 'Refresh'}</span>
      </Button>
    </>
  )

  return (
    <section aria-labelledby="outlook-title">
      <PageHeader
        titleId="outlook-title"
        title="Outlook"
        description={
          <div className="space-y-1">
            <Caveat estimate={!!estimated} className="text-small" />
            {data && !estimated && <Description data={data} dataUpdatedAt={q.dataUpdatedAt} now={now} />}
          </div>
        }
        actions={actions}
      />
      <div className="space-y-4">
        {noBankRead && (
          <NoReadBand grant="connections:read" what="bank connections">
            Bank balances and accounts are not shown.
          </NoReadBand>
        )}
        {(q.status === 'pending' || (waiting && !!q.data)) && <LoadingState label="the outlook" />}
        {q.status === 'error' && !q.data &&
          (isNetworkError(q.error) ? (
            <DisconnectedState onRetry={() => void q.refetch()}>No outlook has loaded yet, so there is nothing to show.</DisconnectedState>
          ) : (
            <FailedState title="Could not load the outlook" error={q.error} onRetry={() => void q.refetch()} />
          ))}
        {q.status === 'error' && !q.data && bucket && (
          // A slice can fail on its own (a deleted bucket, no organisation:read): the way back to the whole outlook stays.
          <div data-testid="outlook-slice-failed" className="space-y-3 rounded-card border border-border bg-surface p-4 text-small shadow-card">
            <p>
              The slice for this bucket could not be loaded.{' '}
              <Link to="/outlook" search={search({ bucket: undefined })} className="font-medium text-link underline">
                Show the whole outlook
              </Link>
            </p>
            {bucketChoice}
          </div>
        )}
        {data && (
          <>
            <Freshness data={data} status={q.status} error={q.error} isFetching={q.isFetching} dataUpdatedAt={q.dataUpdatedAt} now={now} offline={!online} />
            {slice && (
              <section role="note" aria-label="This is a slice of the outlook" data-testid="outlook-slice" className="space-y-1 rounded-card border-2 border-dashed border-border-control bg-surface p-4 text-small">
                <p>
                  <StatusBadge status="stale" label="Slice" /> <strong>Only the bucket {slice.bucket.name}</strong>
                  {slice.bucket.archived ? ' (archived)' : ''}: {slice.commitment_count} {slice.commitment_count === 1 ? 'commitment' : 'commitments'} and {slice.account_count} {slice.account_count === 1 ? 'account' : 'accounts'}. Not the whole outlook.
                </p>
                <p className="text-muted-foreground">{slice.note}</p>
                <p>
                  <Link to="/outlook" search={search({ bucket: undefined })} className="font-medium text-link underline">
                    Show the whole outlook
                  </Link>
                </p>
              </section>
            )}
            <Disconnected data={data} />
            {data.currencies.length === 0 ? (
              <EmptyState id="outlook-empty" level={2} title="Nothing to compare yet">
                No commitment is still due in this window{data.balances.shown ? ' and no bank balance is counted' : ''}. Add commitments{data.balances.shown && (
                  <>
                    , or{' '}
                    <Link to="/connections" className="underline">
                      connect a bank on the Connections page
                    </Link>
                    ,
                  </>
                )}{' '}
                to see the outlook.
              </EmptyState>
            ) : estimated ? (
              <EstimateView estimate={estimated} outlook={data} items={items} words={words(data)} reporting={reporting} />
            ) : (
              <>
                {canEstimate && estimate.isError && (
                  <Section title="Estimate">
                    <FailedState bare title="The estimate is not loaded" error={estimate.error} onRetry={() => void estimate.refetch()}>
                      The figures below compare balances with recorded commitments only.
                    </FailedState>
                  </Section>
                )}
                {beside ? (
                  // One currency on a wide screen: its card and the accounts it counts side by side.
                  <div className="grid grid-cols-2 items-start gap-4">
                    <Currencies data={data} sliceName={slice?.bucket.name} reporting={reporting} items={items} words={words(data)} />
                    <Accounts data={data} sliceName={slice?.bucket.name} compact />
                  </div>
                ) : (
                  <Currencies data={data} sliceName={slice?.bucket.name} reporting={reporting} items={items} words={words(data)} />
                )}
                {canEstimate && recorded.isSuccess && <AddIncome canWrite={holds(grants, 'income:write')} />}
              </>
            )}
            {/* Under the cards, so the first card's three rows fit on a phone's first screen. */}
            {data.window.not_recorded_count > 0 && <NotRecorded n={data.window.not_recorded_count} />}
            {data.converted && convertedRelevant(data.converted) && (
              <Converted c={data.converted} accounts={data.accounts} hasLine={data.currencies.some((l) => l.currency === data.converted?.currency)} balancesShown={data.balances.shown} staleAfter={data.balances.stale_after_seconds} canSeeRates={canSeeRates} />
            )}
            {!beside && <Accounts data={data} sliceName={slice?.bucket.name} />}
            <About data={data} description={estimated && <Description data={data} dataUpdatedAt={q.dataUpdatedAt} now={now} />} />
          </>
        )}
      </div>
    </section>
  )
}

/** The accounts the figures leave out because of their bank (ADR-0112), above them and when there are none. */
function Disconnected({ data }: { data: Outlook }) {
  const notes = [
    leftOutNote(data, NOT_IN_BALANCE, countsInBalance(data)),
    leftOutNote(data, NOT_IN_OWED, isOwedPurpose),
  ].filter((n): n is string => !!n)
  if (notes.length === 0) return null
  return (
    <div data-testid="outlook-disconnected" className="space-y-1 rounded-card border border-border-control bg-surface px-4 py-3 text-small">
      {notes.map((n) => (
        <p key={n} className="[overflow-wrap:anywhere]">{n}</p>
      ))}
    </div>
  )
}

/** A native select with its visible label in front, pill-shaped like the other action-row controls (spec v2 6.6). */
// In an action row narrower than 12.5rem (a phone at 200 % text) the month select keeps its padding and chevron at their
// 100 % size, so the whole month name ("November 2026") fits the row at 320 px; its text still follows the text size.
const NARROW_SELECT = '@max-[12.5rem]:pl-[8px] @max-[12.5rem]:pr-[28px] @max-[12.5rem]:bg-size-[14px] @max-[12.5rem]:bg-position-[right_8px_center]'

function LabelledSelect({ label, value, onChange, children, className, labelClassName, selectClassName }: { label: string; value: string; onChange: (v: string) => void; children: ReactNode; className?: string; labelClassName?: string; selectClassName?: string }) {
  const id = useId()
  return (
    <span className={cn('inline-flex max-w-full min-w-0 items-center gap-2', className)}>
      <label htmlFor={id} className={cn('text-small whitespace-nowrap text-muted-foreground', labelClassName)}>
        {label}
      </label>
      <Select id={id} className={cn(PILLISH, selectClassName)} value={value} onChange={(e) => onChange(e.target.value)}>
        {children}
      </Select>
    </span>
  )
}

function BucketSelect({ value, onChange, children }: { value: string; onChange: (v: string) => void; children: ReactNode }) {
  return (
    <LabelledSelect label="Bucket" className="max-sm:order-2" value={value} onChange={onChange}>
      {children}
    </LabelledSelect>
  )
}

/**
 * The second line of the header: the window ("Everything still owed since your first commitment started (December
 * 2025), through November 2026"), the date the statuses are as of, and when this page last read them: "updated", as "fetched" means a fetch from a bank.
 */
function Description({ data, dataUpdatedAt, now }: { data: Outlook; dataUpdatedAt: number; now: number }) {
  return (
    <p className="text-small text-muted-foreground">
      <span data-testid="outlook-window">
        {data.window.from ? <>Everything still owed since your first commitment started ({monthLabel(data.window.from)}), through </> : <>Commitments counted through </>}
        <strong className="font-semibold text-foreground">{monthLabel(data.window.through)}</strong>
      </span>
      <span aria-hidden>{SEP}</span>
      <span>
        Statuses as of <DateText value={data.as_of} /> (reporting time zone)
      </span>
      <span aria-hidden>{SEP}</span>
      <span data-testid="outlook-updated">
        updated <RelativeTime value={new Date(dataUpdatedAt).toISOString()} now={now} />
      </span>
    </p>
  )
}

/**
 * Shown only when what is on screen may be out of date: offline, a failed refresh, a page left open past the stale
 * threshold, a refresh in flight, or occurrences left out by the 240-month cut. The normal case is said once, in the
 * header (as on the Monthly view).
 */
function Freshness(p: { data: Outlook; status: 'pending' | 'error' | 'success'; error: Error | null; isFetching: boolean; dataUpdatedAt: number; now: number; offline: boolean }) {
  const age = ageLabel(p.dataUpdatedAt, p.now)
  const failed = p.status === 'error'
  const stale = !failed && p.now - p.dataUpdatedAt > STALE_AFTER_MS
  if (!p.offline && !failed && !stale && !p.isFetching && !p.data.window.truncated) return null
  return (
    <section aria-label="Data freshness" className="space-y-1 rounded-card border border-border bg-surface px-4 py-3 text-small shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        {p.offline ? (
          <StatusBadge status="disconnected" label="Offline" />
        ) : failed ? (
          <StatusBadge status="error" label="Refresh failed" />
        ) : stale ? (
          <StatusBadge status="stale" label={'Stale, updated ' + age} />
        ) : null}
        {p.offline && <span>Showing the outlook updated {age}; Refresh is off until you're back online.</span>}
        {p.isFetching && <span role="status">Refreshing…</span>}
      </div>
      {failed && (
        <p role="alert">
          The latest refresh failed ({p.error?.message ?? 'request failed'}). You are looking at the last data received, updated {age}; it may be out of date.
        </p>
      )}
      {p.data.window.truncated && <p>Occurrences more than 240 months before the last month counted are not included.</p>}
    </section>
  )
}

function NotRecorded({ n }: { n: number }) {
  const one = n === 1
  return (
    <p data-testid="outlook-not-recorded" className="flex items-start gap-2 rounded-card border border-border bg-surface px-4 py-3 text-small text-muted-foreground shadow-card">
      <Info aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>
        {n} {one ? 'occurrence was' : 'occurrences were'} due before the {one ? 'commitment it belongs to was' : 'commitments they belong to were'} created, so {one ? 'it is' : 'they are'} left out of these figures. {one ? 'It shows' : 'They show'} as "not recorded" in the{' '}
        <Link to="/month" className="font-medium text-link underline">
          monthly view
        </Link>{' '}
        for the month {one ? 'it was' : 'they were'} due.
      </span>
    </p>
  )
}

function Currencies({ data, sliceName, reporting, items, words }: { data: Outlook; sliceName?: string; reporting?: string | null; items: ListProps['items']; words: CurrencyWords }) {
  // The reporting currency's card first, then the server's order; each card stands alone.
  const all = [...data.currencies].sort((a, b) => (a.currency === reporting ? -1 : b.currency === reporting ? 1 : 0))
  return (
    <section aria-labelledby="outlook-currencies" className="space-y-2">
      <h2 id="outlook-currencies" className="sr-only">
        By currency{sliceName ? ', bucket ' + sliceName + ' only' : ''}
      </h2>
      <ul className={cn('grid grid-cols-1 items-start gap-4', all.length > 1 && 'xl:grid-cols-2')}>
        {all.map((l) => (
          <li key={l.currency} data-testid={'outlook-' + l.currency} className="min-w-0 rounded-card border border-border bg-surface p-4 shadow-card sm:p-5">
            <h3 className="text-heading font-semibold">{l.currency}</h3>
            <p className="mb-2 text-xs text-muted-foreground">
              {l.balance ? 'Bank balance, ' + balanceCaption(data) : data.balances.shown ? 'No balance in ' + l.currency : 'Bank balance not shown'}. Each total opens to the list behind it.
            </p>
            <MadeOf bare l={l} now={words.bank(l.currency)} asOf={data.as_of} until={monthEnd(data.window.through)} items={items} />
            <Comparison bare l={l} title="" notes={<ComparisonNotes l={l} data={data} caveat={false} />} />
          </li>
        ))}
      </ul>
      {all.length > 1 && <p className="text-small text-muted-foreground">Each currency is compared on its own; amounts in different currencies are never added together here.</p>}
    </section>
  )
}

/** The way to an estimate for somebody who has recorded no income yet. */
function AddIncome({ canWrite }: { canWrite: boolean }) {
  return (
    <Section title="See the days ahead" className="border-dashed" bodyClassName="space-y-3 text-small text-muted-foreground">
      <p>Record the income you expect, such as a salary, and this page estimates the balance day by day, from salary to salary.</p>
      {canWrite && (
        <Button asChild variant="outline">
          <Link to="/commitments/income">Add expected income</Link>
        </Button>
      )}
    </Section>
  )
}

/** Under a balance: how many accounts it adds up, and the two dates of their data. */
function BankLine({ l, data, line, bank }: { l: OutlookCurrency; data: Outlook; line?: BalanceLine; bank: BankOff }) {
  if (!l.balance) return null
  const counted = data.accounts.filter((a) => a.counted && a.currency === l.currency)
  return (
    <span data-testid={'outlook-balance-meta-' + l.currency} className="[&_span.whitespace-nowrap]:whitespace-normal">
      {plural(l.account_count, 'account')}
      {SEP}
      {line ? (
        <FreshnessLine state={line.fetch} fetchedAt={line.fetchedAt} bankDate={line.bankDate} oldest={line.oldest} />
      ) : (
        <FreshnessLine state={accountsFetch(counted, bank)} fetchedAt={l.oldest_balance_obtained_at ?? undefined} bankDate={l.balance_as_of ?? undefined} />
      )}
    </span>
  )
}

/** What qualifies the comparison: payments recorded after the balance, data that is not fresh, payments not converted. */
function ComparisonNotes({ l, data, caveat = true }: { l: OutlookCurrency; data: Outlook; caveat?: boolean }) {
  const bank = useApplicationOff()
  const after = l.payments_after_balance && l.payments_after_balance.count > 0 ? l.payments_after_balance : null
  const note = l.balance && l.stale_account_count > 0 ? notFreshLabel(l.stale_account_count, l.account_count, data.balances.stale_after_seconds, notFreshStates(data.accounts, [l.currency], bank)) + '.' : null
  return (
    <div className="mt-3 space-y-2 empty:hidden">
      {after && (
        <p role="note" data-testid={'outlook-after-' + l.currency} className="flex items-start gap-1.5 rounded-md bg-status-stale-bg px-2 py-1.5 text-xs text-foreground">
          <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-status-stale" />
          <span className="@container min-w-0 flex-1">
            <strong className="font-semibold">This difference may be too high.</strong> {after.count} {after.count === 1 ? 'payment' : 'payments'} (<Money amount={after.amount.amount} currency={after.amount.currency} size="inline" fit wrapCode />) recorded as paid after this balance's date {after.count === 1 ? 'is' : 'are'} already off "still due" but may not be in the bank balance yet. The balance is shown as the bank reported it.
          </span>
        </p>
      )}
      {note && (
        <p data-testid={'outlook-stale-' + l.currency} className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <History aria-hidden className="mt-0.5 size-3.5 shrink-0 text-status-stale" />
          <span>{note}</span>
        </p>
      )}
      {l.unconverted_evidence_count > 0 && <p className="text-xs text-muted-foreground">{l.unconverted_evidence_count} occurrence(s) have payments in another currency, which are not counted here.</p>}
      {caveat && <Caveat />}
    </div>
  )
}

function rateText(r: ExchangeRate): string {
  return '1 ' + r.base + ' = ' + r.value + ' ' + r.quote + ', rate of ' + r.date + ' from ' + r.provider + ' (' + r.source + '), retrieved ' + utcStamp(r.retrieved_at)
}

/**
 * Whether the converted section says anything the cards do not (spec v2 6.6, "only when relevant"): it converts at
 * least one other currency, or it has to say which currencies it could not convert. When everything is already in one
 * currency it would only repeat that card, so it is left out.
 */
export function convertedRelevant(c: OutlookConverted): boolean {
  return c.included.some((u) => u.rate) || c.excluded.length > 0
}

const DASHED = 'border-2 border-dashed border-border-control shadow-none'

function Approx({ m }: { m: MoneyT }) {
  return (
    <>
      <span aria-hidden className="mr-1 text-muted-foreground">
        ≈
      </span>
      <span className="sr-only">About </span>
      <Money amount={m.amount} currency={m.currency} size="row" fit />
    </>
  )
}

function Converted({ c, accounts, hasLine, balancesShown, staleAfter, canSeeRates }: { c: OutlookConverted; accounts: OutlookAccount[]; hasLine: boolean; balancesShown: boolean; staleAfter: number | null; canSeeRates: boolean }) {
  const bank = useApplicationOff()
  const title = 'Converted to ' + c.currency + ' (secondary)'
  // Nothing besides the reporting currency converts: the figures would only repeat that currency's card, and beside
  // the list of what is left out they could be read as a total across currencies. Show the explanation alone.
  if (c.included.every((u) => !u.rate)) {
    return (
      <Section title={title} className={DASHED} bodyClassName="space-y-2 text-small">
        <div role="note" className="space-y-2" data-testid="outlook-converted-none">
          <p>
            <StatusBadge status="stale" label="No converted total" />{' '}
            {hasLine ? (
              <>No total in {c.currency} is shown, because no other currency could be converted. The {c.currency} figures above are the only {c.currency} amounts; the others are not included:</>
            ) : (
              <>No total in {c.currency} is shown, because no currency could be converted to {c.currency}. There are no {c.currency} amounts on this page; the others are not included:</>
            )}
          </p>
          <ul className="space-y-1 text-muted-foreground">
            {c.excluded.map((x) => (
              <li key={x.currency}>
                {x.currency}: {EXCLUDED_REASON[x.reason] ?? x.reason}
                {x.rate ? ' (' + rateText(x.rate) + ')' : ''}.
              </li>
            ))}
          </ul>
        </div>
        {canSeeRates && (
          <p className="text-xs text-muted-foreground" data-testid="outlook-rates-link">
            See all{' '}
            <Link to="/settings/exchange-rates" className="font-medium text-link underline">
              cached exchange rates
            </Link>{' '}
            and when they were retrieved.
          </p>
        )}
      </Section>
    )
  }
  const rows: [string, MoneyT, string?][] = []
  if (balancesShown) rows.push(['Bank balances', c.balance ?? { amount: '', currency: c.currency }])
  rows.push(['Commitments still due', c.still_due], ['Overdue (past original due date)', c.overdue])
  if (c.pending_payments && !isZeroAmount(c.pending_payments.amount)) rows.push(['Paid, taken off the balance', c.pending_payments])
  if (c.planned_total) rows.push(['Planned to be paid through the selected month, converted', c.planned_total, 'outlook-converted-planned'])
  if (c.balance_less_still_due) rows.push(['Balance minus commitments still due', c.balance_less_still_due])
  return (
    <Section title={title} className={DASHED} bodyClassName="@container space-y-3 text-small">
      <p className="text-muted-foreground">
        An approximation for orientation: each currency is converted at its latest acceptable exchange rate and rounded to {c.currency}. The figures by currency above are the reference. Deferred, fee and missed-plan figures are shown per currency only.
      </p>
      {!c.complete && (
        <div role="note" className="flex flex-wrap items-start gap-2">
          <StatusBadge status="stale" label="Incomplete" />
          <ul className="space-y-1">
            {c.excluded.map((x) => (
              <li key={x.currency}>
                {x.currency} is not included: {EXCLUDED_REASON[x.reason] ?? x.reason}
                {x.rate ? ' (' + rateText(x.rate) + ')' : ''}.
              </li>
            ))}
          </ul>
        </div>
      )}
      {balancesShown && c.stale_balance_account_count > 0 && (
        <div role="note" className="flex flex-wrap items-center gap-2">
          <StatusBadge status="stale" label={notFreshLabel(c.stale_balance_account_count, c.balance_account_count, staleAfter, notFreshStates(accounts, c.included.map((u) => u.currency), bank))} />
          <span>The bank balances below include data that is not fresh.</span>
        </div>
      )}
      <dl className="grid max-w-xl grid-cols-1 gap-x-4 gap-y-1 @min-[16rem]:grid-cols-[minmax(0,1fr)_auto]">
        {rows.map(([label, m, testId]) => (
          <Fragment key={label}>
            <dt data-testid={testId}>{label}</dt>
            <dd className={FIGURE}>{m.amount ? <Approx m={m} /> : <span className="text-muted-foreground">None included</span>}</dd>
          </Fragment>
        ))}
      </dl>
      {c.included.some((u) => u.rate) && (
        <ul className="space-y-1 text-xs text-muted-foreground" aria-label="Exchange rates used">
          {c.included
            .filter((u) => u.rate)
            .map((u) => (
              <li key={u.currency}>
                {rateText(u.rate!)}
                {u.refresh_failed ? '; the latest refresh failed, so the cached rate was used' : ''}.
              </li>
            ))}
        </ul>
      )}
      {canSeeRates && (
        <p className="text-xs text-muted-foreground" data-testid="outlook-rates-link">
          Every rate used above shows its date and age. See all{' '}
          <Link to="/settings/exchange-rates" className="font-medium text-link underline">
            cached exchange rates
          </Link>{' '}
          and when they were retrieved.
        </p>
      )}
    </Section>
  )
}

/** The bank's reading of one account in words, under its freshness: each balance with its type and bank date. */
function AccountBalances({ a }: { a: OutlookAccount }) {
  if (a.balances.length === 0) return <span className="text-muted-foreground">No balance reported</span>
  const several = a.balances.length > 1
  return (
    <ul className="space-y-0.5">
      {a.balances.map((b) => (
        <li key={b.amount.currency + b.type}>
          <Money amount={b.amount.amount} currency={b.amount.currency} size="row" fit alignEnd className="font-medium" />
          <span className="block text-xs text-muted-foreground">
            {b.type}
            {several && b.reference_date ? <>, <DateText value={b.reference_date} /></> : null}
            <span className="sr-only">
              , obtained <time dateTime={b.obtained_at}>{utcStamp(b.obtained_at)}</time>
            </span>
          </span>
        </li>
      ))}
    </ul>
  )
}

function bankDateOf(a: OutlookAccount): string | undefined {
  return a.balances.map((b) => b.reference_date).filter((d): d is string => !!d).sort()[0]
}

function AccountPurposeCell({ a }: { a: OutlookAccount }) {
  if (!a.purpose) return <span className="text-muted-foreground">Not reported</span>
  const typed = { provider_account_type: a.provider_account_type ?? null, purpose_source: a.purpose_source ?? 'provider' }
  return (
    <span className="flex flex-col items-start gap-0.5">
      <span className="flex flex-wrap items-center gap-1.5">
        <span className="font-medium">{purposeLabel(a.purpose)}</span>
        {a.purpose_source === 'user' && <CorrectionChip bankValue={bankTypeText(typed)}>Set by you</CorrectionChip>}
      </span>
      <span className="text-xs text-muted-foreground">{bankTypeText(typed)}</span>
    </span>
  )
}

function CountedCell({ a }: { a: OutlookAccount }) {
  if (a.counted) {
    return (
      <span className="inline-flex items-center gap-1.5 font-medium text-status-paid">
        <CircleCheck aria-hidden className="size-3.5 shrink-0" />
        Counted
      </span>
    )
  }
  return <span className="text-muted-foreground">{a.not_counted_reason ? NOT_COUNTED[a.not_counted_reason] : 'Not counted.'}</span>
}

function AccountFreshness({ a, bank, wrap = false }: { a: OutlookAccount; bank: BankOff; wrap?: boolean }) {
  return (
    <span className={cn('block text-xs text-muted-foreground', wrap && '[&_span.whitespace-nowrap]:whitespace-normal')}>
      <FreshnessLine state={accountsFetch([a], bank)} fetchedAt={a.freshness.last_success_at ?? undefined} bankDate={bankDateOf(a)} leadingState />
    </span>
  )
}

/**
 * "Accounts counted" (spec v2 6.6, v1 4.2): every account the outlook reports, with its purpose (a purpose you set is a
 * correction beside the bank's type), the two clocks, the balances as the bank reported them and whether the balance
 * above counts it, with the reason when not. A table from lg, one row per account below it.
 */
function Accounts({ data, sliceName, compact = false }: { data: Outlook; sliceName?: string; /** Beside a currency's card, where the table has no room. */ compact?: boolean }) {
  const desktop = useMediaQuery(DESKTOP)
  const bank = useApplicationOff()
  if (!data.balances.shown) return null
  const title = sliceName ? 'Accounts counted in the bucket ' + sliceName : 'Accounts counted'
  const n = data.accounts.length
  // The heading counts what the balance above counts (the server's counted flag), as the card's "N accounts" does;
  // the accounts left out are still listed below with their reason.
  const counted = data.accounts.filter((a) => a.counted).length
  return (
    <Section title={title} count={n > 0 ? counted : undefined} flush={n > 0} bodyClassName={n > 0 ? 'pb-2' : undefined}>
      {n === 0 ? (
        <p className="text-small text-muted-foreground">{sliceName ? 'No bank account is in this bucket, so no balance is compared in this slice.' : 'No bank account is connected, so no balance is compared.'}</p>
      ) : desktop && !compact ? (
        <SideScroll label={title} cue="Scroll sideways for every column" className="focus-visible:-outline-offset-2" cueClassName="px-5">
          <table className="w-full text-left text-small">
            <thead className="border-y border-border">
              <tr className="text-label font-semibold tracking-wider text-muted-foreground uppercase">
                <th scope="col" className="py-2 pr-3 pl-5 font-semibold">
                  Account
                </th>
                <th scope="col" className="px-3 py-2 font-semibold">
                  Purpose
                </th>
                <th scope="col" className="px-3 py-2 font-semibold">
                  Bank data
                </th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">
                  Balance
                </th>
                <th scope="col" className="py-2 pr-5 pl-3 font-semibold">
                  In the balance above
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {data.accounts.map((a) => (
                <tr key={a.id} data-testid={'account-' + a.id} className="align-top">
                  <td className="py-3 pr-3 pl-5">
                    <span className="block font-medium break-words">{a.name || 'Unnamed account'}</span>
                    <span className="block text-xs text-muted-foreground">{a.institution}</span>
                  </td>
                  <td className="px-3 py-3">
                    <AccountPurposeCell a={a} />
                  </td>
                  <td className="px-3 py-3">
                    <AccountFreshness a={a} bank={bank} />
                  </td>
                  <td className="px-3 py-3 text-right">
                    <AccountBalances a={a} />
                  </td>
                  <td className="max-w-64 py-3 pr-5 pl-3">
                    <CountedCell a={a} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </SideScroll>
      ) : (
        <ul className="divide-y divide-border border-t border-border">
          {data.accounts.map((a) => (
            <li key={a.id} data-testid={'account-' + a.id} className="@container space-y-2 px-4 py-3 text-small">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <span className="min-w-0">
                  <span className="block font-medium break-words">{a.name || 'Unnamed account'}</span>
                  <span className="block text-xs text-muted-foreground">{a.institution}</span>
                </span>
                <span className="text-right">
                  <AccountBalances a={a} />
                </span>
              </div>
              <AccountPurposeCell a={a} />
              <AccountFreshness a={a} bank={bank} wrap />
              <p>
                <CountedCell a={a} />
              </p>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

/** The server's own notes on what these figures are, at the foot of the page (v1 4.2 "AboutThis"). */
function About({ data, description }: { data: Outlook; description?: ReactNode }) {
  return (
    <Section title="About these figures" bodyClassName="space-y-2 text-small text-muted-foreground">
      {description}
      <p data-testid="outlook-notice">{data.notice}</p>
      <p>{data.balances.note}</p>
    </Section>
  )
}

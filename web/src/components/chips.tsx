import type { ComponentType, ReactNode } from 'react'
import { CircleCheck, Hand, History, Link2Off, OctagonX, PenLine, PowerOff, Sparkles, CircleHelp, Unplug, FileQuestion, CircleEllipsis } from 'lucide-react'
import { cn } from '@/lib/utils'
import { STATUSES, paymentView, type StatusDisplayProps } from '@/components/status-badge'
import { RelativeTime } from '@/components/relative-time'
import { DateText } from '@/components/formatted'
import { SEP, formatAmount } from '@/lib/format'
import { bankDateLagDays, parseBankDate, parseFetchedAt, readFreshness, shownState, UNKNOWN_REASON, type FetchState, type FreshReading } from '@/lib/freshness'
import { useReportingZone } from '@/lib/reporting-zone'

type IconType = ComponentType<{ className?: string; 'aria-hidden'?: boolean }>

// rounded-chip (half of h-6): a pill on one line, and a rounded box rather than an oval when a chip's words wrap.
const PILL = 'inline-flex h-6 max-w-full items-center gap-1 rounded-chip px-2 text-label font-semibold whitespace-nowrap'

/** A neutral pill (h-6, rounded-chip): a count, a filter value, "Own transfer". Optional icon before the words. */
export function Chip({ icon: Icon, className, children }: { icon?: IconType; className?: string; children: ReactNode }) {
  return (
    <span data-chip className={cn(PILL, 'bg-muted text-muted-foreground', className)}>
      {Icon && <Icon aria-hidden className="size-3 shrink-0" />}
      {children}
    </span>
  )
}

const TINT: Record<string, string> = {
  paid: 'bg-status-paid-bg text-status-paid',
  upcoming: 'bg-status-upcoming-bg text-status-upcoming',
  overdue: 'bg-status-overdue-bg text-status-overdue',
  deferred: 'bg-status-deferred-bg text-status-deferred',
  stale: 'bg-status-stale-bg text-status-stale',
  error: 'bg-status-error-bg text-status-error',
  none: 'bg-muted text-muted-foreground',
}

/**
 * A commitment status or data state as B's tinted pill: the same icon and words as StatusBadge, on the status tint.
 * Use it in cards and feeds; StatusBadge (bordered tiers) stays for dense tables. Never colour alone.
 */
export function StatusPill({ status, timing, label, icon, size = 'sm', className }: StatusDisplayProps & { icon?: IconType; size?: 'xs' | 'sm' }) {
  const view = paymentView(status, timing)
  const { label: fallback, Icon: own, color } = STATUSES[view.status] as { label: string; Icon: IconType; color: string }
  const Icon = icon ?? own
  return (
    <span data-chip data-status={status} className={cn(PILL, size === 'xs' && 'h-5 px-1.5', TINT[color], className)}>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {label ?? view.label ?? fallback}
    </span>
  )
}

/**
 * A change you made (manual payment, override, category, purpose, transfer mark): dashed violet with a pen (set) or
 * a hand (recorded by you). It sits beside the bank value, never in its place; `bankValue` goes in the tooltip.
 */
export function CorrectionChip({
  children,
  kind = 'set',
  bankValue,
  className,
}: {
  children: ReactNode
  kind?: 'set' | 'recorded'
  bankValue?: string
  className?: string
}) {
  const Icon = kind === 'set' ? PenLine : Hand
  return (
    <span
      data-chip
      title={bankValue ? `Set by you; the bank reported ${bankValue}` : undefined}
      className={cn(PILL, 'border border-dashed border-manual bg-transparent text-manual', className)}
    >
      <Icon aria-hidden className="size-3" />
      {children}
      <span className="sr-only">{kind === 'set' ? ' (set by you)' : ' (recorded by you)'}</span>
    </span>
  )
}

/** A suggestion that is not a payment until you confirm it: dashed blue, Sparkles, phrased as a question. */
export function SuggestionChip({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span data-chip className={cn(PILL, 'border border-dashed border-status-upcoming bg-transparent text-status-upcoming', className)}>
      <Sparkles aria-hidden className="size-3" />
      Review: {children}?
    </span>
  )
}

const FETCH: Record<Exclude<FetchState, 'fresh'>, { label: string; Icon: IconType; tone: string }> = {
  stale: { label: 'Stale', Icon: History, tone: TINT.stale! },
  failed: { label: 'Refresh failed', Icon: OctagonX, tone: TINT.error! },
  reconnect: { label: 'Reconnect needed', Icon: Link2Off, tone: TINT.error! },
  disconnected: { label: 'Disconnected', Icon: Unplug, tone: TINT.stale! },
  application_off: { label: 'Application off', Icon: PowerOff, tone: TINT.stale! },
  bank_loading: { label: UNKNOWN_REASON.loading.label, Icon: CircleEllipsis, tone: TINT.none! },
  bank_unreadable: { label: UNKNOWN_REASON.unreadable.label, Icon: FileQuestion, tone: TINT.stale! },
  never: { label: 'Not fetched yet', Icon: CircleHelp, tone: TINT.none! },
}

// A fetch in the fresh state that is still not shown as Fresh, and why (fail closed: unknown is never Fresh).
const NOT_FRESH: Record<Exclude<FreshReading, 'fresh'>, { label: string; Icon: IconType }> = {
  'old-bank-date': { label: 'Old bank date', Icon: History },
  'no-fetch-time': { label: 'Fetch time unknown', Icon: CircleHelp },
  'bad-bank-date': { label: 'Bank date unknown', Icon: CircleHelp },
}

// A freshness pill's words wrap inside it where they are wider than the card (320 px at 200 % text). Its icon and words
// are one run (a span), so the icon shares a line with the first word where the two fit; a first word too wide for that
// ("Disconnected") still goes under it. The icon's size and offset are in em: 14 px and -3 px at the label size.
const WRAPS = 'h-auto min-h-6 py-0.5 flex-wrap whitespace-normal'
const ICON_RUN = 'mr-1 inline size-[calc(14em/11)] align-[calc(-3em/11)]'

/**
 * Our fetch state as a pill: "Fresh" (only when the bank date is also recent), "Stale · fetched 3 days ago", "Refresh
 * failed", "Reconnect needed", "Disconnected", "Application off" or "Not fetched yet"; a fresh fetch that cannot be shown as Fresh says
 * why ("Old bank date", "Fetch time unknown", "Bank date unknown"). The bank's own date is never folded into it.
 */
export function FreshnessChip({ state: given, fetchedAt, bankDate, now, timeZone, hideFresh }: { state: FetchState; fetchedAt?: string; bankDate?: string; now?: number; timeZone?: string; hideFresh?: boolean }) {
  const ctxZone = useReportingZone()
  const state = shownState(given, fetchedAt, bankDate, timeZone ?? ctxZone)
  if (state === 'fresh') {
    const reading = readFreshness(fetchedAt, bankDate, timeZone ?? ctxZone)
    if (reading === 'fresh') {
      // hideFresh: a line beside the chip already says Fresh, so only a state that is not fresh needs the chip.
      if (hideFresh) return null
      return (
        <span data-chip className={cn(PILL, WRAPS, TINT.paid)}>
          <span className="min-w-0">
            <CircleCheck aria-hidden className={ICON_RUN} />
            Fresh
          </span>
        </span>
      )
    }
    const n = NOT_FRESH[reading]
    return (
      <span data-chip className={cn(PILL, WRAPS, TINT.stale)}>
        <span className="min-w-0">
          <n.Icon aria-hidden className={ICON_RUN} />
          {n.label}
        </span>
      </span>
    )
  }
  const f = FETCH[state]
  const fetched = state === 'stale' && parseFetchedAt(fetchedAt) !== undefined
  return (
    <span data-chip className={cn(PILL, WRAPS, f.tone)}>
      <span className="min-w-0">
        <f.Icon aria-hidden className={ICON_RUN} />
        {f.label}
        {fetched && ' · fetched '}
      </span>
      {fetched && <RelativeTime value={fetchedAt!} now={now} />}
    </span>
  )
}

/**
 * The two clocks as one quiet line (spec v2 3.3): "fetched 18 h ago · bank date 2026-11-17 · ✓ Fresh", or, when the
 * bank date is more than three days behind the fetch, "fetched 12 min ago · bank date 2020-07-07 · 1 607 days old"
 * with no "Fresh". A non-fresh fetch shows its state in words instead.
 */
export function FreshnessLine({
  state: given,
  fetchedAt,
  bankDate,
  now,
  timeZone,
  className,
  oldest = false,
  withState = true,
  leadingState = false,
  stackBankDate = false,
}: {
  state: FetchState
  fetchedAt?: string
  bankDate?: string
  now?: number
  timeZone?: string
  className?: string
  /** The date is the oldest of several accounts' bank dates (spec v2 3.3: a rollup says "oldest bank date"). */
  oldest?: boolean
  /** False when a FreshnessChip beside the line already names the state, so "Fresh" or "Stale" is not said twice. */
  withState?: boolean
  /** The state comes first, as one unit with the clocks: "✓ fetched 18 h ago · bank date …" (the word Fresh is read out, not shown). */
  leadingState?: boolean
  /** The bank date goes on a line of its own, so the two clocks never break apart mid-phrase in a narrow tile. */
  stackBankDate?: boolean
}) {
  const ctxZone = useReportingZone()
  const zone = timeZone ?? ctxZone
  const state = shownState(given, fetchedAt, bankDate, zone)
  const validFetch = parseFetchedAt(fetchedAt) !== undefined
  const validBank = parseBankDate(bankDate) !== undefined
  const reading = readFreshness(fetchedAt, bankDate, zone)
  const parts: ReactNode[] = []
  if (validFetch) parts.push(<span key="f" className="whitespace-nowrap">fetched <RelativeTime value={fetchedAt!} now={now} /></span>)
  if (validBank) parts.push(<span key="b" className="whitespace-nowrap">{oldest ? 'oldest bank date' : 'bank date'} <DateText value={bankDate!} /></span>)
  // The bank date's age is said for every fetch state, so a stale or failed balance still shows how old its data is. A
  // fresh fetch with an old bank date says the age in the state's place (below), so it is not repeated there.
  if (reading === 'old-bank-date' && state !== 'fresh') {
    parts.push(<span key="a" className="text-nowrap">{formatAmount(String(bankDateLagDays(fetchedAt, bankDate, zone)))} days old</span>)
  }
  // The state is one block with its icon hung at the left: it moves to the next line as a whole, and its words wrap only
  // where the block alone is too wide (320 px at 200 % text). Without withState a chip beside the line names it.
  if (!withState) {
    // nothing: the state is the chip's
  } else if (state === 'fresh' && reading === 'fresh') {
    parts.push(
      <span key="s" className="text-nowrap text-status-paid">
        <CircleCheck aria-hidden className="mr-1 inline size-3.5 align-[-2px]" />
        {leadingState ? <span className="sr-only">Fresh, </span> : 'Fresh'}
      </span>,
    )
  } else if (state === 'fresh' && reading === 'old-bank-date') {
    parts.push(<span key="s" className="text-nowrap">{formatAmount(String(bankDateLagDays(fetchedAt, bankDate, zone)))} days old</span>)
  } else if (state === 'fresh') {
    parts.push(
      <span key="s" className="text-nowrap text-status-stale">
        <CircleHelp aria-hidden className="mr-1 inline size-3.5 align-[-2px]" />
        {reading === 'no-fetch-time' ? 'fetch time unknown' : 'bank date unknown'}
      </span>,
    )
  } else {
    const f = FETCH[state]
    parts.push(
      <span key="s" className={cn('relative inline-block max-w-full pl-4.5 align-top', state === 'never' || state === 'bank_loading' ? '' : state === 'reconnect' || state === 'failed' ? 'text-status-error' : 'text-status-stale')}>
        <f.Icon aria-hidden className="absolute top-[calc(0.5lh-0.4375rem)] left-0 size-3.5" />
        {f.label}
      </span>,
    )
  }
  // Leading: the state's icon (and word, unless Fresh) goes in front, with no separator after a bare icon.
  // "1 607 days old" has no icon and stays last.
  const lead = leadingState && withState && parts.length > 0 && !(state === 'fresh' && reading === 'old-bank-date')
  const ordered = lead ? [parts[parts.length - 1]!, ...parts.slice(0, -1)] : parts
  const bare = lead && state === 'fresh' && reading === 'fresh'
  const bankAt = validBank ? ordered.findIndex((p) => (p as { key?: string }).key === 'b') : -1
  return (
    <span className={className}>
      {ordered.flatMap((p, i) => {
        if (i === bankAt && stackBankDate) return [<span key="bb" className="block">{p}</span>]
        if (i === 0) return [p]
        if (i === 1 && bare) return [p]
        return [<span key={'d' + i} aria-hidden>{SEP}</span>, p]
      })}
    </span>
  )
}

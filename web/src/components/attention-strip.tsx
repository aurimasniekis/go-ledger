import { useId, type ComponentType, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { ArrowLeftRight, Banknote, BellRing, CalendarClock, ChevronRight, CircleCheck, History, Link2, Link2Off, Sparkles, TriangleAlert, Unplug } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Money } from '@/components/money'
import { RelativeTime } from '@/components/relative-time'
import { Skeleton } from '@/components/skeleton'
import type { AttentionChip, AttentionKind, AttentionTone } from '@/features/home/home-model'

type IconType = ComponentType<{ className?: string; 'aria-hidden'?: boolean }>

const ICON: Record<AttentionKind, IconType> = {
  'needs-review': Link2Off,
  overdue: TriangleAlert,
  suggested: Link2,
  income: Banknote,
  reconnect: Unplug,
  'stale-bank': History,
  consent: CalendarClock,
  unmatched: ArrowLeftRight,
  suggestions: Sparkles,
  alert: BellRing,
}
const BOX: Record<AttentionTone, string> = {
  error: 'bg-status-error-bg text-status-error',
  overdue: 'bg-status-overdue-bg text-status-overdue',
  upcoming: 'bg-status-upcoming-bg text-status-upcoming',
  stale: 'bg-status-stale-bg text-status-stale',
  neutral: 'bg-surface text-muted-foreground',
}

/**
 * "Needs attention" (spec v2 5.3 W0): one link per thing that needs the person, most urgent first, each with a tone
 * icon and words (never colour alone). From lg the links are pills in a strip with the heading on the left; below lg
 * they are full-width 44 px rows in a card. The count is the number of links. With nothing to show it says so.
 * `now` fixes the clock for the gallery.
 */
export function AttentionStrip({
  chips,
  loading = false,
  failed,
  className,
  now,
}: {
  chips: AttentionChip[]
  loading?: boolean
  /** Shown instead of the links when the counts could not be loaded (a FailedState). */
  failed?: ReactNode
  className?: string
  now?: number
}) {
  const id = useId()
  const urgent = chips.some((c) => c.tone === 'error' || c.tone === 'overdue')
  return (
    <section
      aria-labelledby={id}
      data-testid="attention-strip"
      className={cn('min-w-0 rounded-card border border-border bg-surface p-4 shadow-card sm:p-5 lg:flex lg:items-start lg:gap-4 lg:px-5 lg:py-3.5', className)}
    >
      <div className="mb-3 flex shrink-0 items-center gap-2 lg:mb-0 lg:min-h-9">
        <h2 id={id} className="text-heading font-semibold">
          Needs attention
        </h2>
        {chips.length > 0 && (
          <span
            className={cn(
              'grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-label font-semibold',
              urgent ? 'bg-status-overdue text-status-strong-foreground' : 'bg-status-upcoming-bg text-status-upcoming',
            )}
          >
            {chips.length}
            <span className="sr-only">{chips.length === 1 ? ' item' : ' items'}</span>
          </span>
        )}
      </div>
      {failed ? (
        <div className="min-w-0 flex-1">{failed}</div>
      ) : loading ? (
        <div role="status" className="flex flex-1 flex-wrap gap-2">
          <span className="sr-only">Loading what needs attention…</span>
          <Skeleton className="h-9 w-56 rounded-xl" />
          <Skeleton className="h-9 w-44 rounded-xl" />
          <Skeleton className="h-9 w-52 rounded-xl" />
        </div>
      ) : chips.length === 0 ? (
        <p className="inline-flex min-h-9 items-center gap-2 rounded-xl bg-muted px-3 text-small font-medium text-muted-foreground">
          <CircleCheck aria-hidden className="size-4 text-status-paid" />
          Nothing needs you right now
        </p>
      ) : (
        // A size container: narrower than 15rem (a phone at 200 % text) a row drops its icon box, as the Transactions feed
        // drops its initials, so the words keep the width; the chevron stays.
        <ul className="-mx-1 min-w-0 flex-1 divide-y divide-border @container lg:mx-0 lg:flex lg:flex-wrap lg:gap-2 lg:divide-y-0">
          {chips.map((c) => {
            const Icon = ICON[c.kind]
            return (
              <li key={c.key} data-kind={c.kind} className="min-w-0">
                <Link
                  to={c.to}
                  search={(c.search ?? {}) as never}
                  className={cn(
                    'group flex min-h-11 w-full items-center gap-2.5 rounded-xl px-1 py-1.5 text-small font-medium text-foreground hover:bg-muted',
                    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                    'lg:min-h-9 lg:w-auto lg:bg-muted lg:py-1 lg:pr-2 lg:pl-1.5 lg:hover:bg-secondary',
                  )}
                >
                  <span aria-hidden className={cn('grid size-7 shrink-0 place-items-center rounded-lg @max-[15rem]:hidden', BOX[c.tone])}>
                    <Icon aria-hidden className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1 break-words">
                    {c.text}
                    {c.amount && (
                      <>
                        {/* In a narrow row (@max-[15rem]) the separator goes and the amount takes its own line: a dot alone never does. */}
                        {' '}
                        <span className="@max-[15rem]:hidden">·</span>
                        {' '}
                        {/* On its own line the amount's box is the text's width, which the amount fits (Money, `fit`). */}
                        <span className="@max-[15rem]:@container @max-[15rem]:block">
                          <Money amount={c.amount.amount} currency={c.amount.currency} size="row" wrapCode fit className="font-medium" />
                        </span>
                      </>
                    )}
                    {c.since && (
                      <>
                        {' '}
                        <RelativeTime value={c.since} now={now} />
                      </>
                    )}
                  </span>
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

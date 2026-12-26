import { useId, type ComponentType, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { IconBox } from '@/components/card'
import { STATUSES } from '@/components/status-badge'

export type Tone = 'neutral' | 'primary' | 'paid' | 'upcoming' | 'overdue' | 'stale' | 'error'

// The tone colours only the icon box or the dot, never the number (spec v2 2.4): a figure is not good or bad by colour.
const TONE_BOX: Record<Tone, string> = {
  neutral: 'bg-muted text-foreground',
  primary: 'bg-secondary text-secondary-foreground',
  paid: 'bg-status-paid-bg text-status-paid',
  upcoming: 'bg-status-upcoming-bg text-status-upcoming',
  overdue: 'bg-status-overdue-bg text-status-overdue',
  stale: 'bg-status-stale-bg text-status-stale',
  error: 'bg-status-error-bg text-status-error',
}
const TONE_DOT: Record<Tone, string> = {
  neutral: 'bg-muted-foreground',
  primary: 'bg-primary',
  paid: 'bg-status-paid',
  upcoming: 'bg-chart-1',
  overdue: 'bg-status-overdue',
  stale: 'bg-status-stale',
  error: 'bg-status-error',
}

type IconType = ComponentType<{ className?: string; 'aria-hidden'?: boolean }>

// A status tone takes its icon from the status map the chips and badges use, so the shapes cannot drift apart
// (Overdue a triangle, Stale History, Error OctagonX). An explicit icon (Money in's arrow) still wins.
const TONE_ICON: Partial<Record<Tone, IconType>> = {
  paid: STATUSES.paid.Icon,
  upcoming: STATUSES.upcoming.Icon,
  overdue: STATUSES.overdue.Icon,
  stale: STATUSES.stale.Icon,
  error: STATUSES.error.Icon,
}

/**
 * A KPI tile (spec v2 2.4). `hero` is the Balance card: a card-title heading with an optional caption ("day-to-day
 * accounts"), a hero Money figure, then its caveat and the two-clock freshness line, and room for sub-wells.
 * `small` is a figure tile: an icon box (or an 8 px dot) with a 13 px muted label and caption, a tile Money figure,
 * a sub-line and an optional footer (bars, a second currency) under a hairline.
 * There is no client-computed change chip: a comparison is the server's own previous-period figure, shown as the
 * sub-line ("1-18 Oct: 3 342.00 EUR"), never a percentage or difference worked out here.
 * The label is the region's heading, so each tile is reachable by heading and landmark navigation.
 */
export function StatTile({
  variant = 'small',
  label,
  caption,
  icon,
  dot,
  tone = 'primary',
  value,
  sub,
  action,
  footer,
  children,
  level = 2,
  className,
}: {
  variant?: 'hero' | 'small'
  label: ReactNode
  /** A short qualifier under or after the label ("Nov so far", "day-to-day accounts"). */
  caption?: ReactNode
  /** The icon in the box. Defaults to the status icon for a status tone; neutral and primary tones need one to show a box. */
  icon?: IconType
  /** An 8 px status dot before the label, instead of an icon box. Pair it with words in the label. */
  dot?: boolean
  tone?: Tone
  /** The figure, usually a <Money size="hero"> or <Money size="tile">. */
  value: ReactNode
  /** Lines under the figure: caveat, freshness, the server's previous-period figure. */
  sub?: ReactNode
  /** A link or control in the top-right corner ("Accounts ›"). */
  action?: ReactNode
  footer?: ReactNode
  children?: ReactNode
  level?: 2 | 3
  className?: string
}) {
  const id = useId()
  const H = level === 2 ? 'h2' : 'h3'
  const hero = variant === 'hero'
  const Icon = icon ?? TONE_ICON[tone]
  return (
    <section
      aria-labelledby={id}
      className={cn('flex min-w-0 flex-col rounded-card border border-border bg-surface p-4 shadow-card sm:p-5', className)}
    >
      {/* The action (a freshness chip) wraps under the label only when the label would have less than 8rem (a phone at
          200 % text); otherwise the label wraps beside it, as at 100 %. */}
      <div className="mb-3 flex min-w-0 flex-wrap items-center gap-2.5">
        {Icon && !dot && <IconBox icon={Icon} className={TONE_BOX[tone]} />}
        {dot && <span aria-hidden className={cn('size-2 shrink-0 rounded-full', TONE_DOT[tone])} />}
        <div className={cn('min-w-[min(8rem,100%)] flex-1', hero && 'flex flex-wrap items-baseline gap-x-2')}>
          <H id={id} className={cn('break-words', hero ? 'text-heading font-semibold' : 'text-small font-medium text-muted-foreground')}>
            {label}
          </H>
          {caption && <div className={cn('text-muted-foreground', hero ? 'text-xs' : 'text-label')}>{caption}</div>}
        </div>
        {action && <div className="ml-auto flex max-w-full shrink-0 items-center gap-2 text-xs">{action}</div>}
      </div>
      {/* A size container, so a hero or tile Money figure fits the tile's width (see FIT in money.tsx). */}
      <div className="@container max-w-full min-w-0">{value}</div>
      {sub && <div className={cn('text-xs text-muted-foreground', hero ? 'mt-2 space-y-1' : 'mt-1 space-y-0.5')}>{sub}</div>}
      {children}
      {footer && (
        // The footer follows the sub-line (16 px) and any spare height falls below it; only the hero pins its note to the bottom.
        <div className={cn('text-xs text-muted-foreground', hero ? 'mt-auto pt-4' : 'mt-4')}>
          <div className={hero ? undefined : 'border-t border-border pt-3'}>{footer}</div>
        </div>
      )}
    </section>
  )
}

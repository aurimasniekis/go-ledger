import { useId, type ComponentType, type ReactNode } from 'react'
import { ArrowDown, ArrowRight, ArrowUp } from 'lucide-react'
import { cn } from '@/lib/utils'
import { IconTile } from '@/components/card'

export type Tone = 'neutral' | 'primary' | 'paid' | 'upcoming' | 'overdue' | 'stale' | 'error'

// The tone colours only the icon tile, never the number (spec 2.4): a figure is not good or bad by colour.
const TONE: Record<Tone, string> = {
  neutral: 'bg-muted text-foreground',
  primary: 'bg-secondary text-secondary-foreground',
  paid: 'bg-status-paid-bg text-status-paid',
  upcoming: 'bg-status-upcoming-bg text-status-upcoming',
  overdue: 'bg-status-overdue-bg text-status-overdue',
  stale: 'bg-status-stale-bg text-status-stale',
  error: 'bg-status-error-bg text-status-error',
}

type IconType = ComponentType<{ className?: string; 'aria-hidden'?: boolean }>

export interface Delta {
  /** Which way the figure moved. Shown with an arrow in neutral colours: more money out is not an error. */
  direction: 'up' | 'down' | 'flat'
  /** The change, as text from the server or a decimal helper ("+2.1%", "+70.00 EUR"). */
  value: string
  /** What it is compared with ("vs same point last month"). */
  detail?: ReactNode
}

const ARROW = { up: ArrowUp, down: ArrowDown, flat: ArrowRight }
const SPOKEN = { up: 'up', down: 'down', flat: 'unchanged' }

/** The change chip under a tile figure: an arrow and the value on a neutral pill, then the comparison in muted text. */
export function DeltaChip({ delta }: { delta: Delta }) {
  const Arrow = ARROW[delta.direction]
  return (
    <span className="flex flex-wrap items-center gap-2 text-xs">
      <span className="inline-flex h-6 items-center gap-1 rounded-full bg-muted px-2 text-label font-semibold whitespace-nowrap text-foreground">
        <Arrow aria-hidden className="size-3" />
        <span className="sr-only">{SPOKEN[delta.direction]} </span>
        {delta.value}
      </span>
      {delta.detail && <span className="text-muted-foreground">{delta.detail}</span>}
    </span>
  )
}

/**
 * A KPI tile (B). `hero` is the balance card: card-title heading, a hero Money figure, a meta line (freshness, bank
 * date, account count) and room for a chart or sub-tiles below. `small` is a figure tile: a muted label with a toned
 * icon, a figure, an optional change chip and a footer row under a hairline.
 * The label is the region's heading, so each tile is reachable by heading and landmark navigation.
 */
export function StatTile({
  variant = 'small',
  label,
  icon,
  tone = 'primary',
  value,
  meta,
  delta,
  action,
  footer,
  children,
  level = 2,
  className,
}: {
  variant?: 'hero' | 'small'
  label: ReactNode
  icon?: IconType
  tone?: Tone
  /** The figure, usually a <Money size="hero"> or <Money size="figure">. */
  value: ReactNode
  meta?: ReactNode
  delta?: Delta
  /** A link or control in the top-right corner ("Accounts"). */
  action?: ReactNode
  footer?: ReactNode
  children?: ReactNode
  level?: 2 | 3
  className?: string
}) {
  const id = useId()
  const H = level === 2 ? 'h2' : 'h3'
  const hero = variant === 'hero'
  return (
    <section
      aria-labelledby={id}
      className={cn('flex min-w-0 flex-col rounded-card border border-border bg-surface p-4 shadow-card sm:p-5', className)}
    >
      <div className={cn('flex items-center gap-2', hero ? 'mb-3' : 'mb-3 text-small text-muted-foreground')}>
        {icon && <IconTile icon={icon} className={TONE[tone]} />}
        <H id={id} className={hero ? 'text-heading font-semibold' : 'text-small font-normal'}>
          {label}
        </H>
        {action && <div className="ml-auto flex items-center gap-2 text-xs">{action}</div>}
      </div>
      <div className="flex min-w-0 flex-wrap items-end gap-x-4 gap-y-1">
        <div className="max-w-full min-w-0">{value}</div>
        {hero && meta && <div className="mb-1.5 text-xs text-muted-foreground">{meta}</div>}
      </div>
      {!hero && meta && <div className="mt-1 text-xs text-muted-foreground">{meta}</div>}
      {delta && (
        <div className="mt-2">
          <DeltaChip delta={delta} />
        </div>
      )}
      {children}
      {footer && (
        <div className={cn('mt-auto text-xs text-muted-foreground', hero ? 'pt-4' : 'pt-3')}>
          <div className={hero ? undefined : 'border-t border-border pt-3'}>{footer}</div>
        </div>
      )}
    </section>
  )
}

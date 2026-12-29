import { CircleCheck, Gauge, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { Meter } from '@/components/charts'
import { CategoryMark } from '@/components/marks'
import { formatAmount } from '@/lib/format'
import { useGhost } from '@/lib/ghost'
import { cn } from '@/lib/utils'
import { fillOf, size } from '@/features/spending/model'
import type { Budget, Standing } from '@/features/spending/types'

/** "Over by 26.40", "Close: 2.75 left", "30.65 left": the state in words, never by colour alone. */
export function stateText(s: Standing, shown: (a: string) => string): string {
  const left = shown(s.left.amount.replace(/^-/, ''))
  return s.state === 'over' ? `Over by ${left}` : s.state === 'near' ? `Close: ${left} left` : `${left} left`
}

export function StateChip({ standing }: { standing: Standing }) {
  useGhost()
  const Icon = standing.state === 'over' ? TriangleAlert : standing.state === 'near' ? Gauge : CircleCheck
  return (
    <span
      data-chip
      data-state={standing.state}
      className={cn(
        'inline-flex min-h-6 w-fit items-center gap-1 rounded-chip border px-2 text-label font-semibold',
        standing.state === 'over' ? 'border-status-overdue text-status-overdue' : standing.state === 'near' ? 'border-status-due text-status-due' : 'border-status-paid text-status-paid',
      )}
    >
      <Icon aria-hidden className="size-3.5" />
      {stateText(standing, formatAmount)}
    </span>
  )
}

export const budgetName = (b: Budget) => (b.category ?? b.label)?.name ?? 'Unknown'

/** The share of the month that has passed, for the today line; none once it is over. */
export const todayMarker = (s: Standing) => (s.days_passed > 0 && s.days_passed < s.days ? s.days_passed / s.days : undefined)

export function BudgetMeter({ budget, className }: { budget: Budget; className?: string }) {
  if (!budget.standing || !budget.amount) return null
  return <Meter className={className} value={size(budget.standing.used)} max={size(budget.amount)} color={fillOf(budget.category ?? budget.label)} marker={todayMarker(budget.standing)} />
}

/** One budget: its mark, name, state, bar with today's line and "used of amount". */
export function BudgetRow({ budget, title, action }: { budget: Budget; title?: ReactNode; action?: ReactNode }) {
  useGhost()
  const look = budget.category ?? budget.label ?? { name: '?' }
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3">
      <CategoryMark category={look} />
      <div className="min-w-0">
        <p className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{title ?? budgetName(budget)}</span>
          {budget.standing && <StateChip standing={budget.standing} />}
        </p>
        <BudgetMeter budget={budget} className="my-1.5" />
        <p className="text-xs text-muted-foreground">
          {budget.amount
            ? budget.standing
              ? `${formatAmount(budget.standing.used.amount)} of ${formatAmount(budget.amount.amount)} ${budget.currency}`
              : `${formatAmount(budget.amount.amount)} ${budget.currency} a month`
            : 'No amount for this month'}
        </p>
      </div>
      {action}
    </div>
  )
}

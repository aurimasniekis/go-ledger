import { Link, useNavigate } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { ArrowDownRight, ArrowUpRight, ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Money } from '@/components/money'
import { SegmentedControl } from '@/components/segmented-control'
import { Meter } from '@/components/charts'
import { CategoryMark, MerchantMark } from '@/components/marks'
import { formatAmount } from '@/lib/format'
import { useGhost } from '@/lib/ghost'
import { monthLabel, shiftMonth } from '@/features/month/month'
import type { Narrow } from './api'
import { fillOf, largest, lineName, lookOfLine, payments, size, usualText } from './model'
import type { GroupBy, Look, Money as MoneyValue, SpendingCurrency, SpendingLine } from './types'

/** Previous and next month; never past `max`. */
export function MonthNav({ month, max, onChange }: { month: string; max: string; onChange: (m: string) => void }) {
  return (
    <div className="flex max-w-full flex-wrap items-center gap-2">
      <Button variant="outline" size="icon" onClick={() => onChange(shiftMonth(month, -1))} aria-label={'Previous month, ' + monthLabel(shiftMonth(month, -1))}>
        <ChevronLeft aria-hidden className="size-4" />
      </Button>
      <span className="min-w-28 text-center text-sm font-semibold max-sm:min-w-0" aria-live="polite">
        {monthLabel(month)}
      </span>
      <Button variant="outline" size="icon" disabled={month >= max} onClick={() => onChange(shiftMonth(month, 1))} aria-label={'Next month, ' + monthLabel(shiftMonth(month, 1))}>
        <ChevronRight aria-hidden className="size-4" />
      </Button>
    </div>
  )
}

export type SpendingTab = 'overview' | 'budgets' | 'recurring'
const TAB_PATHS = { overview: '/spending', budgets: '/spending/budgets', recurring: '/spending/recurring' } as const

/** Overview, Budgets, Recurring: the pages of Spending. */
export function SpendingTabs({ current, month }: { current: SpendingTab; month?: string }) {
  const navigate = useNavigate()
  return (
    <SegmentedControl
      label="Spending pages"
      value={current}
      segments={[
        { key: 'overview', label: 'Overview' },
        { key: 'budgets', label: 'Budgets' },
        { key: 'recurring', label: 'Recurring' },
      ]}
      onChange={(k: SpendingTab) => void navigate({ to: TAB_PATHS[k], search: k !== 'recurring' && month ? { month } : {} })}
    />
  )
}

/** Currencies are never added together: with several, the page shows one at a time. */
export function CurrencyPick({ currencies, value, onChange }: { currencies: SpendingCurrency[] | { currency: string }[]; value: string; onChange: (c: string) => void }) {
  if (currencies.length < 2) return null
  return <SegmentedControl label="Currency" value={value} onChange={onChange} segments={currencies.map((c) => ({ key: c.currency, label: c.currency }))} />
}

export function Mark({ look, by, size: mark = 'md' }: { look: Look | undefined; by: GroupBy; size?: 'sm' | 'md' | 'lg' }) {
  const shown = look ?? { name: '?', color: 'slate' }
  return by === 'merchant' && look ? <MerchantMark merchant={shown} size={mark} /> : <CategoryMark category={shown} size={mark} />
}

/** "10.00 came back": money back is shown beside the money out, never taken off it. Nothing when there is none. */
export function CameBack({ money }: { money: MoneyValue }) {
  useGhost()
  if (!/[1-9]/.test(money.amount)) return null
  return (
    <span data-testid="came-back" className="block text-xs text-muted-foreground">
      {formatAmount(money.amount)} {money.currency} came back
    </span>
  )
}

/** Where a line leads: the payments behind it, within what narrowed the line. A line set apart has no page. */
export function LineLink({ line, by, month, from, within, children }: { line: SpendingLine; by: GroupBy; month: string; from?: string; within?: Narrow; children: ReactNode }) {
  if (line.kind) return <>{children}</>
  return (
    <Link to="/spending/$group/$id" params={{ group: by, id: lookOfLine(line)?.id ?? 'none' }} search={{ month, currency: line.money_out.currency, ...(from && from !== month ? { from } : {}), ...within }} className="rounded-sm hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
      {children}
    </Link>
  )
}

/**
 * Lines of a breakdown, largest first: the name, what it is against usual or how many payments, a bar against the
 * largest line, and the amount as the server sent it.
 */
export function LineList({ lines, by, month, from, within, sub = 'count', max }: { lines: SpendingLine[]; by: GroupBy; month: string; from?: string; within?: Narrow; sub?: 'count' | 'usual'; max?: number }) {
  useGhost()
  const top = max ?? largest(lines)
  return (
    <ul className="@container space-y-3">
      {lines.map((l) => {
        const look = lookOfLine(l)
        const note = sub === 'usual' ? usualText(l.change, formatAmount) : payments(l.count)
        const Arrow = l.change?.direction === 'more' ? ArrowUpRight : ArrowDownRight
        return (
          <li key={look?.id ?? l.kind ?? 'none'} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Mark look={look} by={by} />
            <div className="min-w-0 flex-1 basis-24">
              <p className="flex flex-wrap items-baseline justify-between gap-x-2">
                <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
                  <LineLink line={l} by={by} month={month} from={from} within={within}>
                    {lineName(l, by)}
                  </LineLink>
                </span>
                {note && (
                  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    {sub === 'usual' && l.change && l.change.direction !== 'same' && <Arrow aria-hidden className="size-3" />}
                    {note}
                  </span>
                )}
              </p>
              <Meter className="mt-1" value={size(l.money_out)} max={top} color={fillOf(look)} />
            </div>
            <Money amount={l.money_out.amount} currency={l.money_out.currency} fit wrapCode className="ml-auto text-sm" />
          </li>
        )
      })}
    </ul>
  )
}

import { Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { Section, cardLinkClass } from '@/components/card'
import { Money } from '@/components/money'
import { QueryState } from '@/components/query-state'
import { formatAmount } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useGhost } from '@/lib/ghost'
import { useSpending } from './api'
import { monthName } from './model'
import { LineList } from './parts'
import { categoryLines } from './spending-page'

/** Home's spending: this month so far, against the same days of the month before, and the three largest categories. */
export function SpendingTile({ month, className }: { month: string; className?: string }) {
  useGhost()
  const query = useSpending(month, month)
  return (
    <Section
      title={`Spent in ${monthName(month)} so far`}
      className={cn('min-w-0', className)}
      action={
        <Link to="/spending" className={cardLinkClass}>
          Spending
          <ChevronRight aria-hidden className="size-3.5" />
        </Link>
      }
    >
      <QueryState query={query} label="spending" stamp="none" bare>
        {(data) => {
          if (data.currencies.length === 0) return <p className="text-small text-muted-foreground">Nothing spent yet this month. Booked payments show here by category.</p>
          return (
            <div className="space-y-4">
              {data.currencies.map((cur) => (
                <div key={cur.currency} className="space-y-3">
                  <div className="@container">
                    <Money amount={cur.money_out.amount} currency={cur.currency} size="tile" />
                    {cur.previous && (
                      <p className="text-xs text-muted-foreground">
                        {cur.previous.change.direction === 'same'
                          ? 'As much as'
                          : `${formatAmount(cur.previous.change.amount.amount)} ${cur.previous.change.direction} than`}{' '}
                        by the same day of {monthName(cur.previous.month)}
                      </p>
                    )}
                  </div>
                  <LineList lines={categoryLines(cur).slice(0, 3)} by="category" month={month} />
                </div>
              ))}
            </div>
          )
        }}
      </QueryState>
    </Section>
  )
}

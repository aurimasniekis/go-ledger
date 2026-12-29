import { Link } from '@tanstack/react-router'
import { formatAmount } from '@/lib/format'
import { useGhost } from '@/lib/ghost'
import { useMe } from '@/lib/auth'
import type { Definition } from '@/features/organisation/types'
import { useBudgets, useSpending } from './api'
import { CameBack } from './parts'

/** What a category or label cost this month, and its budget, one line per currency; nothing when it has neither. */
export function SpendingNote({ d }: { d: Definition }) {
  const today = useMe().data?.reporting?.today
  return today && d.kind !== 'bucket' ? <Note d={d} group={d.kind} month={today.slice(0, 7)} /> : null
}

function Note({ d, group, month }: { d: Definition; group: 'category' | 'label'; month: string }) {
  useGhost()
  const spending = useSpending(month, month, group)
  const budgets = useBudgets(month)
  const lines = (spending.data?.currencies ?? []).flatMap((c) => {
    const line = c.lines.find((l) => l[group]?.id === d.id)
    return line ? [{ currency: c.currency, spent: line.money_out.amount, back: line.money_back }] : []
  })
  const limits = (budgets.data?.items ?? []).filter((b) => b[group]?.id === d.id && b.amount)
  for (const b of limits) if (!lines.some((l) => l.currency === b.currency)) lines.push({ currency: b.currency, spent: '', back: { amount: '0', currency: b.currency } })
  if (lines.length === 0) return null
  return (
    <Link to="/spending/$group/$id" params={{ group, id: d.id }} search={{ month }} className="shrink-0 text-right text-xs text-muted-foreground hover:underline" data-testid="spending-note">
      {lines.map((l) => {
        const budget = limits.find((b) => b.currency === l.currency)
        const limit = budget?.amount
        // With a budget the figure is its "used", money back taken off, as the budget pages say it.
        const spent = budget?.standing?.used.amount ?? l.spent
        return (
          <span key={l.currency} className="block tabular-nums">
            <span className="font-semibold text-foreground">{spent ? `${formatAmount(spent)} ${l.currency}` : 'Nothing'}</span>
            {limit ? ` of ${formatAmount(limit.amount)}` : ''} this month
            <CameBack money={l.back} />
          </span>
        )
      })}
    </Link>
  )
}

import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { Section, cardLinkClass } from '@/components/card'
import { PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { SegmentedControl } from '@/components/segmented-control'
import { Amount } from '@/components/formatted'
import { holds, useMe } from '@/lib/auth'
import { monthLabel, shiftMonth } from '@/features/month/month'
import { useSpending } from './api'
import { largest, NONE_NAMES, size } from './model'
import { CameBack, CurrencyPick, LineList, MonthNav } from './parts'
import { Caveats, NothingSpent, SetApart, SPENDING_WORDS, useMonth } from './spending-page'
import type { GroupBy, SpendingLine } from './types'

export type Range = 1 | 3 | 12
export interface BreakdownSearch {
  group?: GroupBy
  month?: string
  range?: Range
  currency?: string
}

/** Lines with their subcategories after them: a parent's figure already includes theirs. */
function families(lines: SpendingLine[]) {
  return lines.filter((l) => !l.parent_id).map((top) => ({ top, children: lines.filter((l) => l.parent_id === top.category?.id && l.parent_id) }))
}

export function BreakdownPage(search: BreakdownSearch) {
  const me = useMe()
  if (!me.data) return <QueryState query={me} label="Spending">{() => null}</QueryState>
  return <Breakdown {...search} today={me.data.reporting.today} grants={me.data.grants} />
}

function Breakdown({ group = 'category', month: asked, range = 1, currency, today, grants }: BreakdownSearch & { today: string; grants: string[] }) {
  const navigate = useNavigate()
  const { month, max } = useMonth(asked, today)
  const from = shiftMonth(month, 1 - range)
  const query = useSpending(from, month, group)
  const go = (over: BreakdownSearch) => void navigate({ to: '/spending/by', search: { group, month, range, currency, ...over }, replace: true })
  const span = range === 1 ? monthLabel(month) : `${monthLabel(from)} to ${monthLabel(month)}`
  return (
    <div className="space-y-4">
      <Link to="/spending" search={{ month }} className={cardLinkClass}>
        <ArrowLeft aria-hidden className="size-3.5" />
        Spending
      </Link>
      <PageHeader
        title={group === 'category' ? 'By category' : group === 'label' ? 'By label' : 'By merchant'}
        description={SPENDING_WORDS}
        actions={
          <>
            <SegmentedControl
              label="Group by"
              value={group}
              onChange={(g: GroupBy) => go({ group: g })}
              segments={[
                { key: 'category', label: 'By category' },
                { key: 'label', label: 'By label' },
                ...(holds(grants, 'merchants:read') ? [{ key: 'merchant' as const, label: 'By merchant' }] : []),
              ]}
            />
            <SegmentedControl
              label="Range"
              value={String(range)}
              onChange={(r: string) => go({ range: Number(r) as Range })}
              segments={[
                { key: '1', label: 'Month' },
                { key: '3', label: '3 months' },
                { key: '12', label: '12 months' },
              ]}
            />
            <MonthNav month={month} max={max} onChange={(m) => go({ month: m })} />
          </>
        }
      />
      <QueryState query={query} label="spending" stamp="none">
        {(data) => {
          const cur = data.currencies.find((c) => c.currency === currency) ?? data.currencies[0]
          if (!cur) return <NothingSpent data={data} month={month} />
          const lines = group === 'category' ? families(cur.lines) : cur.lines.map((top) => ({ top, children: [] as SpendingLine[] }))
          const none = (size(cur.uncategorised.money_out) > 0 || size(cur.uncategorised.money_back) > 0) && group === 'category' ? cur.uncategorised : null
          const top = largest([...cur.lines, ...(none ? [none] : [])])
          return (
            <>
              <CurrencyPick currencies={data.currencies} value={cur.currency} onChange={(c) => go({ currency: c })} />
              <Caveats data={data} cur={cur} month={from} />
              <Section title={span}>
                {data.overlapping ? (
                  <p className="mb-3 text-small text-muted-foreground">A payment can carry several labels, so these lines overlap and do not add up to a total.</p>
                ) : (
                  <p className="mb-3 text-small text-muted-foreground">
                    Spent in all: <Amount amount={cur.money_out.amount} currency={cur.currency} className="font-semibold text-foreground" />
                  </p>
                )}
                <CameBack money={cur.money_back} />
                {lines.length === 0 && !none && <p className="text-small text-muted-foreground">{NONE_NAMES[group]} payments only: nothing to list here.</p>}
                <ul className="space-y-3">
                  {lines.map(({ top: line, children }) => (
                    <li key={line.category?.id ?? line.label?.id ?? line.merchant?.id}>
                      <LineList lines={[line]} by={group} month={month} from={from} max={top} />
                      {children.length > 0 && (
                        <div className="mt-2 ml-6 border-l border-border pl-3">
                          <LineList lines={children.filter((l) => size(l.money_out) > 0)} by={group} month={month} from={from} max={top} />
                        </div>
                      )}
                    </li>
                  ))}
                  {none && (
                    <li>
                      <LineList lines={[none]} by={group} month={month} from={from} max={top} />
                    </li>
                  )}
                </ul>
                <SetApart cur={cur} />
              </Section>
            </>
          )
        }}
      </QueryState>
    </div>
  )
}

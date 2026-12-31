import { useState } from 'react'
import { queryOptions, useQuery } from '@tanstack/react-query'
import { AreaChart, Spark } from '@/components/charts'
import { Section } from '@/components/card'
import { DateText, InstantText } from '@/components/formatted'
import { Money } from '@/components/money'
import { FailedState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import { apiFetch } from '@/lib/api'
import { cn } from '@/lib/utils'
import type { Page } from '@/lib/types'
import { bankDataKey } from './api'
import type { BalanceSnapshot } from './types'

const DAY = 86_400_000

/** The booked balances the bank reported in the last `days` days, oldest first (GET /bank-accounts/{id}/balances). */
export const useBookedSeries = (id: string, days: number, enabled = true) => useQuery({ ...bookedSeriesOptions(id, days), enabled })

export function bookedSeriesOptions(id: string, days: number) {
  return queryOptions({
    queryKey: [...bankDataKey, 'balances', id, 'booked', days],
    queryFn: async ({ signal }) => {
      // From the UTC midnight `days` ago.
      const from = new Date(Math.floor(Date.now() / DAY) * DAY - days * DAY).toISOString()
      const items: BalanceSnapshot[] = []
      let cursor: string | null = null
      // A personal account has a few snapshots a day at most; follow the pages to the end.
      do {
        const q = new URLSearchParams({ type: 'booked', 'obtained_at[gte]': from, order: 'oldest', limit: '200' })
        if (cursor) q.set('cursor', cursor)
        const page: Page<BalanceSnapshot> = await apiFetch<Page<BalanceSnapshot>>(`/api/v1/bank-accounts/${encodeURIComponent(id)}/balances?${q.toString()}`, { signal })
        items.push(...page.items)
        cursor = page.next_cursor
      } while (cursor)
      return items
    },
  })
}

// Geometry only (decision UI-4): the server's decimal string becomes a number for drawing and is never shown.
const geometry = (s: BalanceSnapshot) => ({ x: Date.parse(s.obtained_at), y: Number(s.amount.amount) })

/** Each currency's snapshots on their own: an account that reports several currencies never has them drawn on one line. */
function byCurrency(items: BalanceSnapshot[]): [string, BalanceSnapshot[]][] {
  const m = new Map<string, BalanceSnapshot[]>()
  for (const s of items) m.set(s.amount.currency, [...(m.get(s.amount.currency) ?? []), s])
  return [...m.entries()]
}

/** The 30-day spark of an account row (spec v2 6.1): decorative, the row's balance is the text beside it. */
export function AccountSpark({ id, className }: { id: string; className?: string }) {
  const q = useBookedSeries(id, 30)
  const series = byCurrency(q.data ?? [])
  if (series.length !== 1) return null
  return <Spark values={series[0]![1].map((s) => geometry(s).y)} width={112} height={32} className={className} />
}

const dateOf = (s: BalanceSnapshot) => s.reference_date ?? s.obtained_at.slice(0, 10)

/**
 * "Booked balance, last 90 days" (spec v2 6.2): B's area chart of the booked balances the bank reported, with a Chart /
 * Table toggle. The Table lists the very snapshots the chart draws (obtained, bank date, amount), so the chart is never
 * the only way to read them. The end dates under the chart are the first and last snapshots' bank dates.
 */
export function BalanceChart({ id, className }: { id: string; className?: string }) {
  const [view, setView] = useState<'chart' | 'table'>('chart')
  const q = useBookedSeries(id, 90)
  const toggle = (
    <div role="group" aria-label="Show the balances as" className="inline-flex rounded-xl bg-muted p-0.5">
      {(['chart', 'table'] as const).map((v) => (
        <button
          key={v}
          type="button"
          aria-pressed={view === v}
          onClick={() => setView(v)}
          className={cn(
            // Narrower padding when the card header is under 10rem (a phone at 200 % text): two buttons then fit the header.
            'min-h-11 rounded-[10px] px-3 text-small font-semibold lg:min-h-8 @max-[10rem]:px-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
            view === v ? 'bg-surface text-foreground shadow-card' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {v === 'chart' ? 'Chart' : 'Table'}
        </button>
      ))}
    </div>
  )
  let body
  if (q.isPending) {
    body = (
      <div role="status">
        <span className="sr-only">Loading the balance history…</span>
        <Skeleton className="h-44 w-full" />
      </div>
    )
  } else if (!q.data) {
    body = <FailedState bare title="Balance history not loaded" error={q.error} onRetry={() => void q.refetch()} />
  } else if (q.data.length === 0) {
    body = <p className="text-small text-muted-foreground">The bank has not reported a booked balance in the last 90 days. Ledger does not guess one.</p>
  } else if (view === 'chart') {
    const series = byCurrency(q.data)
    body = (
      <div className="space-y-4" data-testid="balance-chart">
        {series.map(([currency, items]) =>
          items.length < 2 ? (
            // One snapshot is a point, not a line: say it in words instead of drawing a flat line across 90 days.
            <p key={currency} className="@container text-small text-muted-foreground" data-testid="balance-chart-single">
              One balance so far: <Money amount={items[0]!.amount.amount} currency={items[0]!.amount.currency} className="font-semibold text-foreground" fit />
              {items[0]!.reference_date ? (
                <>
                  , bank date <DateText value={items[0]!.reference_date} />
                </>
              ) : (
                <>
                  , fetched <InstantText value={items[0]!.obtained_at} />
                </>
              )}
              . The chart starts with the second.
            </p>
          ) : (
            <figure key={currency} className="space-y-1">
              {series.length > 1 && <figcaption className="text-label font-semibold text-muted-foreground">{currency}</figcaption>}
              <AreaChart points={items.map(geometry)} />
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-label text-muted-foreground">
                <DateText value={dateOf(items[0]!)} />
                <span className="order-last w-full text-center sm:order-none sm:w-auto">From the balances the bank reported; the table lists each one</span>
                <DateText value={dateOf(items[items.length - 1]!)} />
              </div>
            </figure>
          ),
        )}
      </div>
    )
  } else {
    body = (
      <div role="region" aria-label="Booked balances table" tabIndex={0} className="max-h-96 overflow-auto rounded-xl border border-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        <table className="w-full text-left text-small" data-testid="balance-table">
          <caption className="sr-only">Booked balances the bank reported in the last 90 days, newest first</caption>
          <thead className="sticky top-0 bg-muted text-label uppercase tracking-wider text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 font-semibold">Bank date</th>
              <th scope="col" className="px-3 py-2 font-semibold">Fetched</th>
              <th scope="col" className="px-3 py-2 text-right font-semibold">Booked balance</th>
            </tr>
          </thead>
          <tbody>
            {[...q.data].reverse().map((s) => (
              <tr key={s.id} className="border-t border-border">
                <th scope="row" className="px-3 py-2 font-normal">{s.reference_date ? <DateText value={s.reference_date} /> : <span className="text-muted-foreground">not given</span>}</th>
                <td className="px-3 py-2 text-muted-foreground"><InstantText value={s.obtained_at} wrap /></td>
                <td className="px-3 py-2 text-right"><Money amount={s.amount.amount} currency={s.amount.currency} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }
  return (
    <Section title="Booked balance, last 90 days" action={toggle} keepAction className={className}>
      {body}
    </Section>
  )
}

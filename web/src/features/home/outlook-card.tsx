import { useEffect, useRef, useState, type RefObject } from 'react'
import { Link } from '@tanstack/react-router'
import type { UseQueryResult } from '@tanstack/react-query'
import { ChevronRight, History, MoveRight } from 'lucide-react'
import { Section, cardLinkClass } from '@/components/card'
import { Money } from '@/components/money'
import { Caveat } from '@/components/caveat'
import { FailedState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import { formatAmount } from '@/lib/format'
import { BANK_DATE_LAG_DAYS } from '@/lib/freshness'
import type { Money as MoneyT } from '@/features/month/types'
import type { Outlook } from '@/features/outlook/types'
import { balanceRowLabel, countsInBalance, daysBetween, leftOutNote, monthName, NOT_IN_BALANCE, plural } from './home-model'

const MAX_COLUMNS = 2

/**
 * W6 "Outlook through <month>" (spec v2 5.3): per currency (at most two columns, then a link to the rest), the counted
 * balance ("Balance, day-to-day", named from the server's counted purposes), the recorded commitments still due and the balance minus them, all at the same weight; then the caveat and
 * the server's own notes about old balances and payments recorded after a balance's date.
 */
export function OutlookCard({ query, reporting, showBalances, className }: { query: UseQueryResult<Outlook>; reporting?: string | null; showBalances: boolean; className?: string }) {
  const through = query.data?.window.through
  const scrollRef = useRef<HTMLDivElement>(null)
  const scroll = useScrollCue(scrollRef, query.data)
  const title = through ? `Outlook through ${monthName(through)}` : 'Outlook'
  const action = (
    <Link to="/outlook" className={cardLinkClass}>
      Outlook
      <ChevronRight aria-hidden className="size-3.5" />
    </Link>
  )
  if (query.isPending) {
    return (
      <Section title={title} action={action} className={className}>
        <div role="status" className="space-y-2">
          <span className="sr-only">Loading the outlook…</span>
          <Skeleton className="h-6 w-full" />
          <Skeleton className="h-6 w-full" />
          <Skeleton className="h-6 w-full" />
        </div>
      </Section>
    )
  }
  if (!query.data) {
    return (
      <Section title={title} action={action} className={className}>
        <FailedState bare title="Outlook not loaded" error={query.error} onRetry={() => void query.refetch()} />
      </Section>
    )
  }
  const o = query.data
  const all = [...o.currencies].sort((a, b) => (a.currency === reporting ? -1 : b.currency === reporting ? 1 : 0))
  const cols = all.slice(0, MAX_COLUMNS)
  const more = all.length - cols.length
  const balances = showBalances && o.balances.shown
  const rows: { label: string; pick: (c: (typeof cols)[number]) => MoneyT | null }[] = [
    ...(balances ? [{ label: balanceRowLabel(o), pick: (c: (typeof cols)[number]) => c.balance }] : []),
    { label: 'Commitments still due', pick: (c) => c.still_due },
    ...(balances ? [{ label: 'Balance minus still due', pick: (c: (typeof cols)[number]) => c.balance_less_still_due }] : []),
  ]
  const notes: string[] = []
  const gone = balances ? leftOutNote(o, NOT_IN_BALANCE, countsInBalance(o)) : null
  if (gone) notes.push(gone)
  for (const c of all) {
    if (!balances || !c.balance) continue
    const days = daysBetween(c.balance_as_of, o.as_of)
    if (days !== undefined && (days > BANK_DATE_LAG_DAYS || (c.stale_account_count > 0 && days > 0))) notes.push(`The ${c.currency} balance is ${plural(days, 'day')} old.`)
    else if (c.stale_account_count > 0) notes.push(`The ${c.currency} balance comes from a stale bank fetch.`)
    const after = c.payments_after_balance
    if (after && after.count > 0) {
      notes.push(`${plural(after.count, 'payment')} recorded after the ${c.currency} balance's date (${formatAmount(after.amount.amount)} ${after.amount.currency}) may not be in it.`)
    }
  }
  return (
    <Section title={title} action={action} className={className} bodyClassName="space-y-4">
      {all.length === 0 ? (
        <p className="text-small text-muted-foreground">No recorded commitment is still due in this window.</p>
      ) : (
        // relative: the table's sr-only currency names are absolutely positioned, and would escape a static scroll box.
        // When the columns are wider than the card (320 px, large text) the box scrolls sideways: it fades at the edge
        // that hides a column, says so in words and can take focus, so no column is cut off without a sign. Narrower than
        // 12rem the rows stack: the label, then each currency's figure on a line of its own (every row the same way, and
        // no padding beside a figure that could make the box wider than the card).
        <div>
          <div
            ref={scrollRef}
            data-testid="home-outlook-scroll"
            data-overflow={scroll.more ? 'more' : undefined}
            tabIndex={scroll.scrollable ? 0 : undefined}
            role={scroll.scrollable ? 'region' : undefined}
            aria-label={scroll.scrollable ? title + ', scrolls sideways' : undefined}
            className="@container relative -mx-1 overflow-x-auto px-1 focus-visible:outline-2 focus-visible:outline-ring data-[overflow=more]:[mask-image:linear-gradient(to_right,black_calc(100%-2.5rem),transparent)]"
          >
            <table className="w-full text-small" data-testid="home-outlook-table">
              <caption className="sr-only">{title}, per currency</caption>
              <thead className="@max-[12rem]:sr-only">
                <tr className="border-b border-border text-label font-semibold tracking-wider text-muted-foreground">
                  <th scope="col" className="py-2 text-left font-semibold">
                    <span className="sr-only">Figure</span>
                  </th>
                  {cols.map((c) => (
                    <th key={c.currency} scope="col" className="py-2 pl-3 text-right font-semibold">
                      {c.currency}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((r) => (
                  <tr key={r.label} className="@max-[12rem]:flex @max-[12rem]:flex-wrap">
                    <th scope="row" className="py-2.5 pr-2 text-left font-normal @max-[12rem]:basis-full @max-[12rem]:pb-0">
                      {r.label}
                    </th>
                    {cols.map((c) => {
                      const m = r.pick(c)
                      return (
                        <td key={c.currency} className="py-2.5 pl-3 text-right @max-[12rem]:basis-full @max-[12rem]:pt-0 @max-[12rem]:pb-0 @max-[12rem]:pl-0 @max-[12rem]:text-left">
                          {m ? <Money amount={m.amount} currency={m.currency} size="row" className="font-normal" /> : <span className="text-muted-foreground">No balance</span>}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {scroll.scrollable && (
            <p data-testid="home-outlook-scroll-cue" className="mt-1 flex items-center justify-end gap-1 text-xs text-muted-foreground">
              Scroll sideways for every currency
              <MoveRight aria-hidden className="size-3.5" />
            </p>
          )}
          {more > 0 && (
            <p className="mt-2 text-xs">
              <Link to="/outlook" className={cardLinkClass}>
                {plural(more, 'more currency', 'more currencies')} in the Outlook
                <ChevronRight aria-hidden className="size-3.5" />
              </Link>
            </p>
          )}
        </div>
      )}
      <div className="space-y-1.5" data-testid="home-outlook-caveat">
        <Caveat />
        {notes.map((n) => (
          <p key={n} className="flex items-start gap-1.5 text-xs text-muted-foreground">
            <History aria-hidden className="mt-0.5 size-3.5 shrink-0 text-status-stale" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{n}</span>
          </p>
        ))}
      </div>
    </Section>
  )
}

/**
 * Whether the outlook table is wider than its box (scrollable) and still hides columns to the right (more), kept up to
 * date on scroll and resize, as the area navigation does for its row.
 */
function useScrollCue(ref: RefObject<HTMLDivElement | null>, data: unknown) {
  const [state, setState] = useState({ scrollable: false, more: false })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => {
      const scrollable = el.scrollWidth > el.clientWidth + 1
      const more = scrollable && el.scrollLeft + el.clientWidth < el.scrollWidth - 1
      setState((s) => (s.scrollable === scrollable && s.more === more ? s : { scrollable, more }))
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    ro?.observe(el)
    return () => {
      el.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      ro?.disconnect()
    }
  }, [ref, data])
  return state
}

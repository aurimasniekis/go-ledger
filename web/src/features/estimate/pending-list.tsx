import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Hourglass } from 'lucide-react'
import { IconBox } from '@/components/card'
import { PendingAtBank } from '@/components/pending-at-bank'
import { FailedState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import { Money } from '@/components/money'
import { compareAmounts, sumOf } from '@/lib/amounts'
import { apiFetch } from '@/lib/api'
import { matchesKey } from '@/features/matches/api'
import { MatchName, bankWords } from '@/features/matches/review-queue'
import type { PaymentMatch } from '@/features/matches/types'
import type { OutlookCurrency } from '@/features/outlook/types'
import { plural } from './model'
import { DayBlock, Together } from './open-row'

type Pending = NonNullable<OutlookCurrency['pending_payments']>

/** What the total can hold: a pending payment that still counts, and one that came back after another paid. */
const takenOff = (m: PaymentMatch) => m.review_reason === 'already_paid' || (!!m.pending && m.review_reason !== 'pending_dropped' && m.review_reason !== 'transaction_not_usable')

/**
 * The confirmed matches of a currency the total is likely to hold. The server has no list of its own for them, so the
 * confirmed ones are read, decided last first, until as many are found as the outlook counted.
 */
function usePendingMatches(currency: string, count: number) {
  return useQuery({
    queryKey: [...matchesKey, 'pending-at-bank', currency, count],
    queryFn: async ({ signal }) => {
      const found: PaymentMatch[] = []
      let cursor: string | null = null
      do {
        const q: URLSearchParams = new URLSearchParams({ state: 'confirmed', order: '-updated_at', limit: '100', ...(cursor ? { cursor } : {}) })
        const page: { items: PaymentMatch[]; next_cursor: string | null } = await apiFetch('/api/v1/payment-matches?' + q.toString(), { signal })
        found.push(...page.items.filter((m) => takenOff(m) && m.transaction && m.amount.currency === currency))
        cursor = page.next_cursor
      } while (cursor && found.length < count)
      return found
    },
  })
}

/**
 * The payments behind "Paid, taken off the balance", with the server's total under them. The list is read apart from the
 * total, so when their number or sum differs it says so, without guessing why.
 */
export function PendingList({ pending: p }: { pending: Pending }) {
  const currency = p.amount.currency
  const q = usePendingMatches(currency, p.count)
  if (!q.data)
    return q.isError ? (
      <div className="py-3">
        <FailedState bare title="These payments are not loaded" error={q.error} onRetry={() => void q.refetch()} />
      </div>
    ) : (
      <div role="status" className="space-y-2 py-3">
        <span className="sr-only">Loading the payments…</span>
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    )
  const differs = q.data.length !== p.count || compareAmounts({ amount: sumOf(q.data.map((m) => m.amount.amount)), currency }, p.amount) !== 0
  return (
    <>
      <ul aria-label="Payments taken off the balance">
        {q.data.map((m) => (
          <li key={m.id} className="flex items-start gap-3 border-t border-border py-3 first:border-t-0 @max-[10rem]:flex-wrap">
            <div className="pt-0.5">
              <DayBlock date={m.transaction!.date} />
            </div>
            <span className="@max-[34rem]:hidden">
              <IconBox icon={Hourglass} size="md" className="bg-surface text-muted-foreground" />
            </span>
            <div className="@container flex min-w-0 flex-1 flex-wrap items-start gap-x-3 gap-y-1 @max-[10rem]:min-w-full">
              <div className="min-w-[min(8rem,100%)] flex-1">
                <Link
                  to="/matches"
                  search={{ occurrence: m.occurrence_id, view: 'confirmed' }}
                  className="block rounded-sm text-small leading-5 font-semibold [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  <MatchName m={m} withMonth />
                </Link>
                <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{bankWords(m.transaction!, m.bank_text_redacted)}</p>
              </div>
              <div className="ml-auto flex max-w-full flex-col items-end gap-1 text-right">
                <Money amount={m.amount.amount} currency={currency} className="text-sm" fit alignEnd />
                {m.pending && <PendingAtBank short />}
              </div>
            </div>
          </li>
        ))}
      </ul>
      {differs && (
        <p data-testid="pending-differs" className="border-t border-border py-2.5 text-xs text-muted-foreground first:border-t-0">
          These are not exactly the payments in the total below. The total is the server’s; Review shows every confirmed payment.
        </p>
      )}
      <Together words={plural(p.count, 'payment') + ' taken off'}>
        <Money amount={p.amount.amount} currency={currency} size="inline" fit alignEnd />
      </Together>
    </>
  )
}

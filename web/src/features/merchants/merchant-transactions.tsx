import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Count } from '@/components/count'
import { Receipt } from 'lucide-react'
import { holds, useMe } from '@/lib/auth'
import { Section } from '@/components/card'
import { DateText } from '@/components/formatted'
import { Money } from '@/components/money'
import { FailedState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import type { BankTransaction } from '@/features/bank-data/types'
import { RECENT_LIMIT, useMerchantTransactions } from './api'
import type { ListedMerchantRecord } from './types'

const payee = (t: BankTransaction) => t.counterparty || t.description || (t.bank_text_redacted ? 'Bank text hidden' : 'Bank transaction')

/**
 * The total under the rows. It comes from the record and the rows from a separate read, so for a moment they can disagree:
 * a total below the rows is never shown as "All N" or "Its one", and nothing is claimed about the total then. Nor is
 * "The N newest of M" when fewer than RECENT_LIMIT rows come back under a higher total: that would name N of M while the list shows all it could read.
 */
function totalText(total: number, rows: number): ReactNode {
  if (total > rows) {
    if (rows < RECENT_LIMIT) return null
    return (
      <>
        The {rows} newest of <Count value={total} /> booked transactions.{' '}
      </>
    )
  }
  if (total < rows) return null
  return (
    <>
      {total === 1 ? (
        'Its one booked transaction.'
      ) : (
        <>
          All <Count value={total} /> booked transactions.
        </>
      )}{' '}
    </>
  )
}

/**
 * "Recent transactions" on a merchant record (spec v1 4.13, ADR-0105): its newest countable transactions (booked, still
 * reported, not superseded), read with GET /transactions?merchant_id=…&countable=true, so the list and the record's
 * transactions count follow the same rule. The list needs connections:read; a merged merchant selects nothing (its
 * transactions resolve to the merchant it was merged into).
 */
export function MerchantTransactions({ m }: { m: ListedMerchantRecord }) {
  const me = useMe()
  const canList = holds(me.data?.grants, 'connections:read')
  const merged = m.merged_into !== null
  const q = useMerchantTransactions(m.id, canList && !merged)
  const total = m.usage.transactions
  let body
  if (merged) {
    body = <p className="text-small text-muted-foreground">Its transactions now resolve to the merchant that remains, and are listed there.</p>
  } else if (!me.data) {
    body = null
  } else if (!canList) {
    body = <p className="text-small text-muted-foreground">Your token or role does not hold connections:read, so the transactions are not listed.</p>
  } else if (q.isPending) {
    body = (
      <div role="status" className="space-y-3">
        <span className="sr-only">Loading the recent transactions…</span>
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    )
  } else if (!q.data) {
    body = <FailedState bare title="Transactions not loaded" error={q.error} onRetry={() => void q.refetch()} />
  } else if (q.data.length === 0) {
    body = <p className="text-small text-muted-foreground">No booked transaction resolves to this merchant yet.</p>
  } else {
    body = (
      <>
        {/* @container: in a narrow card (320 px at 200 % text) the amount moves under the payee instead of squeezing it. */}
        <ul className="@container -my-1 divide-y divide-border" aria-label={`Recent transactions of ${m.display_name}`} data-testid="merchant-transactions-list">
          {q.data.map((t) => (
            <li key={t.id} className="grid min-h-13 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 py-2 @max-[16rem]:grid-cols-[minmax(0,1fr)]">
              <div className="min-w-0">
                <Link
                  to="/transactions/$id"
                  params={{ id: t.id }}
                  className="block rounded-sm text-small font-semibold [overflow-wrap:break-word] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  {payee(t)}
                </Link>
                <p className="text-label text-muted-foreground">
                  <DateText value={t.date} />
                </p>
              </div>
              <Money amount={t.amount.amount} currency={t.amount.currency} signed direction className="shrink-0 text-small @max-[16rem]:justify-self-start" />
            </li>
          ))}
        </ul>
        <p className="mt-3 text-label text-muted-foreground" data-testid="merchant-transactions-total">
          {totalText(total, q.data.length)}
          Each payment is counted once; pending transactions are not listed until they are booked.
        </p>
      </>
    )
  }
  // The Transactions screen with this merchant's filter (merchant_id in the address). It shows every state of the transactions
// there (pending and superseded too); the count above counts only the countable ones (decision C-UI-S9-2).
  const viewAll = canList && !merged ? (
    <Link to="/transactions" search={{ merchant_id: m.id }} className="inline-flex min-h-11 items-center rounded-sm text-small font-medium text-link underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:min-h-0">
      Open in Transactions
    </Link>
  ) : undefined
  return (
    <Section title="Recent transactions" icon={Receipt} className="lg:col-span-2" action={viewAll}>
      {body}
    </Section>
  )
}

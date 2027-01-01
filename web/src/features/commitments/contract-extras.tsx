import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { CircleCheck } from 'lucide-react'
import { DateText } from '@/components/formatted'
import { CategoryChip, LabelChip } from '@/components/marks'
import { PendingAtBank } from '@/components/pending-at-bank'
import { Button } from '@/components/ui/button'
import { apiFetch } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { useAccountNames } from '@/features/matches/review-queue'
import { matchesKey } from '@/features/matches/api'
import type { PaymentMatch } from '@/features/matches/types'
import { useObjectOrganisation } from '@/features/organisation/api'
import type { ContractFigures } from '@/features/spending/types'

/** The commitment's category and labels, whether this month is paid, and where to record a payment. */
export function ContractHeading({ id, figures }: { id: string; figures: ContractFigures | null }) {
  const me = useMe().data
  const org = useObjectOrganisation('commitment', id, holds(me?.grants, 'organisation:read')).data
  const month = me?.reporting?.today.slice(0, 7)
  const now = figures?.payments.filter((p) => p.month === month) ?? []
  const category = org?.category?.category
  return (
    <div className="flex flex-wrap items-center gap-2">
      {category && <CategoryChip category={category} />}
      {org?.labels.map((l) => <LabelChip key={l.label.id} label={l.label} />)}
      {now.length > 0 && now.every((p) => p.status === 'paid') && (
        <span data-chip className="inline-flex min-h-6 items-center gap-1 rounded-chip border border-status-paid px-2 text-label font-semibold text-status-paid">
          <CircleCheck aria-hidden className="size-3.5" />
          Paid for this month
        </span>
      )}
      {holds(me?.grants, 'commitments:write') && (
        <Button variant="outline" size="sm" asChild>
          <Link to="/month">Record a payment</Link>
        </Button>
      )}
    </div>
  )
}

/** "In 8 days", from the reporting today. */
export function daysUntil(date: string, today: string): string {
  const days = Math.round((Date.parse(date) - Date.parse(today)) / 86_400_000)
  return days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days > 0 ? `In ${days} days` : `${-days} days ago`
}

/** When a payment's bank transaction was booked and on which account; the due date until that is read. */
export function PaidOn({ occurrence, due }: { occurrence: string; due: string }) {
  const accounts = useAccountNames()
  const found = useQuery({
    queryKey: [...matchesKey, 'occurrence', occurrence, 'confirmed'],
    queryFn: ({ signal }) => apiFetch<{ items: PaymentMatch[] }>(`/api/v1/payment-matches?occurrence_id=${encodeURIComponent(occurrence)}&state=confirmed&limit=1`, { signal }),
  })
  const paid = found.data?.items[0]?.transaction
  if (!paid)
    return (
      <>
        Due <DateText value={due} />
      </>
    )
  const account = accounts.get(paid.account_id)
  return (
    <>
      <DateText value={paid.date} />
      {account && ` · ${account}`}
      {found.data?.items[0]?.pending && (
        <>
          {' · '}
          <PendingAtBank />
        </>
      )}
    </>
  )
}

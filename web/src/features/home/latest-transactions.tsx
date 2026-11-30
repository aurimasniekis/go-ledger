import { Link } from '@tanstack/react-router'
import type { UseQueryResult } from '@tanstack/react-query'
import { ChevronRight, CircleCheck, Minus } from 'lucide-react'
import { Section, cardLinkClass } from '@/components/card'
import { Money } from '@/components/money'
import { Chip, SuggestionChip } from '@/components/chips'
import { FailedState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import type { BankTransaction } from '@/features/bank-data/types'
import type { Outlook } from '@/features/outlook/types'
import { shortDay } from './home-model'

const payee = (t: BankTransaction) => t.counterparty || t.description || (t.bank_text_redacted ? 'Bank text hidden' : 'Bank transaction')
const initials = (s: string) =>
  s
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w))
    .slice(0, 2)
    .map((w) => w.match(/[\p{L}\p{N}]/u)![0]!.toUpperCase())
    .join('') || '?'

/**
 * W8 "Latest bank transactions" (spec v2 5.3): the five newest, as the bank reported them, with the match state as a
 * chip (a suggestion is a question, never a payment). Account names come from the outlook's accounts.
 */
export function LatestTransactions({ query, outlook, className }: { query: UseQueryResult<BankTransaction[]>; outlook?: Outlook; className?: string }) {
  const action = (
    <Link to="/transactions" className={cardLinkClass}>
      View all
      <ChevronRight aria-hidden className="size-3.5" />
    </Link>
  )
  const accountName = (id: string) => outlook?.accounts.find((a) => a.id === id)?.name
  return (
    <Section title="Latest bank transactions" action={action} className={className}>
      {query.isPending ? (
        <div role="status" className="space-y-3">
          <span className="sr-only">Loading the latest transactions…</span>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      ) : !query.data ? (
        <FailedState title="Transactions not loaded" error={query.error} onRetry={() => void query.refetch()} />
      ) : query.data.length === 0 ? (
        <p className="text-small text-muted-foreground">No bank transactions imported yet.</p>
      ) : (
        <ul className="-my-1 divide-y divide-border" data-testid="latest-transactions">
          {query.data.map((t) => {
            const name = payee(t)
            const meta = [shortDay(t.date), accountName(t.account_id), t.booking_status === 'pending' ? 'Pending' : null].filter(Boolean).join(' · ')
            return (
              <li key={t.id} className="flex min-h-13 items-center gap-3 py-2">
                <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-secondary text-label font-semibold text-secondary-foreground">
                  {initials(name)}
                </span>
                <div className="min-w-0 flex-1 basis-28">
                  <Link
                    to="/transactions/$id"
                    params={{ id: t.id }}
                    className="block truncate rounded-sm text-small font-semibold hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    {name}
                  </Link>
                  <p className="truncate text-label text-muted-foreground">{meta}</p>
                </div>
                <MatchChip t={t} />
                <Money amount={t.amount.amount} currency={t.amount.currency} signed direction className="shrink-0 text-small" />
              </li>
            )
          })}
        </ul>
      )}
    </Section>
  )
}

function MatchChip({ t }: { t: BankTransaction }) {
  const cls = 'hidden shrink-0 sm:inline-flex'
  if (t.match_state === 'suggested') return <SuggestionChip className={cls}>payment match</SuggestionChip>
  if (t.match_state === 'confirmed') return <Chip icon={CircleCheck} className={cls}>Matched</Chip>
  if (t.match_state === 'unmatched' && t.amount.amount.startsWith('-')) return <Chip icon={Minus} className={cls}>Not matched</Chip>
  return null
}

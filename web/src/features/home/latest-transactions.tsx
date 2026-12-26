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
        <FailedState bare title="Transactions not loaded" error={query.error} onRetry={() => void query.refetch()} />
      ) : query.data.length === 0 ? (
        <p className="text-small text-muted-foreground">No bank transactions imported yet.</p>
      ) : (
        // @container (these rules beat sm:): below 24rem of card width (only with large text; at 100 % a card from sm up
        // is wider) the chip goes under the payee as on phones, so the payee keeps its room beside the amount. Below 16rem
        // the amount moves under the payee, which would otherwise be squeezed to nothing beside it. Below 10rem (never at 100 % text; a phone at 200 %) the initials go, so the payee, the date
        // line and the chip have the card's width and wrap instead of being cut, and the amount's code may move under it.
        <ul className="@container -my-1 divide-y divide-border" data-testid="latest-transactions">
          {query.data.map((t) => {
            const name = payee(t)
            const meta = [shortDay(t.date), accountName(t.account_id), t.booking_status === 'pending' ? 'Pending' : null].filter(Boolean).join(' · ')
            return (
              // One chip in the DOM: on phones it sits on its own line under the payee and the date (spec v2 2.4 feed), from
              // sm up beside the amount. The match state is never hidden.
              <li key={t.id} className="grid min-h-13 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2 sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] @max-[24rem]:grid-cols-[auto_minmax(0,1fr)_auto] @max-[16rem]:grid-cols-[auto_minmax(0,1fr)] @max-[10rem]:grid-cols-[minmax(0,1fr)]">
                <span aria-hidden className="row-span-2 grid size-9 sm:row-span-1 @max-[24rem]:row-span-2 @max-[24rem]:self-start @max-[16rem]:row-span-3 @max-[10rem]:hidden shrink-0 place-items-center self-start rounded-full bg-secondary text-label font-semibold text-secondary-foreground sm:self-center">
                  {initials(name)}
                </span>
                <div className="col-start-2 row-start-1 min-w-0 @max-[10rem]:col-start-1">
                  <Link
                    to="/transactions/$id"
                    params={{ id: t.id }}
                    className="block truncate rounded-sm text-small font-semibold @max-[10rem]:overflow-visible @max-[10rem]:break-words @max-[10rem]:whitespace-normal hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    {name}
                  </Link>
                  {/* Wraps, so that a long account name or large text never cuts "Pending" off. */}
                  <p className="text-label break-words text-muted-foreground">{meta}</p>
                </div>
                <MatchChip t={t} />
                <Money
                  amount={t.amount.amount}
                  currency={t.amount.currency}
                  signed
                  direction
                  wrapCode
                  className="col-start-3 row-start-1 shrink-0 self-start text-small sm:col-start-4 sm:self-center @max-[24rem]:col-start-3 @max-[24rem]:self-start @max-[16rem]:col-start-2 @max-[16rem]:row-start-2 @max-[16rem]:justify-self-start @max-[10rem]:col-start-1"
                />
              </li>
            )
          })}
        </ul>
      )}
    </Section>
  )
}

function MatchChip({ t }: { t: BankTransaction }) {
  // Below sm the chip takes its own line under the payee (and may wrap at large text sizes rather than push the page sideways).
  const cls =
    'col-span-2 col-start-2 row-start-2 h-auto min-h-6 w-fit py-0.5 whitespace-normal sm:col-span-1 sm:col-start-3 sm:row-start-1 sm:h-6 sm:py-0 sm:whitespace-nowrap @max-[24rem]:col-span-2 @max-[24rem]:col-start-2 @max-[24rem]:row-start-2 @max-[24rem]:h-auto @max-[24rem]:py-0.5 @max-[24rem]:whitespace-normal @max-[16rem]:col-[2] @max-[16rem]:row-start-3 @max-[10rem]:col-[1]'
  if (t.match_state === 'suggested') return <SuggestionChip className={cls}>payment match</SuggestionChip>
  if (t.match_state === 'confirmed') return <Chip icon={CircleCheck} className={cls}>Matched</Chip>
  if (t.match_state === 'unmatched' && t.amount.amount.startsWith('-')) return <Chip icon={Minus} className={cls}>Not matched</Chip>
  return null
}

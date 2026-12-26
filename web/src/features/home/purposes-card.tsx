import { Link } from '@tanstack/react-router'
import type { UseQueryResult } from '@tanstack/react-query'
import { ChevronRight, Wallet } from 'lucide-react'
import { IconBox, Section, cardLinkClass } from '@/components/card'
import { Chip } from '@/components/chips'
import { Money } from '@/components/money'
import { FailedState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import type { Outlook } from '@/features/outlook/types'
import { PURPOSE_ICON } from './purpose-icons'
import { EmptyTotalWords } from './empty-total'
import { emptyTotal, leftOutNote, isOwedPurpose, NOT_IN_OWED, plural, purposeRows, type PurposeRow } from './home-model'

// "bank gave no type" (C-UI-B8B-2) and "type not read yet" (C-UI-PURPOSE-REVIEW), for all or some of the row's accounts.
const some = (n: number, all: number, words: string) => (n === all ? words : `${n} of them: ${words}`)
const typeNote = (r: PurposeRow) =>
  [r.noType > 0 ? some(r.noType, r.accountCount, 'bank gave no type') : null, r.notRead > 0 ? some(r.notRead, r.accountCount, 'type not read yet') : null].filter(Boolean).join(' · ')

/**
 * W7 Accounts by purpose (spec v2 5.3): one row per purpose that has balances, in display order, with the server's
 * total per currency from `by_purpose`, "Counts in Balance" on the purposes that count, and cards and loans as
 * "Owed on …" with the bank's sign. Every uncounted purpose is listed too, so no money is hidden (C-UI-B8B). An
 * account counted as day-to-day only because its bank gave no type says so (C-UI-B8B-2).
 */
export function PurposesCard({ query, reporting, className }: { query: UseQueryResult<Outlook>; reporting?: string | null; className?: string }) {
  const action = (
    <Link to="/accounts" className={cardLinkClass}>
      View all
      <ChevronRight aria-hidden className="size-3.5" />
    </Link>
  )
  if (query.isPending) {
    return (
      <Section title="Accounts by purpose" action={action} className={className}>
        <div role="status" className="space-y-3">
          <span className="sr-only">Loading accounts by purpose…</span>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      </Section>
    )
  }
  if (!query.data) {
    return (
      <Section title="Accounts by purpose" action={action} className={className}>
        <FailedState bare title="Accounts not loaded" error={query.error} onRetry={() => void query.refetch()} />
      </Section>
    )
  }
  const rows = purposeRows(query.data, reporting)
  const empty = emptyTotal(query.data)
  const gone = [
    leftOutNote(query.data, 'Not in these totals', (p) => !isOwedPurpose(p)),
    leftOutNote(query.data, NOT_IN_OWED, isOwedPurpose),
  ].filter((n): n is string => !!n)
  return (
    <Section title="Accounts by purpose" action={action} className={className}>
      {rows.length === 0 && gone.length > 0 ? null : rows.length === 0 ? (
        <p className="text-small text-muted-foreground">{empty ? <EmptyTotalWords empty={empty} /> : 'No account has reported a balance yet.'}</p>
      ) : (
        <ul className="-my-1 divide-y divide-border" data-testid="purpose-rows">
          {rows.map((r) => {
            const note = typeNote(r)
            return (
              // The totals move under the name when both do not fit (320 px at 200 % text).
              <li key={r.purpose} data-testid={'purpose-' + r.purpose} className="@container flex min-h-13 flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
                <IconBox icon={PURPOSE_ICON[r.purpose]} />
                <div className="min-w-[min(10rem,100%)] flex-1">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-small font-semibold">{r.label}</span>
                    {r.counts && (
                      // A classification, not a state: the Balance tile's wallet in the neutral tone, never the green of "Fresh".
                      <Chip icon={Wallet} className="h-auto min-h-6 bg-secondary py-0.5 whitespace-normal text-secondary-foreground">
                        Counts in Balance
                      </Chip>
                    )}
                  </p>
                  <p className="text-label text-muted-foreground">
                    {plural(r.accountCount, 'account')}
                    {r.owed ? ' · as your bank reports it' : ''}
                    {note ? ' · ' + note : ''}
                  </p>
                </div>
                <div className="ml-auto flex max-w-full shrink-0 flex-col items-end gap-0.5 text-right">
                  {r.totals.map((m) => (
                    <Money key={m.currency} amount={m.amount} currency={m.currency} size="row" wrapCode fit alignEnd />
                  ))}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {gone.map((n) => (
        <p key={n} data-testid="purposes-disconnected" className="mt-3 text-xs [overflow-wrap:anywhere]">
          {n}
        </p>
      ))}
    </Section>
  )
}

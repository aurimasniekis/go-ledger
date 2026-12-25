import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import type { UseQueryResult } from '@tanstack/react-query'
import { ChevronRight, PiggyBank } from 'lucide-react'
import { IconBox, Section, cardLinkClass } from '@/components/card'
import { Money } from '@/components/money'
import { FreshnessLine } from '@/components/chips'
import { FailedState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import { cn } from '@/lib/utils'
import { SEP } from '@/lib/format'
import type { Outlook } from '@/features/outlook/types'
import { PURPOSE_ICON } from './purpose-icons'
import { EmptyTotalWords } from './empty-total'
import { emptyTotal, leftOutNote, isOwedPurpose, isSavings, NOT_IN_OWED, plural, purposeRows, rowsFreshness, savingsParts, type PurposeRow } from './home-model'
import { useApplicationOff } from '@/features/banking/application-off'

const accountsLink = (
  <Link to="/accounts" className={cardLinkClass}>
    Accounts
    <ChevronRight aria-hidden className="size-3.5" />
  </Link>
)

/** One purpose's totals, one server figure per currency, right-aligned. */
function Totals({ row, size }: { row: PurposeRow; size: 'stat' | 'row' }) {
  return (
    <div className="ml-auto flex max-w-full shrink-0 flex-col items-end gap-0.5">
      {row.totals.map((m) => (
        <Money key={m.currency} amount={m.amount} currency={m.currency} size={size} />
      ))}
    </div>
  )
}

/**
 * W2 Savings (spec v2 5.3): Savings and Emergency fund as separate rows, each the server's `by_purpose` total per
 * currency (never a client sum), then what is owed on cards and loans with the bank's own sign (whether a positive card
 * balance means owed is unverified, spec 10.3, so nothing is flipped), then the two clocks and whether these count in
 * Balance. Owed money never appears inside Balance.
 */
export function SavingsTile({ query, reporting, className }: { query: UseQueryResult<Outlook>; reporting?: string | null; className?: string }) {
  const bank = useApplicationOff()
  const frame = (body: ReactNode) => (
    <Section title="Savings" icon={PiggyBank} action={accountsLink} className={cn('flex flex-col', className)} bodyClassName="flex flex-1 flex-col">
      {body}
    </Section>
  )
  if (query.isPending) {
    return frame(
      <div role="status" className="space-y-3">
        <span className="sr-only">Loading savings…</span>
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>,
    )
  }
  if (!query.data) return frame(<FailedState bare title="Savings not loaded" error={query.error} onRetry={() => void query.refetch()} />)
  const { saved, owed } = savingsParts(purposeRows(query.data, reporting, bank))
  const fresh = rowsFreshness(saved)
  const savedGone = leftOutNote(query.data, 'Not in the savings totals', isSavings)
  const owedGone = leftOutNote(query.data, NOT_IN_OWED, isOwedPurpose)
  const empty = emptyTotal(query.data, isSavings, 'savings or emergency fund ')
  const counted = saved.filter((r) => r.counts)
  // Said once (design review of S1b, item 7): with nothing counted, the meta line speaks for the whole tile, owed included.
  const inBalance =
    counted.length === 0
      ? owed.length > 0
        ? 'nothing here counts in Balance'
        : 'not in Balance'
      : counted.length === saved.length
        ? 'counted in Balance'
        : `${counted.map((r) => r.label).join(' and ')} counted in Balance`
  const owedNote = saved.length > 0 && counted.length === 0 ? 'As your bank reports it' : 'As your bank reports it · never counted in Balance'
  return frame(
    <>
      {saved.length === 0 && savedGone ? null : saved.length === 0 ? (
        <p data-testid="savings-empty" className="text-small text-muted-foreground">
          {empty ? <EmptyTotalWords empty={empty} /> : 'No account has the Savings or Emergency fund purpose.'}{' '}
          <Link to="/accounts" className="text-link underline underline-offset-4">
            Accounts
          </Link>
        </p>
      ) : (
        // A size container: below 15rem (a phone at 200 % text) a row's label wraps instead of being cut; wider, it stays
        // on one line as before.
        <ul className="-my-1 divide-y divide-border @container" data-testid="savings-rows">
          {saved.map((r) => (
            <li key={r.purpose} data-testid={'savings-' + r.purpose} className="flex min-h-13 flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
              <IconBox icon={PURPOSE_ICON[r.purpose]} />
              <div className="min-w-[min(5rem,100%)] flex-1">
                <p className="truncate text-small font-semibold @max-[15rem]:overflow-visible @max-[15rem]:break-words @max-[15rem]:whitespace-normal">{r.label}</p>
                <p className="text-label text-muted-foreground">{plural(r.accountCount, 'account')}</p>
              </div>
              <Totals row={r} size="stat" />
            </li>
          ))}
        </ul>
      )}
      <div className="mt-auto space-y-2 pt-4 text-xs text-muted-foreground">
        {savedGone && (
          <p data-testid="savings-disconnected" className="text-foreground [overflow-wrap:anywhere]">
            {savedGone}
          </p>
        )}
        {owedGone && (
          <p data-testid="owed-disconnected" className="text-foreground [overflow-wrap:anywhere]">
            {owedGone}
          </p>
        )}
        {owed.length > 0 && (
          <div className="space-y-1.5 border-t border-border pt-3" data-testid="savings-owed">
            {owed.map((r) => {
              const Icon = PURPOSE_ICON[r.purpose]
              return (
                <div key={r.purpose} data-testid={'owed-' + r.purpose} className="flex flex-wrap items-start gap-x-2">
                  <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                  <span className="min-w-[min(6rem,100%)] flex-1">{r.label}</span>
                  <Totals row={r} size="row" />
                </div>
              )
            })}
            <p>{owedNote}</p>
          </div>
        )}
        {saved.length > 0 && (
          // At 320 px with 200 % text the two-clock phrases may wrap inside; the dates themselves never break.
          <p data-testid="savings-meta" className="[&_span.whitespace-nowrap]:whitespace-normal">
            <FreshnessLine state={fresh.fetch} fetchedAt={fresh.fetchedAt} bankDate={fresh.bankDate} oldest={saved.reduce((n, r) => n + r.accountCount, 0) > 1} />
            {SEP}
            {inBalance}
          </p>
        )}
      </div>
    </>,
  )
}

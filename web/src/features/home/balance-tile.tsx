import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { ChevronRight, Landmark, Wallet } from 'lucide-react'
import type { UseQueryResult } from '@tanstack/react-query'
import { StatTile } from '@/components/stat-tile'
import { Money } from '@/components/money'
import { Caveat } from '@/components/caveat'
import { FreshnessChip, FreshnessLine } from '@/components/chips'
import { cardLinkClass } from '@/components/card'
import { EmptyState, FailedState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import { useApplicationOff } from '@/features/banking/application-off'
import { Button } from '@/components/ui/button'
import { SEP } from '@/lib/format'
import type { Outlook } from '@/features/outlook/types'
import { balanceCaption, balanceLines, convertedNote, countedLine, countsInBalance, leftOutNote, NOT_IN_BALANCE, plural, uncountedLine } from './home-model'

const accountsLink = (
  <Link to="/accounts" className={cardLinkClass}>
    Accounts
    <ChevronRight aria-hidden className="size-3.5" />
  </Link>
)

/**
 * W1 Balance (spec v2 5.3). The figure is the outlook's `currencies[].balance` exactly as the server sent it, the
 * reporting currency first; the short caveat sits directly under it, then the account count and the two clocks. Every
 * further currency has its own well with its own freshness; a converted figure is secondary, dashed and "≈". The outlook
 * counts by purpose (B8b): the caption names the counted purposes from the server ("day-to-day accounts") and the foot
 * the ones left out ("Savings, emergency fund and cards are not counted."), with a link to where the counting shows.
 */
export function BalanceTile({ query, reporting, canConnect, className }: { query: UseQueryResult<Outlook>; reporting?: string | null; canConnect: boolean; className?: string }) {
  const caption = balanceCaption(query.data)
  const bank = useApplicationOff()
  const frame = (value: ReactNode, rest?: ReactNode) => (
    <StatTile variant="hero" icon={Wallet} label="Balance" caption={caption} action={accountsLink} value={value} className={className}>
      {rest}
    </StatTile>
  )
  if (query.isPending) {
    return frame(
      <div role="status">
        <span className="sr-only">Loading the balance…</span>
        <Skeleton className="h-12 w-56" />
        <Skeleton className="mt-3 h-4 w-72" />
        <Skeleton className="mt-2 h-4 w-60" />
      </div>,
    )
  }
  if (!query.data) {
    return frame(
      <FailedState bare title="Balance not loaded" error={query.error} onRetry={() => void query.refetch()}>
        The other parts of Home are not affected.
      </FailedState>,
    )
  }
  const o = query.data
  const lines = balanceLines(o, reporting, bank)
  const disconnected = leftOutNote(o, NOT_IN_BALANCE, countsInBalance(o))
  if (lines.length === 0) {
    const none = o.accounts.length === 0
    // Some account has a balance that no total counts (a savings or card account): then "not reported yet" would be untrue.
    const hasBalance = o.accounts.some((a) => a.balances.length > 0)
    return frame(
      <EmptyState
        bare
        id="balance-empty"
        icon={Landmark}
        title={none ? 'No bank connected' : disconnected || hasBalance ? 'No balance counted' : 'No balance reported yet'}
        action={
          none && canConnect ? (
            <Button asChild>
              <Link to="/connections">Connect a bank</Link>
            </Button>
          ) : undefined
        }
      >
        {none
          ? 'Connect a bank to see what it reports.'
          : (disconnected ?? (hasBalance ? 'None of your accounts with a balance counts here.' : 'The bank has not reported a balance for any account yet.'))}
      </EmptyState>,
    )
  }
  const [lead, ...others] = lines
  const converted = convertedNote(o, lines)
  const counted = countedLine(o)
  const uncounted = uncountedLine(o)
  return (
    <StatTile
      variant="hero"
      icon={Wallet}
      label="Balance"
      caption={caption}
      action={accountsLink}
      className={className}
      value={
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Money amount={lead!.balance.amount} currency={lead!.currency} size="hero" />
          {/* Any state but a fresh fetch with a recent bank date gets its chip, an old bank date included ("Old bank date"),
              as on every further currency's well (C-UI-S1B-2); a fresh one says Fresh once, in the line below. */}
          <FreshnessChip state={lead!.fetch} fetchedAt={lead!.fetchedAt} bankDate={lead!.bankDate} hideFresh />
        </div>
      }
      sub={
        <>
          <div data-testid="balance-caveat">
            <Caveat short />
          </div>
          <p data-testid="balance-meta" className="[&_span.whitespace-nowrap]:whitespace-normal">
            {plural(lead!.accountCount, 'account')}
            {SEP}
            <FreshnessLine state={lead!.fetch} fetchedAt={lead!.fetchedAt} bankDate={lead!.bankDate} oldest={lead!.oldest} withState={lead!.fetch === 'fresh'} />
          </p>
        </>
      }
      footer={
        uncounted || counted || disconnected ? (
          <>
            {disconnected && (
              <p data-testid="balance-disconnected" className="text-foreground [overflow-wrap:anywhere]">
                {disconnected}
              </p>
            )}
            {uncounted ? (
              <p data-testid="balance-uncounted">
                {uncounted}{' '}
                <Link to="/admin/settings/purposes" className="font-medium text-link underline-offset-4 hover:underline">
                  See what counts
                </Link>
              </p>
            ) : counted ? (
              <p data-testid="balance-counted">{counted}</p>
            ) : null}
          </>
        ) : undefined
      }
    >
      {others.length > 0 && (
        <ul className="mt-4 space-y-2">
          {others.map((l) => (
            <li key={l.currency} data-testid={'balance-' + l.currency} className="rounded-xl bg-muted px-3 py-2.5">
              {/* A size container, so the tile figure fits this well and not the viewport (see FIT in money.tsx). */}
              <div className="@container">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Money amount={l.balance.amount} currency={l.currency} size="tile" secondary />
                <FreshnessChip state={l.fetch} fetchedAt={l.fetchedAt} bankDate={l.bankDate} />
              </div>
              </div>
              <p className="mt-1 text-xs text-muted-foreground [&_span.whitespace-nowrap]:whitespace-normal">
                {plural(l.accountCount, 'account')}
                {SEP}
                <FreshnessLine state={l.fetch} fetchedAt={l.fetchedAt} bankDate={l.bankDate} oldest={l.oldest} withState={false} />
              </p>
            </li>
          ))}
        </ul>
      )}
      {converted && (
        <p data-testid="balance-converted" className="mt-2 rounded-xl border border-dashed border-border-control px-3 py-2 text-xs text-muted-foreground">
          {converted.amount && (
            <>
              <span className="font-semibold text-foreground">
                ≈ <Money amount={converted.amount.amount} currency={converted.amount.currency} size="inline" />
              </span>{' '}
            </>
          )}
          {converted.text}
        </p>
      )}
    </StatTile>
  )
}

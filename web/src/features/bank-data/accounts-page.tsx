import { useId } from 'react'
import { Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { Amount, DateText, InstantText } from '@/components/formatted'
import { EmptyState } from '@/components/state-panels'
import { QueryState } from '@/components/query-state'
import { Mono } from '@/components/mono'
import { StatusBadge } from '@/components/status-badge'
import { BALANCE_LABEL } from '@/features/banking/diagnosis'
import { useBankAccounts } from './api'
import { FreshnessBadge, freshnessNote } from './freshness'
import type { BankAccountEntry } from './types'
import { AfterTitle } from '@/components/shell/header-slots'

/** The one sentence that keeps a balance from being read as spendable money. */
export const NOT_SPENDABLE =
  'A balance is what the bank reported at the time shown. It is not money that is safe to spend: pending items, commitments still due and limits at the bank are not taken into account.'

export function accountTitle(a: Pick<BankAccountEntry, 'name' | 'product'>): string {
  return a.name || a.product || 'Account'
}

/** "Example Bank · Main account" for a filter option or a table cell. */
export function accountLabel(a: BankAccountEntry): string {
  return `${a.institution.name} · ${accountTitle(a)}${a.identifier_hint ? ` ending ${a.identifier_hint}` : ''} (${a.currency === 'XXX' ? 'several currencies' : a.currency})`
}

/** One imported account: where it comes from, its latest balance of each type with when it was obtained, and its freshness. */
export function AccountCard({ a, headingLevel = 2 }: { a: BankAccountEntry; headingLevel?: 2 | 3 }) {
  const id = useId()
  const f = a.freshness
  const H = headingLevel === 2 ? 'h2' : 'h3'
  const note = freshnessNote(f.state)
  return (
    <article aria-labelledby={id} className="space-y-3 rounded-lg border border-border bg-surface p-4" data-account-id={a.id} data-freshness={f.state}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <H id={id} className="text-lg font-semibold break-words">
            {accountTitle(a)}
            {a.identifier_hint && (
              <span className="ml-2 text-sm font-normal text-muted-foreground">
                {' '}
                <span aria-hidden>••••</span>
                <span className="sr-only">ending </span> <Mono>{a.identifier_hint}</Mono>
              </span>
            )}
          </H>
          <p className="text-xs text-muted-foreground">
            {a.institution.name} ({a.institution.country}) · provider <Mono>{a.provider}</Mono> · {a.currency === 'XXX' ? 'several currencies' : a.currency}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {a.no_longer_reported && <StatusBadge status="stale" label="No longer reported by the bank" />}
          <FreshnessBadge state={f.state} error={f.last_error} />
        </div>
      </header>
      {a.balances.length === 0 ? (
        <p className="text-sm text-muted-foreground">The bank has not reported a balance for this account. Ledger does not guess one.</p>
      ) : (
        <ul aria-label={`Latest balances of ${accountTitle(a)}`} className="space-y-0.5 text-sm">
          {a.balances.map((b) => (
            <li key={b.type} className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-muted-foreground">{BALANCE_LABEL[b.type] ?? b.type}</span>
              <Amount amount={b.amount.amount} currency={b.amount.currency} className="font-medium tabular-nums" />
              <span className="text-xs text-muted-foreground">
                as obtained <InstantText value={b.obtained_at} wrap />
                {b.reference_date && <> (bank date <DateText value={b.reference_date} />)</>}
              </span>
            </li>
          ))}
        </ul>
      )}
      <dl className="grid gap-x-4 gap-y-0.5 text-xs text-muted-foreground sm:grid-cols-2">
        <div>
          <dt className="inline">Last successful refresh: </dt>
          <dd className="inline text-foreground">{f.last_success_at ? <InstantText value={f.last_success_at} wrap /> : 'never'}</dd>
        </div>
        <div>
          <dt className="inline">Last attempt: </dt>
          <dd className="inline text-foreground">{f.last_attempt_at ? <InstantText value={f.last_attempt_at} wrap /> : 'none yet'}</dd>
        </div>
        {a.transactions_through && (
          <div>
            <dt className="inline">Transactions through: </dt>
            <dd className="inline text-foreground"><DateText value={a.transactions_through} /></dd>
          </div>
        )}
        <div>
          <dt className="inline">Connection: </dt>
          <dd className="inline text-foreground"><Link to="/connections" className="underline underline-offset-4">{a.institution.name}</Link> ({a.connection_status.replace('_', ' ')})</dd>
        </div>
      </dl>
      {note && <p className="text-xs">{note}</p>}
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <Link to="/transactions" search={{ account: a.id }} className="underline underline-offset-4">
          Transactions <span className="sr-only">of {accountTitle(a)}</span>
        </Link>
        <Link to="/accounts/$id" params={{ id: a.id }} className="underline underline-offset-4">
          Balance history <span className="sr-only">of {accountTitle(a)}</span>
        </Link>
      </p>
    </article>
  )
}

/** /accounts: every imported account with its provider, connection, latest balances and how fresh they are (ADR-0081). */
export function AccountsPage() {
  const list = useBankAccounts()
  return (
    <section className="space-y-4">
      <h1 className="text-2xl font-semibold break-words">Accounts</h1>
      <p className="text-sm text-muted-foreground">{NOT_SPENDABLE}</p>
      <AfterTitle />
      <p className="text-sm"><Link to="/transactions" className="underline underline-offset-4">All transactions</Link></p>
      <QueryState query={list} label="accounts">
        {(items) =>
          items.length === 0 ? (
            <EmptyState id="no-accounts" level={2} title="No accounts imported yet">
              Accounts appear after a bank is connected and fetched. <Link to="/connections" className="underline underline-offset-4">Go to bank connections</Link>.
            </EmptyState>
          ) : (
            <>
              <ul className="space-y-3" aria-label="Imported accounts">
                {items.map((a) => (
                  <li key={a.id}><AccountCard a={a} /></li>
                ))}
              </ul>
              {list.hasNextPage && !list.isFetchNextPageError && <p role="status" className="text-sm text-muted-foreground">Loading more accounts…</p>}
              {list.isFetchNextPageError && (
                <div role="alert" className="space-y-2 text-sm">
                  <p>Could not load the rest of the accounts. The ones above are unchanged, but others may exist.</p>
                  <Button variant="outline" size="sm" onClick={() => void list.fetchNextPage()}>Try again</Button>
                </div>
              )}
            </>
          )
        }
      </QueryState>
    </section>
  )
}

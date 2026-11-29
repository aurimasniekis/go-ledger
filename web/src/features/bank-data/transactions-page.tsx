import { useMemo, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { Ban, CircleCheck, CircleHelp, Clock, EyeOff, Link2, Replace } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { Field } from '@/components/field'
import { Amount, DateText, InstantText } from '@/components/formatted'
import { EmptyState } from '@/components/state-panels'
import { QueryState } from '@/components/query-state'
import { StatusBadge } from '@/components/status-badge'
import { holds, useMe } from '@/lib/auth'
import { isIsoDate } from '@/lib/format'
import { cn } from '@/lib/utils'
import { MerchantDisclosure } from '@/features/merchants/transaction-merchant'
import { useBankAccounts, useTransactions } from './api'
import { accountLabel, accountTitle } from './accounts-page'
import { FreshnessBadge } from './freshness'
import type { BankAccountEntry, BankTransaction, TxMatchState, TxSearch } from './types'

/** Said wherever bank text would be: the session may see amounts and dates (bank facts) but not the bank's own words. */
export const TEXT_HIDDEN = 'Hidden: needs banking:read'
export const MATCH_HIDDEN = 'Hidden: needs commitments:read'

export function Tag({ icon: Icon, children, className }: { icon: typeof Clock; children: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-sm border border-border-control px-1.5 py-0.5 text-xs font-medium', className)}>
      <Icon aria-hidden className="size-3.5" />
      {children}
    </span>
  )
}

const MATCH_LABEL: Record<TxMatchState, { label: string; icon: typeof Clock }> = {
  confirmed: { label: 'Matched: confirmed', icon: CircleCheck },
  suggested: { label: 'Match suggested, not confirmed', icon: CircleHelp },
  unmatched: { label: 'Not matched', icon: Link2 },
}

/** The badges that say what kind of bank record this is, each with words and an icon: pending vs booked, no longer reported, replaced, cancelled. */
export function TransactionBadges({ t }: { t: BankTransaction }) {
  return (
    <span className="flex flex-wrap gap-1">
      {t.booking_status === 'pending' ? (
        <Tag icon={Clock}>Pending</Tag>
      ) : t.booking_status === 'booked' ? (
        <Tag icon={CircleCheck}>Booked</Tag>
      ) : t.booking_status === 'cancelled' ? (
        <Tag icon={Ban}>Cancelled</Tag>
      ) : (
        <Tag icon={CircleHelp}>Status: {t.provider_status || 'other'}</Tag>
      )}
      {!t.freshness.reported && <Tag icon={EyeOff}>No longer reported</Tag>}
      {t.superseded_by && <Tag icon={Replace}>Replaced by a booked entry</Tag>}
    </span>
  )
}

export function MatchCell({ t }: { t: BankTransaction }) {
  if (t.matches_redacted || t.match_state === null) return <span className="text-muted-foreground">{MATCH_HIDDEN}</span>
  const m = MATCH_LABEL[t.match_state]
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <Tag icon={m.icon}>{m.label}</Tag>
      {t.match_state !== 'unmatched' && <Link to="/matches" className="text-xs underline underline-offset-4">Payment matches <span className="sr-only">(for the transaction of {t.date})</span></Link>}
    </span>
  )
}

/** The bank's words for a transaction, or the honest reason they are not shown. */
export function BankText({ t }: { t: BankTransaction }) {
  if (t.bank_text_redacted) return <span className="text-muted-foreground" data-testid="bank-text-hidden">{TEXT_HIDDEN}</span>
  if (!t.description && !t.counterparty) return <span className="text-muted-foreground">The bank gave no description.</span>
  return (
    <span data-testid="bank-text" className="break-words">
      {t.counterparty && <span className="font-medium">{t.counterparty}</span>}
      {t.counterparty && t.description && <span aria-hidden> · </span>}
      {t.description}
    </span>
  )
}

function SearchFilters({ s, accounts, canMatch, set, count }: { s: TxSearch; accounts: BankAccountEntry[]; canMatch: boolean; set: (n: TxSearch) => void; count: number }) {
  const bad = s.from && s.to && s.from > s.to ? 'The start date is after the end date, so nothing can match.' : undefined
  const dateField = (key: 'from' | 'to', label: string) => (
    <Field label={label} name={'tx-' + key} className="w-full sm:w-40" error={key === 'to' ? bad : undefined}>
      {(p) => (
        <Input
          {...p}
          type="date"
          value={s[key] ?? ''}
          onChange={(e) => {
            const v = e.target.value
            // A half-typed date reads as empty: apply only whole, real dates (or none).
            if (v === '' || isIsoDate(v)) set({ ...s, [key]: v || undefined })
          }}
        />
      )}
    </Field>
  )
  return (
    <form aria-label="Filter transactions" className="flex flex-wrap items-start gap-3" onSubmit={(e) => e.preventDefault()}>
      <Field label="Account" name="tx-account" className="w-full sm:w-auto sm:min-w-48 sm:max-w-xs sm:grow">
        {(p) => (
          <Select {...p} value={s.account ?? ''} onChange={(e) => set({ ...s, account: e.target.value || undefined })}>
            <option value="">All accounts</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
          </Select>
        )}
      </Field>
      {dateField('from', 'From date')}
      {dateField('to', 'To date')}
      <Field label="Booking" name="tx-status" className="w-full sm:w-36">
        {(p) => (
          <Select {...p} value={s.status ?? ''} onChange={(e) => set({ ...s, status: (e.target.value || undefined) as TxSearch['status'] })}>
            <option value="">Booked and pending</option>
            <option value="booked">Booked only</option>
            <option value="pending">Pending only</option>
          </Select>
        )}
      </Field>
      <Field label="Reporting" name="tx-reported" className="w-full sm:w-44">
        {(p) => (
          <Select {...p} value={s.reported ?? ''} onChange={(e) => set({ ...s, reported: (e.target.value || undefined) as TxSearch['reported'] })}>
            <option value="">Reported or not</option>
            <option value="yes">Still reported</option>
            <option value="no">No longer reported</option>
          </Select>
        )}
      </Field>
      {canMatch && (
        <Field label="Match state" name="tx-match" className="w-full sm:w-44">
          {(p) => (
            <Select {...p} value={s.match ?? ''} onChange={(e) => set({ ...s, match: (e.target.value || undefined) as TxSearch['match'] })}>
              <option value="">Any</option>
              <option value="confirmed">Confirmed</option>
              <option value="suggested">Suggested</option>
              <option value="unmatched">Not matched</option>
            </Select>
          )}
        </Field>
      )}
      <Field label="Order" name="tx-order" className="w-full sm:w-36">
        {(p) => (
          <Select {...p} value={s.order ?? ''} onChange={(e) => set({ ...s, order: (e.target.value || undefined) as TxSearch['order'] })}>
            <option value="">Newest first</option>
            <option value="oldest">Oldest first</option>
          </Select>
        )}
      </Field>
      <div className="flex items-end sm:min-h-[3.75rem]">
        <Button type="button" variant="outline" disabled={count === 0} onClick={() => set({})}>
          Clear filters
        </Button>
      </div>
    </form>
  )
}

const cell = 'px-3 py-2 align-top max-md:flex max-md:flex-wrap max-md:gap-x-2 max-md:px-0 max-md:py-1 max-md:before:min-w-20 max-md:before:shrink-0 max-md:before:text-xs max-md:before:text-muted-foreground max-md:before:content-[attr(data-label)]'

function Row({ t, account }: { t: BankTransaction; account?: BankAccountEntry }) {
  const label = t.bank_text_redacted ? `Transaction of ${t.date}` : t.counterparty || t.description || `Transaction of ${t.date}`
  const stale = t.freshness.state !== 'fresh'
  return (
    <tr role="row" data-transaction-id={t.id} data-booking-status={t.booking_status} className="border-t border-border max-md:block max-md:rounded-md max-md:border max-md:p-3">
      <th role="rowheader" scope="row" data-label="Date" className={cn(cell, 'font-normal')}><DateText value={t.date} /></th>
      <td role="cell" data-label="Bank text" className={cell}>
        <span className="block space-y-1">
          <BankText t={t} />
          <span className="block"><Link to="/transactions/$id" params={{ id: t.id }} className="text-xs underline underline-offset-4">Details <span className="sr-only">of {label}</span></Link></span>
        </span>
      </td>
      <td role="cell" data-label="Account" className={cell}>
        <span className="block break-words">{account ? <><span>{accountTitle(account)}</span><span className="block text-xs text-muted-foreground">{account.institution.name}</span></> : <span className="text-muted-foreground">Unknown account</span>}</span>
      </td>
      <td role="cell" data-label="Amount" className={cn(cell, 'md:text-right')}>
        <Amount amount={t.amount.amount} currency={t.amount.currency} className="font-medium tabular-nums" />
      </td>
      <td role="cell" data-label="Status" className={cell}>
        <span className="flex flex-col gap-1">
          <TransactionBadges t={t} />
          {stale && <span className="flex flex-wrap items-center gap-1 text-xs"><FreshnessBadge state={t.freshness.state} /><span className="text-muted-foreground">account data</span></span>}
        </span>
      </td>
      <td role="cell" data-label="Matching" className={cell}><MatchCell t={t} /></td>
      <td role="cell" data-label="Merchant" className={cell}>
        <MerchantDisclosure transactionId={t.id} subject={label} />
      </td>
    </tr>
  )
}

/** Accounts in scope that are not fresh, so a stale list is never mistaken for a current one. */
function FreshnessSummary({ accounts, scope }: { accounts: BankAccountEntry[]; scope?: string }) {
  const inScope = scope ? accounts.filter((a) => a.id === scope) : accounts
  const notFresh = inScope.filter((a) => a.freshness.state !== 'fresh' || a.no_longer_reported)
  if (inScope.length === 0) return null
  if (notFresh.length === 0) {
    return <p role="status" className="text-xs text-muted-foreground">{inScope.length === 1 ? 'This account is' : `All ${inScope.length} accounts are`} fresh: the transactions are as of the last successful import of each.</p>
  }
  return (
    <div role="status" data-testid="freshness-summary" className="space-y-1 rounded-md border border-border-control bg-surface p-3 text-sm">
      <p className="font-medium">Some of this data may be out of date. Transactions are only as current as their account's last successful import.</p>
      <ul className="space-y-1">
        {notFresh.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-2">
            <span>{accountTitle(a)} ({a.institution.name})</span>
            <FreshnessBadge state={a.freshness.state} error={a.freshness.last_error} />
            {a.no_longer_reported && <StatusBadge status="stale" label="No longer reported by the bank" />}
            <span className="text-xs text-muted-foreground">last success {a.freshness.last_success_at ? <InstantText value={a.freshness.last_success_at} /> : 'never'}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** /transactions: the imported bank transactions of every account, or of one (?account=). The address holds the filters. */
export function TransactionsPage({ search }: { search: TxSearch }) {
  const navigate = useNavigate()
  const me = useMe()
  const canMatch = holds(me.data?.grants, 'commitments:read')
  const accounts = useBankAccounts()
  const list = useTransactions(search, canMatch, !!me.data)
  const byId = useMemo(() => new Map((accounts.data ?? []).map((a) => [a.id, a])), [accounts.data])
  const filtersActive = Object.values(search).filter(Boolean).length
  const set = (n: TxSearch) => void navigate({ to: '/transactions', search: n, replace: true })
  const selected = search.account ? byId.get(search.account) : undefined
  return (
    <section className="space-y-4">
      <h1 className="text-2xl font-semibold break-words">Transactions{selected ? `: ${accountTitle(selected)}` : ''}</h1>
      <p className="text-sm text-muted-foreground">
        Bank transactions exactly as the bank reported them: the source amount in the bank's own currency, never converted or added together. Matching to commitments is shown but never changed here.
      </p>
      <p className="text-sm"><Link to="/accounts" className="underline underline-offset-4">Accounts and balances</Link></p>
      <SearchFilters s={search} accounts={accounts.data ?? []} canMatch={canMatch} set={set} count={filtersActive} />
      {accounts.isError && <p role="alert" className="text-sm">Could not load the accounts, so account names and freshness are missing below.</p>}
      {accounts.data && <FreshnessSummary accounts={accounts.data} scope={search.account} />}
      <QueryState query={list} label="transactions">
        {(items) =>
          items.length === 0 ? (
            <EmptyState id="no-transactions" level={2} title={filtersActive ? 'No transactions fit these filters' : 'No transactions imported yet'}>
              {filtersActive ? 'Clear a filter to see more. Nothing is hidden by Ledger beyond the filters above.' : <>Transactions appear after a bank is connected and an import has run. <Link to="/connections" className="underline underline-offset-4">Go to bank connections</Link>.</>}
            </EmptyState>
          ) : (
            <>
              <p role="status" className="text-xs text-muted-foreground">
                {items.length} transaction{items.length === 1 ? '' : 's'} loaded{list.hasNextPage ? '; more are available' : '; that is all of them'}.
              </p>
              <div className="overflow-hidden rounded-md md:border md:border-border">
                <table role="table" className="w-full text-left text-sm max-md:block">
                  <caption className="sr-only">Bank transactions, {search.order === 'oldest' ? 'oldest' : 'newest'} first</caption>
                  <thead role="rowgroup" className="bg-muted text-xs uppercase text-muted-foreground max-md:block max-md:sr-only">
                    <tr role="row" className="max-md:block">
                      <th scope="col" role="columnheader" className="px-3 py-2 max-md:block">Date</th>
                      <th scope="col" role="columnheader" className="px-3 py-2 max-md:block">Bank text</th>
                      <th scope="col" role="columnheader" className="px-3 py-2 max-md:block">Account</th>
                      <th scope="col" role="columnheader" className="px-3 py-2 text-right max-md:block">Amount</th>
                      <th scope="col" role="columnheader" className="px-3 py-2 max-md:block">Status</th>
                      <th scope="col" role="columnheader" className="px-3 py-2 max-md:block">Matching</th>
                      <th scope="col" role="columnheader" className="px-3 py-2 max-md:block">Merchant</th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup" className="max-md:block max-md:space-y-2">
                    {items.map((t) => <Row key={t.id} t={t} account={byId.get(t.account_id)} />)}
                  </tbody>
                </table>
              </div>
              {list.hasNextPage && (
                <Button variant="outline" className="h-auto min-h-9 whitespace-normal" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                  {list.isFetchingNextPage ? 'Loading…' : 'Load more transactions'}
                </Button>
              )}
              {list.isFetchNextPageError && <p role="alert" className="text-sm">Could not load more transactions. The ones above are unchanged; try again.</p>}
            </>
          )
        }
      </QueryState>
    </section>
  )
}

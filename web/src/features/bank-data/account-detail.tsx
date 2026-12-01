import { useEffect, useRef } from 'react'
import { Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { Amount, DateText, InstantText } from '@/components/formatted'
import { EmptyState } from '@/components/state-panels'
import { QueryState } from '@/components/query-state'
import { Mono } from '@/components/mono'
import { BALANCE_LABEL } from '@/features/banking/diagnosis'
import { useBalanceHistory, useBankAccount } from './api'
import { AccountCard, accountTitle, NOT_SPENDABLE } from './accounts-page'
import { AfterTitle } from '@/components/shell/header-slots'

/** /accounts/$id: one account and its stored balance snapshots, newest first. History is append-only: a later figure never replaces an earlier one. */
export function AccountDetailPage({ id }: { id: string }) {
  const account = useBankAccount(id)
  const history = useBalanceHistory(id)
  // Load more keeps focus: the button stays focusable (aria-disabled) while loading, and focus moves to the count line once new rows are in.
  const status = useRef<HTMLParagraphElement>(null)
  const focusFrom = useRef<number | null>(null)
  const loaded = history.data?.length ?? 0
  useEffect(() => {
    if (focusFrom.current === null || loaded <= focusFrom.current) return
    focusFrom.current = null
    status.current?.focus()
  }, [loaded])
  return (
    <section className="space-y-4">
      <p className="text-sm"><Link to="/accounts" className="underline underline-offset-4">← All accounts</Link></p>
      <h1 className="text-2xl font-semibold break-words">{account.data ? accountTitle(account.data) : 'Account'}: balance history</h1>
      <p className="text-sm text-muted-foreground">{NOT_SPENDABLE}</p>
      <AfterTitle />
      <QueryState query={account} label="the account">
        {(a) => <AccountCard a={a} headingLevel={2} />}
      </QueryState>
      <h2 className="text-lg font-semibold">Balance snapshots</h2>
      <QueryState query={history} label="balance history">
        {(items) =>
          items.length === 0 ? (
            <EmptyState id="no-balances" title="No balance has been stored for this account">The bank has not reported one. Ledger does not guess one.</EmptyState>
          ) : (
            <>
              <div role="region" aria-label="Balance snapshots table" tabIndex={0} className="overflow-x-auto rounded-md border border-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                <table className="w-full min-w-[32rem] text-left text-sm">
                  <caption className="sr-only">Stored balance snapshots, newest first</caption>
                  <thead className="bg-muted text-xs uppercase text-muted-foreground">
                    <tr>
                      <th scope="col" className="px-3 py-2">Obtained</th>
                      <th scope="col" className="px-3 py-2">Type</th>
                      <th scope="col" className="px-3 py-2">Amount</th>
                      <th scope="col" className="px-3 py-2">Bank date</th>
                      <th scope="col" className="px-3 py-2">Bank's code</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((b) => (
                      <tr key={b.id} className="border-t border-border align-top">
                        <th scope="row" className="px-3 py-2 font-normal"><InstantText value={b.obtained_at} wrap /></th>
                        <td className="px-3 py-2">{BALANCE_LABEL[b.type] ?? b.type}</td>
                        <td className="px-3 py-2"><Amount amount={b.amount.amount} currency={b.amount.currency} className="tabular-nums" /></td>
                        <td className="px-3 py-2">{b.reference_date ? <DateText value={b.reference_date} /> : '—'}</td>
                        <td className="px-3 py-2"><Mono>{b.provider_type}</Mono></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p ref={status} tabIndex={-1} role="status" className="text-xs text-muted-foreground">
                {items.length} snapshot{items.length === 1 ? '' : 's'} loaded{history.hasNextPage ? '; more are available' : '; that is all of them'}.
              </p>
              {history.hasNextPage && (
                <Button
                  variant="outline"
                  className="h-auto min-h-9 whitespace-normal"
                  aria-disabled={history.isFetchingNextPage}
                  onClick={() => {
                    if (history.isFetchingNextPage) return
                    focusFrom.current = items.length
                    void history.fetchNextPage()
                  }}
                >
                  {history.isFetchingNextPage ? 'Loading…' : 'Load more snapshots'}
                </Button>
              )}
            </>
          )
        }
      </QueryState>
    </section>
  )
}

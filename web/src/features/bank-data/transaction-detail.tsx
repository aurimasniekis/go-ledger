import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Amount, DateText, InstantText } from '@/components/formatted'
import { Mono } from '@/components/mono'
import { QueryState } from '@/components/query-state'
import { MerchantDisclosure } from '@/features/merchants/transaction-merchant'
import { useBankAccounts, useTransaction } from './api'
import { accountTitle } from './accounts-page'
import { FreshnessBadge, freshnessNote } from './freshness'
import { BankText, bookingLabel, MATCH_HIDDEN, MatchCell, matchStateLabel, TEXT_HIDDEN, TransactionBadges } from './transactions-page'
import { AfterTitle } from '@/components/shell/header-slots'

function Item({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="space-y-0.5">
      <dt className="text-xs text-muted-foreground">{term}</dt>
      <dd className="break-words text-sm">{children}</dd>
    </div>
  )
}

const grid = 'grid gap-x-6 gap-y-3 sm:grid-cols-2'

/** /transactions/$id: one bank transaction as reported, where it came from, how current it is, and what points at it. User decisions are never edited here. */
export function TransactionDetailPage({ id }: { id: string }) {
  const q = useTransaction(id)
  const accounts = useBankAccounts()
  return (
    <section className="space-y-4">
      <p className="text-sm"><Link to="/transactions" search={q.data ? { account: q.data.account_id } : {}} className="underline underline-offset-4">← Transactions</Link></p>
      <h1 className="text-2xl font-semibold break-words">Transaction{q.data ? ` of ${q.data.date}` : ''}</h1>
      <AfterTitle />
      <QueryState query={q} label="the transaction">
        {(t) => {
          const account = accounts.data?.find((a) => a.id === t.account_id)
          const note = freshnessNote(t.freshness.state)
          return (
            <div className="space-y-6">
              <section aria-labelledby="tx-fact" className="space-y-3 rounded-lg border border-border bg-surface p-4">
                <h2 id="tx-fact" className="text-lg font-semibold">What the bank reported</h2>
                <TransactionBadges t={t} />
                <dl className={grid}>
                  <Item term="Amount (source currency, signed: negative is money out)"><Amount amount={t.amount.amount} currency={t.amount.currency} className="text-base font-semibold tabular-nums" /></Item>
                  {t.instructed_amount && <Item term="Instructed amount"><Amount amount={t.instructed_amount.amount} currency={t.instructed_amount.currency} className="tabular-nums" /></Item>}
                  <Item term="Date that places it"><DateText value={t.date} /></Item>
                  <Item term="Booking date">{t.booking_date ? <DateText value={t.booking_date} /> : '—'}</Item>
                  <Item term="Value date">{t.value_date ? <DateText value={t.value_date} /> : '—'}</Item>
                  <Item term="Transaction date">{t.transaction_date ? <DateText value={t.transaction_date} /> : '—'}</Item>
                  <Item term="Bank's status">{bookingLabel(t)} (<Mono>{t.provider_status || 'none'}</Mono>)</Item>
                  <Item term="Counts for payment matching">{t.countable ? 'Yes' : 'No: only a booked, still reported, not replaced transaction can be confirmed as a payment.'}</Item>
                  {t.superseded_by && <Item term="Replaced by"><Link to="/transactions/$id" params={{ id: t.superseded_by }} className="underline underline-offset-4">the booked entry</Link></Item>}
                </dl>
                <div>
                  <p className="text-xs text-muted-foreground">Bank text</p>
                  <p className="text-sm"><BankText t={t} /></p>
                  {t.bank_text_redacted && <p className="text-xs text-muted-foreground">{TEXT_HIDDEN} (the description and counterparty). Amounts, dates and identifiers are bank facts and stay visible.</p>}
                </div>
              </section>

              <section aria-labelledby="tx-prov" className="space-y-3 rounded-lg border border-border bg-surface p-4">
                <h2 id="tx-prov" className="text-lg font-semibold">Where it came from</h2>
                <dl className={grid}>
                  <Item term="Provider"><Mono>{t.provenance.provider}</Mono></Item>
                  <Item term="Account">{account ? <Link to="/accounts/$id" params={{ id: account.id }} className="underline underline-offset-4">{accountTitle(account)} ({account.institution.name})</Link> : <Mono>{t.provenance.account_id}</Mono>}</Item>
                  <Item term="Connection"><Link to="/connections" className="underline underline-offset-4">Bank connections</Link> (<Mono>{t.provenance.connection_id}</Mono>)</Item>
                  <Item term="Recognised again by">{t.provenance.key_kind === 'entry_reference' ? "the provider's own entry reference" : 'a reference derived from its content (the provider gave none)'}</Item>
                  <Item term="Entry reference">{t.provenance.entry_reference ? <Mono>{t.provenance.entry_reference}</Mono> : '—'}</Item>
                  <Item term="Provider transaction ID">{t.provenance.provider_transaction_id ? <Mono>{t.provenance.provider_transaction_id}</Mono> : '—'}</Item>
                  <Item term="Ledger's transaction ID"><Mono>{t.id}</Mono></Item>
                  <Item term="First imported"><InstantText value={t.provenance.imported_at} wrap /></Item>
                </dl>
              </section>

              <section aria-labelledby="tx-fresh" className="space-y-3 rounded-lg border border-border bg-surface p-4">
                <h2 id="tx-fresh" className="text-lg font-semibold">How current it is</h2>
                <p className="flex flex-wrap items-center gap-2"><FreshnessBadge state={t.freshness.state} />{t.freshness.stale && <span className="text-sm">The account's data is past the freshness threshold.</span>}</p>
                {note && <p className="text-sm">{note}</p>}
                <dl className={grid}>
                  <Item term="Account's last successful import">{t.freshness.account_last_success_at ? <InstantText value={t.freshness.account_last_success_at} wrap /> : 'never'}</Item>
                  <Item term="Last import that reported this transaction"><InstantText value={t.freshness.last_seen_at} wrap /></Item>
                  <Item term="Still reported by the bank">
                    {t.freshness.reported ? 'Yes' : <>No: an import covering its date stopped returning it{t.freshness.no_longer_reported_at && <> (<InstantText value={t.freshness.no_longer_reported_at} wrap />)</>}. Ledger keeps it as a fact and never deletes it.</>}
                  </Item>
                </dl>
              </section>

              <section aria-labelledby="tx-match" className="space-y-3 rounded-lg border border-border bg-surface p-4">
                <h2 id="tx-match" className="text-lg font-semibold">Matching and merchant</h2>
                <p className="text-xs text-muted-foreground">Your decisions about this transaction live in their own screens; nothing here changes the bank's facts.</p>
                <p className="text-sm"><MatchCell t={t} /></p>
                {t.matches === null || t.matches_redacted ? (
                  <p className="text-xs text-muted-foreground">{MATCH_HIDDEN}: which commitment this transaction paid is a payment-match decision.</p>
                ) : t.matches.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No payment match points at this transaction.</p>
                ) : (
                  <ul aria-label="Payment matches of this transaction" className="space-y-1 text-sm">
                    {t.matches.map((m) => (
                      <li key={m.id} className="flex flex-wrap items-baseline gap-x-2">
                        <span>{matchStateLabel(m.state)}</span>
                        <Amount amount={m.amount.amount} currency={m.amount.currency} className="tabular-nums" />
                        <span className="text-xs text-muted-foreground">occurrence <Mono>{m.occurrence_id}</Mono></span>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                  <Link to="/matches" className="underline underline-offset-4">Review payment matches</Link>
                  <MerchantDisclosure transactionId={t.id} subject={t.counterparty || `transaction of ${t.date}`} inline />
                </p>
              </section>
            </div>
          )
        }}
      </QueryState>
    </section>
  )
}

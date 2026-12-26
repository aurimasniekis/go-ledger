import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { Breadcrumb } from '@/components/breadcrumb'
import { Section, cardLinkClass } from '@/components/card'
import { FreshnessChip } from '@/components/chips'
import { DateText, InstantText } from '@/components/formatted'
import { Money, MoneyFitRow } from '@/components/money'
import { Mono } from '@/components/mono'
import { PageHeader } from '@/components/page-header'
import { RelativeTime, useNow } from '@/components/relative-time'
import { FailedState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import { StatTile } from '@/components/stat-tile'
import { apiFetch } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { SEP, formatInstantUtc } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { BankConnection } from '@/features/banking/types'
import type { Page } from '@/lib/types'
import { useConnections } from '@/features/banking/api'
import { BALANCE_LABEL } from '@/features/banking/diagnosis'
import { disconnectedAccounts, inATotal, isOwedPurpose, isSavings, worstFetch } from '@/features/home/home-model'
import { OFF_FETCH, useApplicationOff, type OffReason } from '@/features/banking/application-off'
import { UNKNOWN_REASON } from '@/lib/freshness'
import { useOutlook } from '@/features/outlook/api'
import type { Outlook } from '@/features/outlook/types'
import { useLoadAll } from '@/features/organisation/api'
import { bankDataKey, useBankAccount } from './api'
import { AccountName, ConsentDate, consentEnd, NOT_SPENDABLE } from './accounts-page'
import { accountSuperseded, shownFreshness } from '@/features/banking/diagnosis'
import { connectionWords, consentSoon, providerName, purposeOf } from './accounts-model'
import { BalanceChart } from './balance-chart'
import { BankReadGate } from './bank-read-gate'
import { freshnessNote, renewedNote } from './freshness'
import { PurposeControl, PurposeSummary } from './purpose-control'
import { PURPOSES, bankTypeLong, usePurposeSettings } from './purposes'
import type { BankAccountEntry, BankTransaction } from './types'

/** The account's ten newest transactions, under the bank-data transactions prefix so a bank change refetches them. */
function useAccountTransactions(id: string) {
  return useQuery({
    queryKey: [...bankDataKey, 'transactions', 'account', id, 10],
    queryFn: async ({ signal }) =>
      (await apiFetch<Page<BankTransaction>>(`/api/v1/transactions?${new URLSearchParams({ account_id: id, limit: '10' }).toString()}`, { signal })).items,
  })
}

/** Where the last balance of an account behind a switched-off application still is (ADR-0112 point 5). */
function stillIn(a: Outlook['accounts'][number]) {
  if (a.counted) return 'still counts in Balance'
  const p = a.purpose ?? 'day_to_day'
  if (isSavings(p)) return 'is still in the savings totals'
  if (isOwedPurpose(p)) return 'is still in the owed total'
  return 'is still in the total for its purpose'
}

// The render's tile names (spec v2 6.2): "Booked balance" and "Available".
const TILE_LABEL: Record<string, string> = { booked: 'Booked balance', available: 'Available', expected: 'Expected balance', other: 'Other balance' }

/**
 * Where the Bank data tile goes in the row: beside the balance tiles when the row has room for it, otherwise across a
 * row of its own, so no grid cell is left empty (one booked balance: two tiles side by side, never a third blank one).
 * A lone balance sits beside Bank data from sm (640 px) up; two or more balances sit side by side from 380 px (the 390
 * render), so Booked and Available share a row on a phone. Below those breakpoints every tile stacks full width.
 * The row must also be wide enough for its text (container widths in rem, so they grow with the text size, which the
 * viewport breakpoints do not): two columns need 20rem and three 30rem, both always met at 100 % text.
 */
function tileGrid(balances: number) {
  const n = Math.max(1, balances)
  if (n === 1) return { grid: 'sm:@min-[20rem]:grid-cols-2', bank: '' }
  const grid = 'min-[380px]:@min-[20rem]:grid-cols-2 xl:@min-[30rem]:grid-cols-3'
  if (n === 2) return { grid, bank: 'min-[380px]:@min-[20rem]:col-span-2 xl:@min-[30rem]:col-span-1' }
  return { grid, bank: cn(n % 2 === 0 && 'min-[380px]:@min-[20rem]:col-span-2', n % 3 === 1 ? 'xl:@min-[30rem]:col-span-2' : n % 3 === 0 ? 'xl:@min-[30rem]:col-span-3' : 'xl:@min-[30rem]:col-span-1') }
}

/** `why` is set when the account reads as not fetched because of its bank (useApplicationOff). */
function BalanceTiles({ a, why, connection }: { a: BankAccountEntry; why?: OffReason; connection?: BankConnection }) {
  const f = a.freshness
  const shown = shownFreshness(f, f.last_error?.kind, connection)
  const note = why ? freshnessNote('disconnected', why) : connection && accountSuperseded(a, connection) ? renewedNote(f.last_success_at) : freshnessNote(shown)
  const layout = tileGrid(a.balances.length)
  return (
    // A lone balance and Bank data side by side from sm (640 px); two or more balances side by side from 380 px. Bank data beside them at xl, or under them.
    // The balance figures share one size (MoneyFitRow).
    <MoneyFitRow amounts={a.balances.map((b) => b.amount.amount)}>
    <div className="@container">
    <div className={cn('grid grid-cols-[minmax(0,1fr)] gap-4', layout.grid)} data-testid="account-tiles">
      {a.balances.length === 0 && (
        <StatTile label="Balance" value={<p className="text-small text-muted-foreground">The bank has not reported a balance for this account. Ledger does not guess one.</p>} />
      )}
      {a.balances.map((b) => (
        <StatTile
          key={b.type + b.amount.currency}
          label={TILE_LABEL[b.type] ?? BALANCE_LABEL[b.type] ?? b.type}
          value={<Money amount={b.amount.amount} currency={b.amount.currency} size="tile" />}
          sub={
            <p data-testid={'balance-' + b.type}>
              {b.reference_date ? (
                <>
                  bank date <DateText value={b.reference_date} />
                </>
              ) : (
                <>
                  no bank date{SEP}fetched <InstantText value={b.obtained_at} />
                </>
              )}
            </p>
          }
        />
      ))}
      <StatTile
        className={layout.bank}
        label="Bank data"
        action={<FreshnessChip state={why ? OFF_FETCH[why] : worstFetch([shown])} fetchedAt={f.last_success_at ?? undefined} bankDate={a.balances.map((b) => b.reference_date).filter((d): d is string => !!d).sort()[0]} />}
        value={<span className="text-tile-sm font-semibold tracking-tight lg:text-tile">{f.last_success_at ? <RelativeTime value={f.last_success_at} /> : 'Never'}</span>}
        sub={
          <>
            <p>{f.last_success_at ? <>fetched {formatInstantUtc(f.last_success_at)}</> : 'Nothing has been fetched from this account yet.'}</p>
            {a.transactions_through && (
              <p>
                transactions through <DateText value={a.transactions_through} />
              </p>
            )}
            {note && <p className="text-foreground">{note}</p>}
          </>
        }
      />
    </div>
    </div>
    </MoneyFitRow>
  )
}

function LatestTransactions({ id }: { id: string }) {
  const q = useAccountTransactions(id)
  const action = (
    <Link to="/transactions" search={{ account: id }} className={cardLinkClass}>
      View all
      <ChevronRight aria-hidden className="size-3.5" />
    </Link>
  )
  let body: ReactNode
  if (q.isPending) body = <Skeleton className="h-32 w-full" />
  else if (!q.data) body = <FailedState bare title="Transactions not loaded" error={q.error} onRetry={() => void q.refetch()} />
  else if (q.data.length === 0) body = <p className="text-small text-muted-foreground">The bank has reported no transactions for this account.</p>
  else
    body = (
      <ul className="-my-1 divide-y divide-border">
        {q.data.map((t) => (
          <li key={t.id} className="@container relative flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
            <div className="min-w-[min(10rem,100%)] flex-1">
              <p className="text-small font-semibold">
                <Link to="/transactions/$id" params={{ id: t.id }} className="rounded-sm after:absolute after:inset-0 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                  {t.counterparty || t.description || (t.bank_text_redacted ? 'Bank text hidden' : 'Transaction')}
                </Link>
              </p>
              <p className="text-label text-muted-foreground">
                {t.counterparty && t.description ? <Mono className="text-label">{t.description}</Mono> : null}
                {t.counterparty && t.description ? SEP : null}
                <DateText value={t.date} />
                {t.booking_status === 'pending' ? SEP + 'pending' : ''}
              </p>
            </div>
            <Money amount={t.amount.amount} currency={t.amount.currency} signed direction wrapCode className="max-w-full" fit />
          </li>
        ))}
      </ul>
    )
  return (
    <Section title="Latest transactions" action={action}>
      {body}
    </Section>
  )
}

function BankFacts({ a, connection }: { a: BankAccountEntry; connection?: BankConnection }) {
  const type = bankTypeLong(a.provider_account_type)
  const now = useNow()
  const soon = connection ? consentSoon(connection, now) : false
  const end = connection ? consentEnd(connection, now) : undefined
  const row = (term: string, value: ReactNode) => (
    <div className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 py-2">
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="text-right font-medium">{value}</dd>
    </div>
  )
  return (
    <Section title="Bank facts">
      <dl className="-my-2 divide-y divide-border text-small" data-testid="bank-facts">
        {row('Bank account type', a.purpose_source === 'not_read' ? 'not read yet' : type ? type : 'not given by the bank')}
        {a.product && row('Product', a.product)}
        {row('Currency', a.currency === 'XXX' ? 'several currencies' : a.currency)}
        {a.identifier_hint &&
          row(
            'Account',
            <>
              <span aria-hidden>••</span>
              <span className="sr-only">ending</span> {a.identifier_hint}
            </>,
          )}
        {row('Bank', `${a.institution.name} (${a.institution.country})`)}
        {row('Provider', providerName(a.provider))}
        {connection &&
          end &&
          row(
            end === 'ran_out' ? 'Access ran out' : 'Consent until',
            // The same words and tone as the Banks card on /accounts: 14 days or fewer left is the stale tone.
            <span data-testid="facts-consent" data-soon={soon ? 'true' : 'false'} className={cn(soon && 'font-semibold text-status-stale')}>
              <ConsentDate c={connection} />
            </span>,
          )}
        {row('First seen', <InstantText value={a.first_seen_at} wrap />)}
        {a.no_longer_reported && row('Reported', 'no longer reported by the bank')}
      </dl>
    </Section>
  )
}

/**
 * /accounts/$id (spec v2 6.2, slice S4): the account's booked and available balances with their bank dates, how fresh
 * its data is, the booked balance over 90 days (chart or table), the latest transactions, and on the right the
 * PurposeControl above the bank's facts. On a phone the purpose is a one-line card under the header.
 */
export function AccountDetailPage({ id }: { id: string }) {
  return (
    <BankReadGate title="Account" hidden="This account and its balances are not shown.">
      <AccountDetail key={id} id={id} />
    </BankReadGate>
  )
}

function AccountDetail({ id }: { id: string }) {
  const me = useMe()
  const grants = me.data?.grants
  const canWrite = holds(grants, 'connections:write')
  const canAudit = holds(grants, 'audit:read')
  const account = useBankAccount(id)
  const settings = usePurposeSettings()
  const connections = useConnections()
  useLoadAll(connections)
  // The outlook says whether this account is left out of the totals; the connection status alone cannot, because a bank
  // whose application is switched off reads as disconnected and still counts.
  const canOutlook = holds(grants, 'commitments:read')
  const outlook = useOutlook(undefined, undefined, undefined, canOutlook && !!me.data)
  const a = account.data
  const connection = a ? connections.data?.find((c) => c.id === a.connection_id) : undefined
  const bank = useApplicationOff()
  const listed = canOutlook ? outlook.data?.accounts.find((x) => x.id === a?.id) : undefined

  if (!a) {
    return (
      <div>
        <nav aria-label="Breadcrumb" className="mb-1 text-small">
          <Link to="/accounts" className="text-link hover:underline">
            Accounts
          </Link>
        </nav>
        <PageHeader title="Account" pending={account.isPending} />
        {account.isPending ? (
          <div data-state-panel role="status" className="clear-both">
            <span className="sr-only">Loading the account…</span>
            <Skeleton className="h-40 w-full rounded-card" />
          </div>
        ) : (
          <FailedState title="Account not loaded" error={account.error} onRetry={() => void account.refetch()} />
        )}
      </div>
    )
  }
  const purpose = PURPOSES[purposeOf(a)].label
  const notCounted = canOutlook && disconnectedAccounts(outlook.data).some((x) => x.id === a.id)
  const why = a.connection_status === 'disconnected' || bank.behind.has(a.connection_id) ? bank.reason(a.connection_id, notCounted) : undefined
  const off = why === 'application_off'
  const ended = !why && shownFreshness(a.freshness, a.freshness.last_error?.kind, connection) === 'reconnect_required'
  const state = off ? 'application off' : why && why !== 'disconnected' ? UNKNOWN_REASON[why].label.toLowerCase() : connectionWords(ended ? 'reconnect_required' : a.connection_status)
  return (
    <div>
      <Breadcrumb current={purpose}>
        <Link to="/accounts">Accounts</Link>
      </Breadcrumb>
      <PageHeader
        title={<AccountName a={a} suffixClassName="text-[0.7em]" />}
        description={
          <>
            {a.institution.name} · through {providerName(a.provider)} · {state}
          </>
        }
      />
      {notCounted && (
        <p data-testid="account-disconnected" className="mb-4 rounded-card border border-border-control bg-surface px-4 py-3 text-small">
          Bank disconnected: not counted. This account is left out of Balance, the outlook and the savings and owed totals until you reconnect. Its last balance is shown here.
        </p>
      )}
      {off && listed && inATotal(listed) && (
        <p data-testid="account-application-off" className="mb-4 rounded-card border border-border-control bg-surface px-4 py-3 text-small">
          Application off. Nothing new is fetched, but its last balance {stillIn(listed)}.
        </p>
      )}
      <PurposeSummary account={a} settings={settings.data} canWrite={canWrite} canAudit={canAudit} className="mb-4 lg:hidden" />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-4">
          <BalanceTiles a={a} why={why} connection={connection} />
          <BalanceChart id={a.id} />
          <LatestTransactions id={a.id} />
          <p className="text-small text-muted-foreground" data-testid="account-caveat">
            {NOT_SPENDABLE}
          </p>
        </div>
        <div className="space-y-4">
          <div className="hidden lg:block">
            <PurposeControl account={a} settings={settings.data} canWrite={canWrite} canAudit={canAudit} />
          </div>
          <BankFacts a={a} connection={connection} />
        </div>
      </div>
    </div>
  )
}

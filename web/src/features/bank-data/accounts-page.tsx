import { useId, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronRight, Landmark, RefreshCw, Wallet } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { IconBox, Section, cardLinkClass } from '@/components/card'
import { Chip, CorrectionChip, FreshnessChip, FreshnessLine } from '@/components/chips'
import { DateText } from '@/components/formatted'
import { Money, MoneyFitRow } from '@/components/money'
import { PageHeader } from '@/components/page-header'
import { EmptyState, FailedState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import { StatTile } from '@/components/stat-tile'
import { useNow } from '@/components/relative-time'
import { useToast } from '@/components/toast'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { SEP, formatAmount } from '@/lib/format'
import { cn } from '@/lib/utils'
import { calendarDateIn } from '@/lib/zone'
import { useReportingZone } from '@/lib/reporting-zone'
import { useLoadAll } from '@/features/organisation/api'
import { refresh, useConnections } from '@/features/banking/api'
import { OFF_FETCH, onlyApplicationOff, useApplicationOff, type OffReason } from '@/features/banking/application-off'
import type { BankConnection } from '@/features/banking/types'
import { accountBankDate } from '@/components/shell/freshness-pill'
import { accessLeft } from '@/features/banking/answer'
import { accessEnded, connectionFreshness, lastRefreshedAt, noAccounts, shownFreshness } from '@/features/banking/diagnosis'
import { PURPOSE_ICON } from '@/features/home/purpose-icons'
import { EmptyTotalWords } from '@/features/home/empty-total'
import { balanceCaption, balanceLines, convertedNote, countsInBalance, disconnectedAccounts, disconnectedCount, emptyTotal, leftOutNote, inATotal, isOwedPurpose, isSavings, NOT_IN_BALANCE, NOT_IN_OWED, plural, purposeRows, rowsFreshness, savingsParts, worstFetch, type BalanceLine, type PurposeRow } from '@/features/home/home-model'
import { BankReadGate } from './bank-read-gate'
import { useOutlook } from '@/features/outlook/api'
import type { AccountPurpose, Outlook } from '@/features/outlook/types'
import { useBankAccounts } from './api'
import { AccountSpark } from './balance-chart'
import { accountGroups, consentDaysLeft, consentSoon, goneCount, initials, rowBalance, type AccountGroup } from './accounts-model'
import { PURPOSE_KEYS, PURPOSE_ORDER, PURPOSES, bankTypeText, usePurposeSettings, userSet, type PurposeSetting } from './purposes'
import { SETTINGS_PURPOSES } from './purpose-control'
import type { BankAccountEntry } from './types'

/** The one sentence that keeps a balance from being read as spendable money (spec v2 3.4). */
export const NOT_SPENDABLE = 'A balance is what the bank reported; it is not money that is safe to spend.'

export function accountTitle(a: Pick<BankAccountEntry, 'name' | 'product'>): string {
  return a.name || a.product || 'Account'
}

/** "Example Bank · Main account" for a filter option or a table cell. */
export function accountLabel(a: BankAccountEntry): string {
  return `${a.institution.name} · ${accountTitle(a)}${a.identifier_hint ? ` ending ${a.identifier_hint}` : ''} (${a.currency === 'XXX' ? 'several currencies' : a.currency})`
}

/** "Everyday account •• 4821": the masked identifier is read as "ending 4821". */
export function AccountName({ a, className, suffixClassName }: { a: Pick<BankAccountEntry, 'name' | 'product' | 'identifier_hint'>; className?: string; suffixClassName?: string }) {
  return (
    <span className={className}>
      {accountTitle(a)}
      {a.identifier_hint && (
        <>
          {' '}
          {/* "•• 0388" never breaks apart (320 px); the space before it may. */}
          <span className={cn('font-normal whitespace-nowrap text-muted-foreground', suffixClassName)}>
            <span aria-hidden>••</span>
            <span className="sr-only">ending</span> {a.identifier_hint}
          </span>
        </>
      )}
    </span>
  )
}

// ---- tiles (spec v2 6.1: Balance per currency, Savings and emergency fund, Owed) ----

function BalanceTileView({ line, caption, converted }: { line: BalanceLine; caption: string; converted?: ReturnType<typeof convertedNote> }) {
  const n = line.accountCount
  return (
    <StatTile
      label={`Balance · ${line.currency}`}
      // The chip names the state only ("Stale"); the line under the figure says when it was fetched (no clock twice).
      action={<FreshnessChip state={line.fetch} fetchedAt={line.fetch === 'stale' ? undefined : line.fetchedAt} bankDate={line.bankDate} />}
      value={<Money amount={line.balance.amount} currency={line.balance.currency} size="tile" />}
      sub={
        <p data-testid={'balance-meta-' + line.currency} className="[&_span.whitespace-nowrap]:whitespace-normal">
          {formatAmount(String(n))} {n === 1 ? caption.replace(/accounts$/, 'account') : caption}
          {SEP}
          <FreshnessLine state={line.fetch} fetchedAt={line.fetchedAt} bankDate={line.bankDate} oldest={line.oldest} withState={false} stackBankDate />
        </p>
      }
      footer={
        converted ? (
          <p data-testid="balance-converted" className="@container flex flex-wrap items-baseline gap-x-1.5 rounded-lg border border-dashed border-border-control px-2 py-1">
            {converted.amount && (
              <>
                <span aria-hidden>≈</span>
                <span className="sr-only">About </span>
                <Money amount={converted.amount.amount} currency={converted.amount.currency} size="inline" className="font-semibold text-foreground" fit />
              </>
            )}
            <span>{converted.text}</span>
          </p>
        ) : undefined
      }
    />
  )
}

function PurposeTile({ label, rows, empty, note, gone }: { label: string; rows: PurposeRow[]; empty: ReactNode; note?: string; gone: string | null }) {
  const fresh = rowsFreshness(rows)
  return (
    <StatTile
      // Label and state chip on one line, like the Balance tiles (an icon would push the label onto two lines at 1440).
      label={label}
      // The state as a chip top right, as on the Balance tiles; the line under the figures carries the two clocks.
      action={rows.length > 0 ? <FreshnessChip state={fresh.fetch} fetchedAt={fresh.fetch === 'stale' ? undefined : fresh.fetchedAt} bankDate={fresh.bankDate} /> : undefined}
      value={
        rows.length === 0 ? (
          <p className="text-small text-muted-foreground [overflow-wrap:anywhere]">{gone ?? empty}</p>
        ) : (
          <ul className="space-y-1">
            {rows.map((r, i) => (
              <li key={r.purpose} data-testid={'tile-' + r.purpose}>
                <div className="flex flex-wrap gap-x-3">
                  {r.totals.map((m) => (
                    // The first purpose's figure leads; the next (the emergency fund under savings) is a step smaller, as in the
                    // render, and never larger than the lead at any text size (MoneyScope caps a stat at the page's tile figures).
                    <Money key={m.currency} amount={m.amount} currency={m.currency} size={i === 0 ? 'tile' : 'stat'} fit={i > 0} />
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  {PURPOSES[r.purpose].label.toLowerCase()}
                  {SEP}
                  {plural(r.accountCount, 'account')}
                </p>
              </li>
            ))}
          </ul>
        )
      }
      sub={
        rows.length > 0 ? (
          <>
            <p className="[&_span.whitespace-nowrap]:whitespace-normal">
              <FreshnessLine state={fresh.fetch} fetchedAt={fresh.fetchedAt} bankDate={fresh.bankDate} oldest={rows.reduce((n, r) => n + r.accountCount, 0) > 1} withState={false} />
            </p>
            {note && <p>{note}</p>}
            {gone && <p className="text-foreground [overflow-wrap:anywhere]">{gone}</p>}
          </>
        ) : undefined
      }
    />
  )
}

function Tiles({ query, reporting }: { query: ReturnType<typeof useOutlook>; reporting: string | null | undefined }) {
  const bank = useApplicationOff()
  if (query.isPending) {
    return (
      <div role="status" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <span className="sr-only">Loading the totals…</span>
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-36 w-full rounded-card" />
        ))}
      </div>
    )
  }
  if (!query.data) return <FailedState title="Totals not loaded" error={query.error} onRetry={() => void query.refetch()} />
  const o: Outlook = query.data
  const lines = balanceLines(o, reporting, bank)
  const converted = convertedNote(o, lines)
  const { saved, owed } = savingsParts(purposeRows(o, reporting, bank))
  const caption = balanceCaption(o)
  const gone = leftOutNote(o, NOT_IN_BALANCE, countsInBalance(o))
  // "No account …" only when no account of the tile exists; otherwise the Balance tile's words (emptyTotal).
  const nothing = (none: string, of?: (p: AccountPurpose) => boolean, kind?: string) => {
    const empty = emptyTotal(o, of, kind)
    return empty ? <EmptyTotalWords empty={empty} /> : none
  }
  return (
    // Every tile figure in the row shares one size (MoneyFitRow): the balance tiles and the purpose tiles' figures, the
    // emergency fund under savings included, so the row reads even at 200 % text (decision C-UI-TS-2).
    <MoneyFitRow amounts={[...lines.map((l) => l.balance.amount), ...[...saved, ...owed].flatMap((r) => r.totals.map((m) => m.amount))]}>
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" data-testid="accounts-tiles">
      {lines.length === 0 ? (
        <StatTile label="Balance" icon={Wallet} value={<p className="text-small text-muted-foreground [overflow-wrap:anywhere]">{gone ?? nothing('No counted account has reported a balance.')}</p>} />
      ) : (
        lines.map((l, i) => <BalanceTileView key={l.currency} line={l} caption={caption} converted={i === 0 ? converted : null} />)
      )}
      <PurposeTile label="Savings and emergency fund" rows={saved} empty={nothing('No account has the Savings or Emergency fund purpose.', isSavings, 'savings or emergency fund ')} gone={leftOutNote(o, 'Not in this total', isSavings)} />
      <PurposeTile label="Owed" rows={owed} empty={nothing('No card or loan account.', isOwedPurpose, 'card or loan ')} note="As your bank reports it · never in Balance" gone={leftOutNote(o, NOT_IN_OWED, isOwedPurpose)} />
      {gone && lines.length > 0 && (
        <p data-testid="accounts-disconnected" className="text-small sm:col-span-2 xl:col-span-4 [overflow-wrap:anywhere]">
          {gone}
        </p>
      )}
    </div>
    </MoneyFitRow>
  )
}

// ---- purpose groups ----

/** off: the bank application is switched off; counts: and the balance is still in a total. */
function AccountRow({ a, connection, disconnected, why, counts }: { a: BankAccountEntry; connection?: BankConnection; disconnected: boolean; why?: OffReason; counts: boolean }) {
  const b = rowBalance(a)
  const off = why === 'application_off'
  const fetch = why ? OFF_FETCH[why] : worstFetch([shownFreshness(a.freshness, a.freshness.last_error?.kind, connection)])
  return (
    <li className="@container relative flex flex-wrap items-center gap-x-3 gap-y-1 py-3 hover:bg-muted/50 sm:@min-[22rem]:flex-nowrap" data-testid="account-row" data-account-id={a.id} data-freshness={a.freshness.state}>
      <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-secondary text-label font-semibold text-secondary-foreground">
        {initials(a.institution.name)}
      </span>
      <div className="min-w-[min(12rem,100%)] flex-1">
        <p className="text-small font-semibold">
          <Link
            to="/accounts/$id"
            params={{ id: a.id }}
            className="rounded-sm after:absolute after:inset-0 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <AccountName a={a} />
          </Link>
        </p>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-label text-muted-foreground">
          <span>
            {a.institution.name}
            {SEP}
            {bankTypeText(a)}
          </span>
          {userSet(a) && <CorrectionChip bankValue={a.provider_account_type ?? 'no type'}>Set by you</CorrectionChip>}
          {a.no_longer_reported && <Chip>No longer reported</Chip>}
          {disconnected && <Chip className={WRAPS}>Bank disconnected · not counted</Chip>}
          {off && counts && <span className="text-foreground">Its last balance is still in this total.</span>}
        </p>
      </div>
      <AccountSpark id={a.id} className="hidden w-28 md:block" />
      <div className="ml-auto min-w-0 text-right">
        {b ? (
          <>
            <Money amount={b.amount.amount} currency={b.amount.currency} size="row" wrapCode fit alignEnd />
            {b.type !== 'booked' && <span className="ml-1 text-label text-muted-foreground">{b.type}</span>}
          </>
        ) : (
          <span className="text-small text-muted-foreground">No balance reported</span>
        )}
        <p className="text-label text-muted-foreground [&_span.whitespace-nowrap]:whitespace-normal" data-testid="account-row-clocks">
          <FreshnessLine state={fetch} fetchedAt={a.freshness.last_success_at ?? b?.obtained_at} bankDate={b?.reference_date ?? undefined} />
        </p>
      </div>
    </li>
  )
}

// The chip's words wrap inside it when the header is narrower than they are (a phone at 200 % text).
const WRAPS = 'h-auto min-h-6 py-0.5 whitespace-normal'

function CountsChip({ g }: { g: AccountGroup }) {
  if (g.owed) return <Chip className={cn('bg-secondary text-secondary-foreground', WRAPS)}>Owed · never in Balance</Chip>
  if (g.counts === undefined) return null
  return g.counts ? (
    <Chip icon={Wallet} className={cn('bg-status-paid-bg text-status-paid', WRAPS)}>
      Counts in Balance
    </Chip>
  ) : (
    <Chip className={WRAPS}>Not in Balance</Chip>
  )
}

const GROUP_HINT: Partial<Record<AccountGroup['purpose'], string>> = { credit_card: 'Cards you pay off', loan: 'Loans you pay back' }

function GroupCard({ g, outlook, bank }: { g: AccountGroup; outlook: Outlook | undefined; bank: ReturnType<typeof useApplicationOff> }) {
  const id = useId()
  const of = (p: AccountGroup['purpose']) => p === g.purpose
  const ids = new Set(disconnectedAccounts(outlook, of).map((a) => a.id))
  const gone = disconnectedCount(outlook, of, g.owed)
  return (
    <section aria-labelledby={id} className="rounded-card border border-border bg-surface p-4 shadow-card sm:p-5" data-testid={'group-' + g.purpose}>
      <header className="@container flex flex-wrap items-start gap-x-3 gap-y-2 border-b border-border pb-3">
        <IconBox icon={PURPOSE_ICON[g.purpose]} size="md" />
        <div className="min-w-[min(10rem,100%)] flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id={id} className="text-heading font-semibold">
              {PURPOSES[g.purpose].label}
            </h2>
            <CountsChip g={g} />
          </div>
          {/* The chip already says an owed group is never in Balance; the hint describes the accounts instead. */}
          <p className="text-small text-muted-foreground">{GROUP_HINT[g.purpose] ?? PURPOSES[g.purpose].hint}</p>
        </div>
        {/* Row-size figures at 16 px: a stat-size figure does not fit a 320 px screen at 200 % text. */}
        <div className="ml-auto flex flex-col items-end gap-0.5 text-base" data-testid={'group-totals-' + g.purpose}>
          {g.totals === undefined ? null : g.totals.length === 0 ? (
            <span className="text-small text-muted-foreground">{gone ? 'Nothing counted' : 'No usable balance'}</span>
          ) : (
            g.totals.map((m) => <Money key={m.currency} amount={m.amount} currency={m.currency} size="row" wrapCode fit />)
          )}
        </div>
      </header>
      {gone && (
        <p data-testid={'group-disconnected-' + g.purpose} className="pt-3 text-small [overflow-wrap:anywhere]">
          {gone}
        </p>
      )}
      <ul className="@container divide-y divide-border" aria-label={`${PURPOSES[g.purpose].label} accounts`}>
        {g.accounts.map((a) => (
          <AccountRow
            key={a.id}
            a={a}
            connection={bank.of(a.connection_id)}
            disconnected={ids.has(a.id)}
            why={a.freshness.state === 'disconnected' || bank.behind.has(a.connection_id) ? bank.reason(a.connection_id, ids.has(a.id)) : undefined}
            counts={inATotal(outlook?.accounts.find((x) => x.id === a.id))}
          />
        ))}
      </ul>
    </section>
  )
}

// ---- right column: banks and what counts ----

function bankFetch(c: BankConnection) {
  return onlyApplicationOff(c) ? 'application_off' : worstFetch([connectionFreshness(c)])
}

/**
 * What the end of a bank's consent still says: when it ends, that it ran out, or nothing. A disconnected bank's access is
 * not used, and access that has ended or was withdrawn has no end date: either would read as access Ledger still has.
 */
export function consentEnd(c: BankConnection, now: number): 'until' | 'ran_out' | undefined {
  if (!c.consent_valid_until || c.status === 'disconnected' || accessEnded(c)) return undefined
  return accessLeft(c, now) === 'ran out' ? 'ran_out' : 'until'
}

/**
 * "2026-12-02 (in 14 days)": the consent's end as a reporting-zone day with the days left. The caller gives the stale
 * tone from consentSoon (14 days or fewer left), so the Banks card and Bank facts read the same.
 */
export function ConsentDate({ c }: { c: Pick<BankConnection, 'consent_valid_until'> }) {
  const now = useNow()
  const zone = useReportingZone()
  if (!c.consent_valid_until) return null
  const left = accessLeft(c, now) === 'ran out' ? undefined : consentDaysLeft(c, now)
  return (
    <>
      <DateText value={calendarDateIn(Date.parse(c.consent_valid_until), zone)} />
      {left !== undefined && <> ({left === 0 ? 'ends today' : `in ${plural(left, 'day')}`})</>}
    </>
  )
}

function BanksCard({ connections, canWrite }: { connections: ReturnType<typeof useConnections>; canWrite: boolean }) {
  const now = useNow()
  const qc = useQueryClient()
  const toast = useToast()
  const online = useOnline()
  const [busy, setBusy] = useState(false)
  useLoadAll(connections)
  const items = connections.data ?? []
  const refreshable = items.some((c) => c.status === 'active' && !accessEnded(c))
  // Why there is no Refresh all, for the command palette (press.ts). Not while banks are still being read.
  const off = canWrite && !busy && !refreshable && connections.data && !connections.hasNextPage && !connections.isFetching ? (items.length === 0 ? 'No bank is connected.' : 'No bank can be refreshed now.') : undefined
  const refreshAll = async () => {
    setBusy(true)
    const active = items.filter((c) => c.status === 'active')
    const results = await Promise.allSettled(active.map((c) => refresh(c.id)))
    await Promise.all(PURPOSE_KEYS.map((queryKey) => qc.invalidateQueries({ queryKey })))
    setBusy(false)
    const failed = results.filter((r) => r.status === 'rejected')
    if (failed.length === 0) toast({ title: active.length === 1 ? 'Bank data refreshed' : `${active.length} banks refreshed` })
    else
      toast({
        title: `${failed.length} of ${active.length} banks not refreshed`,
        description: (failed[0] as PromiseRejectedResult).reason instanceof Error ? (failed[0] as PromiseRejectedResult).reason.message : undefined,
        tone: 'error',
      })
  }
  const action = (
    <Link to="/connections" className={cardLinkClass}>
      Connections
      <ChevronRight aria-hidden className="size-3.5" />
    </Link>
  )
  let body: ReactNode
  if (connections.isPending) body = <Skeleton className="h-24 w-full" />
  else if (!connections.data) body = <FailedState bare title="Banks not loaded" error={connections.error} onRetry={() => void connections.refetch()} />
  else if (items.length === 0) body = <p className="text-small text-muted-foreground">No bank is connected.</p>
  else
    body = (
      <>
        <ul className="divide-y divide-border">
          {items.map((c) => {
            const bankDate = c.accounts.map(accountBankDate).filter((d): d is string => !!d).sort()[0]
            const fetchedAt = c.accounts.map((a) => a.freshness.last_success_at).filter((d): d is string => !!d).sort()[0]
            const soon = consentSoon(c, now)
            const end = consentEnd(c, now)
            // Nothing is reported, so there is no balance to be current or old: only when the bank was last asked.
            const empty = noAccounts(c)
            const asked = c.last_refresh_run?.outcome === 'succeeded' ? (c.last_refresh_run.finished_at ?? undefined) : (lastRefreshedAt(c) ?? undefined)
            return (
              <li key={c.id} className="space-y-0.5 py-3 first:pt-0" data-testid="bank-row">
                <p className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-small font-semibold">{c.institution.name}</span>
                  {empty ? <Chip>No accounts</Chip> : <FreshnessChip state={bankFetch(c)} fetchedAt={bankFetch(c) === 'fresh' ? fetchedAt : undefined} bankDate={bankDate} />}
                </p>
                <p className="text-label text-muted-foreground [&_span.whitespace-nowrap]:whitespace-normal">
                  {empty ? (
                    <FreshnessLine state="fresh" fetchedAt={asked} withState={false} />
                  ) : (
                    <FreshnessLine state={bankFetch(c)} fetchedAt={fetchedAt} bankDate={bankDate} oldest={c.accounts.length > 1} withState={false} />
                  )}
                </p>
                {end && (
                  <p data-testid="bank-consent" data-soon={soon ? 'true' : 'false'} className={cn('text-label', soon ? 'font-semibold text-status-stale' : 'text-muted-foreground')}>
                    {end === 'ran_out' ? 'Access ran out' : 'Access until'} <ConsentDate c={c} />
                  </p>
                )}
                {accessEnded(c) && (
                  <Link to="/connections" className="text-label font-semibold text-link underline-offset-4 hover:underline">
                    Reconnect {c.institution.name}
                  </Link>
                )}
              </li>
            )
          })}
        </ul>
        {/* Not while a refresh can help no bank: then the Reconnect links are what there is to do. */}
        {canWrite && (busy || refreshable) && (
          <Button data-command="refresh" aria-busy={busy || undefined} className="mt-3 w-full" onClick={() => void refreshAll()} disabled={busy || !online} title={!online ? 'Not available offline' : undefined}>
            <RefreshCw aria-hidden className={cn('size-4', busy && 'motion-safe:animate-spin')} />
            {busy ? 'Refreshing…' : 'Refresh all'}
          </Button>
        )}
      </>
    )
  return (
    <Section title="Banks" icon={Landmark} action={action}>
      {body}
      {off && <span hidden data-command-off="refresh" data-why={off} />}
    </Section>
  )
}

function CountsCard({ settings }: { settings: ReturnType<typeof usePurposeSettings> }) {
  const action = (
    <Link to={SETTINGS_PURPOSES} className={cardLinkClass}>
      Change in Settings
      <ChevronRight aria-hidden className="size-3.5" />
    </Link>
  )
  let body: ReactNode
  if (settings.isPending) body = <Skeleton className="h-40 w-full" />
  else if (!settings.data) body = <FailedState bare title="Settings not loaded" error={settings.error} onRetry={() => void settings.refetch()} />
  else {
    const byPurpose = new Map(settings.data.map((s) => [s.purpose, s] as const))
    body = (
      <ul className="space-y-1" data-testid="what-counts">
        {PURPOSE_ORDER.map((p) => {
          const s: PurposeSetting | undefined = byPurpose.get(p)
          const Icon = PURPOSE_ICON[p]
          return (
            <li key={p} className="flex min-h-8 flex-wrap items-center gap-x-2.5 text-small">
              <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              {/* The state moves under the purpose when both do not fit (a phone at 200 % text): the purpose's basis is its own width. */}
              <span className="min-w-0 flex-auto break-words">{PURPOSES[p].label}</span>
              {s?.owed ? (
                <span className="text-label text-muted-foreground">Owed, not counted</span>
              ) : s?.counts_toward_balance ? (
                <span className="text-label font-semibold text-status-paid">Counts</span>
              ) : (
                <span className="text-label text-muted-foreground">Not counted</span>
              )}
            </li>
          )
        })}
      </ul>
    )
  }
  return (
    <Section title="What counts in Balance" action={action}>
      {body}
    </Section>
  )
}

/**
 * /accounts (spec v2 6.1, slice S4): the day-to-day Balance per currency, Savings and emergency fund and Owed as server
 * totals; then one card per purpose that has accounts (spec 4.1 order), each with whether it counts and its server
 * total per currency, and a row per account with its bank, the bank's type, your purpose change, a 30-day spark, the
 * balance and both clocks. Beside them the banks (freshness and consent) and what counts in Balance.
 *
 * Everything here is bank data. Without connections:read the page says so (BankReadGate): the outlook then lists no
 * account, and an empty total would read as "No account".
 */
export function AccountsPage() {
  return (
    <BankReadGate title="Accounts" description={`Grouped by what each account is for. ${NOT_SPENDABLE}`} hidden="Accounts, balances and totals are not shown.">
      <Accounts />
    </BankReadGate>
  )
}

function Accounts() {
  const me = useMe()
  const grants = me.data?.grants
  const canOutlook = holds(grants, 'commitments:read')
  const canWrite = holds(grants, 'connections:write')
  const list = useBankAccounts()
  const outlook = useOutlook(undefined, undefined, undefined, canOutlook && !!me.data)
  const settings = usePurposeSettings()
  const connections = useConnections()
  const [showGone, setShowGone] = useState(false)
  const reporting = me.data?.reporting?.currency
  const items = list.data ?? []
  const gone = goneCount(items)
  const bank = useApplicationOff()
  const groups = accountGroups(items, canOutlook ? outlook.data : undefined, settings.data, { showGone, reporting })

  let main: ReactNode
  if (list.isPending) {
    main = (
      <div role="status" className="space-y-4">
        <span className="sr-only">Loading accounts…</span>
        <Skeleton className="h-48 w-full rounded-card" />
        <Skeleton className="h-48 w-full rounded-card" />
      </div>
    )
  } else if (!list.data) {
    main = <FailedState title="Accounts not loaded" error={list.error} onRetry={() => void list.refetch()} />
  } else if (items.length === 0) {
    main = (
      <EmptyState id="no-accounts" level={2} title="No accounts imported yet">
        Accounts appear after a bank is connected and fetched.{' '}
        <Link to="/connections" className="underline underline-offset-4">
          Go to bank connections
        </Link>
        .
      </EmptyState>
    )
  } else {
    main = (
      <div className="space-y-4">
        {groups.map((g) => (
          <GroupCard key={g.purpose} g={g} outlook={canOutlook ? outlook.data : undefined} bank={bank} />
        ))}
        {list.hasNextPage && !list.isFetchNextPageError && (
          <p role="status" className="text-sm text-muted-foreground">
            Loading more accounts…
          </p>
        )}
        {list.isFetchNextPageError && (
          <div role="alert" className="space-y-2 text-sm">
            <p>Could not load the rest of the accounts. The ones above are unchanged, but others may exist.</p>
            <Button variant="outline" size="sm" onClick={() => void list.fetchNextPage()}>
              Try again
            </Button>
          </div>
        )}
        {gone > 0 && (
          <Button variant="ghost" size="sm" aria-pressed={showGone} onClick={() => setShowGone((v) => !v)}>
            {showGone ? 'Hide accounts no longer reported' : `Show accounts no longer reported (${gone})`}
          </Button>
        )}
      </div>
    )
  }

  return (
    <div>
      <PageHeader title="Accounts" description={`Grouped by what each account is for. ${NOT_SPENDABLE}`} />
      <div className="space-y-4">
        {canOutlook && <Tiles query={outlook} reporting={reporting} />}
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0">{main}</div>
          <div className="space-y-4">
            <BanksCard connections={connections} canWrite={canWrite} />
            <CountsCard settings={settings} />
          </div>
        </div>
      </div>
    </div>
  )
}

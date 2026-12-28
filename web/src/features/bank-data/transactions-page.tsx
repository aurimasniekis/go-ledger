import { useCallback, useEffect, Fragment, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Popover } from 'radix-ui'
import { ArrowDown, ArrowDownUp, ArrowLeft, ArrowUp, CalendarDays, ChevronDown, Search, SlidersHorizontal, X } from 'lucide-react'
import { PopoverContent, PopoverRoot } from '@/components/menu-roots'
import { hintText } from '@/lib/format'
import { useGhost } from '@/lib/ghost'
import { Button } from '@/components/ui/button'
import { DateInput } from '@/components/ui/date-input'
import { Input, Select } from '@/components/ui/input'
import { Card } from '@/components/card'
import { Field } from '@/components/field'
import { DateText, InstantText } from '@/components/formatted'
import { Money } from '@/components/money'
import { PageHeader } from '@/components/page-header'
import { Sheet, SheetContent } from '@/components/sheet'
import { EmptyState } from '@/components/state-panels'
import { QueryState, Unread } from '@/components/query-state'
import { StatusBadge } from '@/components/status-badge'
import { useToastPlacement } from '@/components/toast'
import { apiFetch, isGone } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { DESKTOP, useMediaQuery } from '@/lib/media'
import { cn } from '@/lib/utils'
import { useAllDefinitions } from '@/features/organisation/api'
import { bankDataKey, txParams, useBankAccounts, useTransactions, type TxGrants } from './api'
import { accountTitle } from './accounts-page'
import { purposeOf } from './accounts-model'
import { useApplicationOff, type OffReason } from '@/features/banking/application-off'
import { shownFreshness } from '@/features/banking/diagnosis'
import { accountBankDate } from '@/components/shell/freshness-pill'
import { readFreshness } from '@/lib/freshness'
import { useReportingZone } from '@/lib/reporting-zone'
import type { FreshnessState } from '@/features/banking/types'
import { fetchOf, SEVERITY } from '@/features/home/home-model'
import { FreshnessBadge } from './freshness'
import { PURPOSE_ORDER, purposeLabel } from './purposes'
import { MatchingChip, TransactionPanel, bookingLabel } from './transaction-panel'
import { useMerchant } from '@/features/merchants/api'
import { withoutPill, activePill, byDay, dayHeading, orderWords, payee, payeeInitials, refinements, visiblePills } from './transactions-model'
import { merchantFilter } from './merchant-filter'
import { withoutRefusedIds } from './address-ids'
import type { BankAccountEntry, BankTransaction, TransactionCounts, TxSearch } from './types'

export { TEXT_HIDDEN, MATCH_HIDDEN, bookingLabel, matchStateLabel } from './transaction-panel'

/** GET /transactions/counts (ADR-0099), with the account, dates, direction, category and text applied, never the pill's own filter. */
function useCounts(s: TxSearch, can: TxGrants, enabled: boolean) {
  const rest = withoutPill(s)
  delete rest.order
  const params = txParams(rest, can)
  return useQuery({
    queryKey: [...bankDataKey, 'transactions', 'counts', params],
    enabled,
    queryFn: ({ signal }) => {
      const q = new URLSearchParams()
      for (const [k, v] of Object.entries(params)) if (typeof v === 'string' && v) q.set(k, v)
      return apiFetch<TransactionCounts>('/api/v1/transactions/counts' + (q.size ? '?' + q.toString() : ''), { signal })
    },
  })
}

interface Read {
  account: BankAccountEntry
  state: FreshnessState
  /** The bank's own date for the balance, when the fetch reads fresh but that date is old (as on Accounts). */
  oldDate?: string
}

/** One list per bank connection, in the order the banks first appear. */
function byBank(reads: Read[]): Read[][] {
  const banks = new Map<string, Read[]>()
  for (const r of reads) banks.set(r.account.connection_id, [...(banks.get(r.account.connection_id) ?? []), r])
  return [...banks.values()]
}

/**
 * One bank in the summary. One account is named; several are counted, out of the bank's `total` when some of those are
 * fresh (`total` is unknown while not all accounts are loaded), with each state they are in once, worst first, and
 * the oldest last success. An account the bank no longer reports keeps its old state: it speaks for the bank only when
 * no reported account is in the entry.
 */
function BankEntry({ entries, total, first, why }: { entries: Read[]; total?: number; first: boolean; why: OffReason }) {
  const one = entries.length === 1 ? entries[0]!.account : undefined
  const reported = entries.filter((r) => !r.account.no_longer_reported)
  const speaking = reported.length > 0 ? reported : entries
  const gone = entries.length - reported.length
  const rank = (s: FreshnessState) => SEVERITY.indexOf(fetchOf(s))
  const oldDates = speaking.map((r) => r.oldDate).filter((d): d is string => !!d).sort()
  const states = [...new Set(speaking.map((r) => r.state))].sort((a, b) => rank(a) - rank(b)).filter((s, _, all) => s !== 'fresh' || (all.length === 1 && oldDates.length === 0))
  const times = speaking.map((r) => r.account.freshness.last_success_at)
  const fetched = times.filter((t): t is string => !!t).sort((a, b) => Date.parse(a) - Date.parse(b))
  const never = times.length - fetched.length
  const institution = entries[0]!.account.institution.name
  const count = total !== undefined && entries.length < total ? `${entries.length} of ${total}` : String(entries.length)
  return (
    <li className="inline">
      {!first && '; '}
      <span className="font-semibold">{one ? `${accountTitle(one)} (${institution})` : `${institution}, ${count} accounts`}</span>{' '}
      {states.map((s) => (
        <Fragment key={s}>
          <FreshnessBadge state={s} why={why} />{' '}
        </Fragment>
      ))}
      {oldDates.length > 0 && (
        <>
          <StatusBadge status="stale" label="Old bank date" />{' '}
          <span className="text-muted-foreground">
            · {new Set(oldDates).size > 1 ? 'oldest bank date ' : 'bank date '}
            <span className="whitespace-nowrap">
              <DateText value={oldDates[0]!} />
            </span>{' '}
          </span>
        </>
      )}
      {gone > 0 && (
        <>
          <StatusBadge status="stale" label={(one || gone === entries.length ? '' : gone + ' ') + 'No longer reported by the bank'} />{' '}
        </>
      )}
      <span className="text-muted-foreground">
        {fetched.length === 0 ? (
          '· last success never'
        ) : (
          <>
            · {never > 0 && `${never} never fetched · `}
            {never > 0 || new Set(fetched).size > 1 ? 'oldest last success ' : 'last success '}
            <InstantText value={fetched[0]!} wrap />
          </>
        )}
      </span>
    </li>
  )
}

/**
 * Accounts in scope that are not fresh, named on one line, so a stale list is never mistaken for a current one. What it
 * means is behind "Details", so the banner stays one line on a laptop and two on a phone.
 */
function FreshnessSummary({ accounts, scope, complete }: { accounts: BankAccountEntry[]; scope?: string; complete: boolean }) {
  const [open, setOpen] = useState(false)
  const why = useId()
  const bank = useApplicationOff()
  const zone = useReportingZone()
  const inScope = scope ? accounts.filter((a) => a.id === scope) : accounts
  const read = inScope.map((account) => {
    const state = shownFreshness(account.freshness, account.freshness.last_error?.kind, bank.of(account.connection_id))
    const date = accountBankDate(account)
    const old = state === 'fresh' && readFreshness(account.freshness.last_success_at ?? undefined, date, zone) === 'old-bank-date'
    return { account, state, oldDate: old ? date : undefined }
  })
  const notFresh = read.filter((r) => r.state !== 'fresh' || r.oldDate !== undefined || r.account.no_longer_reported)
  if (inScope.length === 0 || notFresh.length === 0) return null
  return (
    <div role="region" aria-label="Data freshness" data-testid="freshness-summary" className="rounded-xl border border-status-stale/40 bg-status-stale-bg px-3 py-1 text-small">
      {/* Inline flow: the accounts, then Details, wrap as one sentence (one line on a laptop, two on a phone). */}
      <ul className="inline">
        {byBank(notFresh).map((entries, i) => (
          <BankEntry
            key={entries[0]!.account.connection_id}
            entries={entries}
            total={complete ? inScope.filter((a) => a.connection_id === entries[0]!.account.connection_id).length : undefined}
            first={i === 0}
            why={bank.reason(entries[0]!.account.connection_id)}
          />
        ))}
      </ul>{' '}
      <button
        type="button"
        aria-expanded={open}
        aria-controls={why}
        onClick={() => setOpen(!open)}
        className="ml-1 inline-flex min-h-11 items-center gap-1 rounded-sm align-middle font-medium whitespace-nowrap text-link underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-lg:-my-3 lg:-my-1 lg:min-h-7"
      >
        <ChevronDown aria-hidden className={cn('size-3.5 motion-safe:transition-transform', open && 'rotate-180')} />
        Details<span className="sr-only"> about data freshness</span>
      </button>
      <p id={why} hidden={!open} className="pb-1 text-muted-foreground">
        {notFresh.length} of {inScope.length} account{inScope.length === 1 ? '' : 's'} may be out of date: transactions are only as current as their account's last successful import.
        {!complete && !scope && ' More accounts have not loaded yet; others may be out of date too.'}
      </p>
    </div>
  )
}

/** Accounts grouped by purpose for the Account filter (spec v2 6.3), in the purpose order of the Accounts screen. */
function AccountOptions({ accounts, selected }: { accounts: BankAccountEntry[]; selected?: string }) {
  return (
    <>
      <option value="">All accounts</option>
      {/* A filter the list applies must show: an account not (yet) loaded, or unknown, still names itself. */}
      {selected && !accounts.some((a) => a.id === selected) && <option value={selected}>Account {selected} (not loaded)</option>}
      {PURPOSE_ORDER.map((p) => {
        const group = accounts.filter((a) => purposeOf(a) === p)
        if (group.length === 0) return null
        return (
          <optgroup key={p} label={purposeLabel(p)}>
            {group.map((a) => (
              <option key={a.id} value={a.id}>
                {accountTitle(a)}
                {hintText(a.identifier_hint, ' ·· ')}
              </option>
            ))}
          </optgroup>
        )
      })}
    </>
  )
}

const PILLISH =
  'h-11 w-auto min-w-0 rounded-full border-border bg-surface pr-8 pl-3.5 text-small font-medium lg:h-9 max-lg:h-11 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'

/** The merchant filter's state (merchant_id in the address). A merchant that is gone (404) is not a failure to retry. */
interface MerchantFilter {
  label: string | undefined
  name: string
  notFound: boolean
  failed: boolean
  retry: () => void
}
function useMerchantFilter(id: string | undefined): MerchantFilter {
  const m = useMerchant(id ?? '', !!id)
  const notFound = isGone(m.error)
  const failed = m.isError && !notFound
  const label = m.data?.display_name
  return { label, name: label ?? (notFound ? 'not found' : failed ? 'could not be loaded' : 'loading…'), notFound, failed, retry: () => void m.refetch() }
}

/** Keyboard focus after a filter is removed: the first filter control (the Account select on a laptop, the Filters button on a phone). The removed control would otherwise take focus to the body. */
function focusFilterStart() {
  document.querySelector<HTMLElement>('[data-filter-start]')?.focus()
}

/** The merchant filter: named, and removable on its own. Its remove control keeps its name and a gap before it (the focus ring). */
function MerchantChip({ mf, onClear }: { mf: MerchantFilter; onClear: () => void }) {
  return (
    <div role="group" aria-label="Merchant filter" data-testid="merchant-filter" className="mb-3 flex max-w-full flex-wrap items-center gap-2">
      <span data-chip className="inline-flex max-w-full min-h-11 flex-wrap items-center gap-x-2 rounded-chip border border-border bg-surface py-0.5 pr-1.5 pl-3 text-small font-medium max-lg:py-0 lg:min-h-9">
        <span className="shrink-0 text-muted-foreground">Merchant:</span>
        <span className="min-w-0 [overflow-wrap:break-word]">{mf.name}</span>
        <button
          type="button"
          aria-label={mf.label ? 'Remove the merchant filter: ' + mf.label : 'Remove the merchant filter'}
          onClick={onClear}
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-full hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ml-auto max-lg:-my-px lg:size-7"
        >
          <X aria-hidden className="size-4" />
        </button>
      </span>
      {mf.failed && (
        <Button variant="outline" size="sm" className="h-9" onClick={mf.retry}>
          Try again
        </Button>
      )}
    </div>
  )
}

function datesText(s: TxSearch): string {
  if (s.from && s.to) return s.from + ' – ' + s.to
  if (s.from) return 'From ' + s.from
  if (s.to) return 'Through ' + s.to
  return 'Any dates'
}

/** From and To as YYYY-MM-DD (as every date in Ledger): whole, real dates only; a half-typed date is not applied and says so. */
function DateFields({ s, set, inline, resetKey }: { s: TxSearch; set: (n: TxSearch) => void; inline?: boolean; resetKey: number | string }) {
  const [unusable, setUnusable] = useState<{ from?: boolean; to?: boolean }>({})
  const order = s.from && s.to && s.from > s.to ? 'The start date is after the end date, so nothing can match.' : undefined
  const field = (key: 'from' | 'to', label: string) => (
    <Field
      label={label}
      name={'tx-' + key + (inline ? '-i' : '')}
      className={inline ? 'w-full' : 'w-full sm:w-44'}
      error={unusable[key] ? 'Not applied: write the date as YYYY-MM-DD.' : key === 'to' ? order : undefined}
    >
      {(p) => (
        <DateInput
          {...p}
          value={s[key] ?? ''}
          resetKey={resetKey}
          pickerLabel={'Choose the ' + label.toLowerCase()}
          onEntry={(usable) => setUnusable((u) => (!!u[key] === !usable ? u : { ...u, [key]: !usable }))}
          onChange={(v) => set({ ...s, [key]: v || undefined })}
        />
      )}
    </Field>
  )
  return (
    <div className="flex flex-wrap gap-3">
      {field('from', 'From date')}
      {field('to', 'To date')}
    </div>
  )
}

function CategorySelect({ s, set, className, id }: { s: TxSearch; set: (n: TxSearch) => void; className?: string; id?: string }) {
  const cats = useAllDefinitions('category')
  return (
    <Select id={id} aria-label={id ? undefined : 'Category'} className={className} value={s.category ?? ''} onChange={(e) => set({ ...s, category: e.target.value || undefined })}>
      <option value="">Any category</option>
      {cats.items.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </Select>
  )
}

function SearchBox({ s, set, className }: { s: TxSearch; set: (n: TxSearch) => void; className?: string }) {
  const [text, setText] = useState(s.q ?? '')
  // The address is the truth: a Clear or a back step replaces what is typed.
  const [seen, setSeen] = useState(s.q)
  if (seen !== s.q) {
    setSeen(s.q)
    setText(s.q ?? '')
  }
  return (
    <form
      role="search"
      className={cn('relative', className)}
      onSubmit={(e) => {
        e.preventDefault()
        set({ ...s, q: text.trim() || undefined })
      }}
    >
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input aria-label="Payee or bank text" placeholder="Payee or bank text" value={text} onChange={(e) => setText(e.target.value)} className="rounded-full pl-9" />
    </form>
  )
}

/** The desktop filter bar (spec v2 6.3): Account, Dates, [Category], Direction, Reporting, [search], Clear. The count sits on the pills' row, so Clear never moves it. */
function FilterBar({ s, set, accounts, features, clear, clears }: { s: TxSearch; set: (n: TxSearch) => void; accounts: BankAccountEntry[]; features: TxGrants; clear: (() => void) | null; clears: number }) {
  // Any dates drops what is typed in the date fields, as Clear does: a field may already show an empty value, so only a new key shows it again.
  const [anyDates, setAnyDates] = useState(0)
  return (
    <div role="group" aria-label="Filter transactions" className="mb-4 flex flex-wrap items-center gap-2">
      <Select aria-label="Account" data-filter-start className={PILLISH + ' max-w-56'} value={s.account ?? ''} onChange={(e) => set({ ...s, account: e.target.value || undefined })}>
        <AccountOptions accounts={accounts} selected={s.account} />
      </Select>
      <PopoverRoot>
        <Popover.Trigger className="inline-flex h-11 items-center gap-1.5 rounded-full border border-border bg-surface px-3.5 text-small font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:h-9">
          <CalendarDays aria-hidden className="size-4 text-muted-foreground" />
          <span className="sr-only">Dates: </span>
          {datesText(s)}
          <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
        </Popover.Trigger>
        <Popover.Portal>
          <PopoverContent aria-label="Dates" align="start" className="w-[22rem] space-y-3">
            <p className="text-small font-semibold">Dates</p>
            <p className="text-label text-muted-foreground">The date that places a transaction: booking date, else value date, else transaction date.</p>
            <DateFields s={s} set={set} inline resetKey={clears + '.' + anyDates} />
            {(s.from || s.to) && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setAnyDates((c) => c + 1)
                  set({ ...s, from: undefined, to: undefined })
                }}
              >
                Any dates
              </Button>
            )}
          </PopoverContent>
        </Popover.Portal>
      </PopoverRoot>
      {features.category && <CategorySelect s={s} set={set} className={PILLISH} />}
      <Select aria-label="Direction" className={PILLISH} value={s.direction ?? ''} onChange={(e) => set({ ...s, direction: (e.target.value || undefined) as TxSearch['direction'] })}>
        <option value="">In and out</option>
        <option value="in">In</option>
        <option value="out">Out</option>
      </Select>
      <Select aria-label="Reporting" className={PILLISH} value={s.reported ?? ''} onChange={(e) => set({ ...s, reported: (e.target.value || undefined) as TxSearch['reported'] })}>
        <option value="">Any reporting state</option>
        <option value="yes">Still reported</option>
        <option value="no">No longer reported</option>
      </Select>
      {features.search && <SearchBox s={s} set={set} className="w-64" />}
      {clear && (
        <Button variant="ghost" size="sm" className="font-semibold text-link" onClick={() => { focusFilterStart(); clear() }}>
          Clear
        </Button>
      )}
    </div>
  )
}

/** The phone's Filters button and bottom sheet with the same filters as fields. */
function PhoneFilters({ s, set, accounts, features, clear, clears, merchant, onClearMerchant }: { s: TxSearch; set: (n: TxSearch) => void; accounts: BankAccountEntry[]; features: TxGrants; clear: (() => void) | null; clears: number; merchant?: MerchantFilter; onClearMerchant: () => void }) {
  const [open, setOpen] = useState(false)
  const n = refinements(s, features)
  const catId = useId()
  // Where focus goes when a control it removes is used: the sheet's own button, which stays (the sheet is modal)
  const showRef = useRef<HTMLButtonElement>(null)
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <Button variant="outline" data-filter-start className="h-11 shrink-0 rounded-full" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <SlidersHorizontal aria-hidden className="size-4" />
        Filters{n > 0 && <span className="tabular-nums"> · {n}</span>}
      </Button>
      <SheetContent title="Filters" description="Narrow the list. Every filter is kept in the address.">
        <div className="space-y-4">
          {merchant && (
            <div data-testid="sheet-merchant" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border px-3 py-2 text-small">
              <span>
                <span className="text-muted-foreground">Merchant: </span>
                <span className="font-semibold">{merchant.name}</span>
              </span>
              <Button
                variant="outline"
                size="sm"
                aria-label={merchant.label ? 'Remove the merchant filter: ' + merchant.label : 'Remove the merchant filter'}
                onClick={() => {
                  showRef.current?.focus()
                  onClearMerchant()
                }}
              >
                Remove
              </Button>
            </div>
          )}
          {features.search && <SearchBox s={s} set={set} />}
          <Field label="Account" name="tx-account">
            {(p) => (
              <Select {...p} value={s.account ?? ''} onChange={(e) => set({ ...s, account: e.target.value || undefined })}>
                <AccountOptions accounts={accounts} selected={s.account} />
              </Select>
            )}
          </Field>
          <DateFields s={s} set={set} resetKey={clears} />
          {features.category && (
            <div className="space-y-1">
              <label htmlFor={catId} className="text-sm font-medium">
                Category
              </label>
              <CategorySelect s={s} set={set} id={catId} />
            </div>
          )}
          <Field label="Direction" name="tx-direction">
            {(p) => (
              <Select {...p} value={s.direction ?? ''} onChange={(e) => set({ ...s, direction: (e.target.value || undefined) as TxSearch['direction'] })}>
                <option value="">In and out</option>
                <option value="in">In</option>
                <option value="out">Out</option>
              </Select>
            )}
          </Field>
          <Field label="Reporting" name="tx-reported">
            {(p) => (
              <Select {...p} value={s.reported ?? ''} onChange={(e) => set({ ...s, reported: (e.target.value || undefined) as TxSearch['reported'] })}>
                <option value="">Any reporting state</option>
                <option value="yes">Still reported</option>
                <option value="no">No longer reported</option>
              </Select>
            )}
          </Field>
          <Field label="Order" name="tx-order">
            {(p) => (
              <Select {...p} value={s.order ?? ''} onChange={(e) => set({ ...s, order: (e.target.value || undefined) as TxSearch['order'] })}>
                <option value="">Newest first</option>
                <option value="oldest">Oldest first</option>
                <option value="amount_desc">Amount: high to low</option>
                <option value="amount_asc">Amount: low to high</option>
              </Select>
            )}
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button ref={showRef} onClick={() => setOpen(false)}>Show transactions</Button>
            {clear && (
              <Button
                variant="outline"
                onClick={() => {
                  showRef.current?.focus()
                  clear()
                }}
              >
                Clear filters
              </Button>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}

/** The status pills with the server's counts (spec v2 6.3); one row that scrolls sideways on a phone, never shrinking. */
function Pills({ s, set, canMatch, counts, lead, trail }: { s: TxSearch; set: (n: TxSearch) => void; canMatch: boolean; counts?: TransactionCounts; lead?: ReactNode; trail?: ReactNode }) {
  const on = activePill(s)
  return (
    <div className="-mx-4 mb-3 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] lg:mx-0 lg:flex-wrap lg:px-0">
      {lead && <div className="shrink-0">{lead}</div>}
      <div role="group" aria-label="Show" className="flex shrink-0 gap-2 lg:flex-wrap">
      {visiblePills(canMatch).map((p) => {
        const pressed = on === p.key
        const n = counts ? p.count(counts) : null
        return (
          <button
            key={p.key}
            type="button"
            aria-pressed={pressed}
            data-pill={p.key}
            onClick={() => set(p.apply(s))}
            className={cn(
              'inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-small font-semibold whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:h-9',
              pressed ? 'border-transparent bg-primary text-primary-foreground' : 'border-border bg-surface text-foreground hover:bg-muted',
            )}
          >
            {p.label}
            {n !== null && (
              <>
                {' '}
                <span className="tabular-nums">{n}</span>
              </>
            )}
          </button>
        )
      })}
      </div>
      {trail}
    </div>
  )
}

const TH = 'px-3 py-2.5 text-label font-semibold tracking-wider text-muted-foreground uppercase'

function SortHeader({ label, dir, onClick, className, style }: { label: string; dir: 'ascending' | 'descending' | 'none'; onClick: () => void; className?: string; style?: CSSProperties }) {
  const Icon = dir === 'ascending' ? ArrowUp : dir === 'descending' ? ArrowDown : ArrowDownUp
  return (
    <th scope="col" aria-sort={dir} className={cn(TH, className)} style={style}>
      <button type="button" onClick={onClick} className="-mx-1 inline-flex items-center gap-1 rounded-sm px-1 uppercase hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        {label}
        <Icon aria-hidden className="size-3.5" />
      </button>
    </th>
  )
}

/** The category cell (S5-API): the effective category's name; who set it is in the DetailPanel. */
function CategoryCell({ t }: { t: BankTransaction }) {
  if (t.category_redacted) return <span className="text-label text-muted-foreground">Hidden</span>
  if (!t.category) return <span className="text-muted-foreground">—</span>
  return <span className="block truncate">{t.category.name}</span>
}

interface ListProps {
  items: BankTransaction[]
  accounts: Map<string, BankAccountEntry>
  selected?: string
  search: TxSearch
  select: (id: string) => void
  open: (id: string) => void
}

/**
 * The desktop table (spec v2 6.3): 52 px rows; clicking a row selects it (secondary tint, 3 px primary bar,
 * aria-selected) and fills the DetailPanel; ↑/↓ move the selection, Home/End jump, Enter opens the panel. One row is
 * in the tab order (the selected one, else the first).
 *
 * The columns follow the list's own width (container queries on the list column), so the payee keeps 200 px or more
 * beside the open panel: below 40rem the matching chip moves into the payee cell's second line, and Account and
 * Category get their own columns only from 56rem (the account is named under the payee until then). Below 28rem (large
 * text beside the rail and the panel) each row stacks as on a phone: date, payee, amount, all wrapping, so no amount is
 * cut; the sort buttons stay above the rows.
 */
function TxTable({ items, accounts, selected, search, select, open, setOrder, tbody }: ListProps & { setOrder: (o: TxSearch['order']) => void; tbody: React.RefObject<HTMLTableSectionElement | null> }) {
  const hasCategory = items.some((t) => t.category !== undefined && !t.category_redacted)
  // The amount column holds the longest amount whole: it widens past w-28 only for a figure longer than "−2 318.45".
  // Ghost mode: every amount is the same dots, so the column must not follow the figures behind them.
  const longest = useGhost() ? 0 : Math.max(...items.map((t) => signedLength(t.amount.amount)))
  const amountWidth = longest > 9 ? { width: longest * 0.5 + 3.75 + 'rem' } : undefined
  const tabbable = selected && items.some((t) => t.id === selected) ? selected : items[0]?.id
  const dateDir = search.order === 'oldest' ? 'ascending' : !search.order ? 'descending' : 'none'
  const amountDir = search.order === 'amount_asc' ? 'ascending' : search.order === 'amount_desc' ? 'descending' : 'none'
  const move = (e: KeyboardEvent<HTMLTableRowElement>, i: number) => {
    const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : null
    if (to !== null) {
      e.preventDefault()
      const t = items[Math.max(0, Math.min(items.length - 1, to))]
      if (!t) return
      select(t.id)
      tbody.current?.querySelector<HTMLElement>('tr[data-transaction-id="' + t.id + '"]')?.focus()
    } else if (e.key === 'Enter' && e.target === e.currentTarget) {
      e.preventDefault()
      open(items[i]!.id)
    }
  }
  return (
    <Card className="overflow-hidden">
      <table className="w-full table-fixed text-left text-small @max-[28rem]:block">
        <caption className="sr-only">Bank transactions, {orderWords(search)}. Select a row to see its details beside the list.</caption>
        <thead className="border-b border-border @max-[28rem]:block">
          <tr className="@max-[28rem]:flex @max-[28rem]:flex-wrap @max-[28rem]:justify-between">
            <SortHeader label="Date" dir={dateDir} onClick={() => setOrder(search.order === undefined ? 'oldest' : undefined)} className="w-[6.5rem] pr-2 pl-4 @max-[28rem]:w-auto" />
            <th scope="col" className={cn(TH, '@max-[28rem]:sr-only')}>
              Payee and bank text
            </th>
            <th scope="col" className={cn(TH, 'hidden w-36 @min-[56rem]:table-cell')}>
              Account
            </th>
            {hasCategory && (
              <th scope="col" className={cn(TH, 'hidden w-28 @min-[56rem]:table-cell')}>
                Category
              </th>
            )}
            <th scope="col" className={cn(TH, 'hidden w-48 @min-[40rem]:table-cell')}>
              Matching
            </th>
            <SortHeader label="Amount" dir={amountDir} onClick={() => setOrder(search.order === 'amount_desc' ? 'amount_asc' : 'amount_desc')} className="w-28 pr-4 text-right @max-[28rem]:!w-auto [&>button]:ml-auto [&>button]:flex" style={amountWidth} />
          </tr>
        </thead>
        <tbody ref={tbody} className="divide-y divide-border @max-[28rem]:block">
          {items.map((t, i) => {
            const on = t.id === selected
            const account = accounts.get(t.account_id)
            const name = payee(t)
            return (
              <tr
                key={t.id}
                tabIndex={t.id === tabbable ? 0 : -1}
                aria-selected={on}
                data-transaction-id={t.id}
                data-booking-status={t.booking_status}
                onClick={() => select(t.id)}
                onKeyDown={(e) => move(e, i)}
                className={cn(
                  // No outline-none here: it sets the outline style that outline-2 reads, so no ring would be drawn.
                  'h-13 cursor-pointer align-middle focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                  // The last row lies in the card's rounded corners: its ring follows them.
                  'last:rounded-b-[calc(var(--radius-card)-1px)]',
                  '@max-[28rem]:block @max-[28rem]:h-auto @max-[28rem]:py-1',
                  on ? SELECTED_ROW : 'hover:bg-muted/60',
                )}
              >
                <td className="py-2 pr-2 pl-4 whitespace-nowrap text-muted-foreground @max-[28rem]:block @max-[28rem]:py-1">
                  <DateText value={t.date} />
                </td>
                <td className="px-3 py-2 @max-[28rem]:block @max-[28rem]:px-4 @max-[28rem]:py-0">
                  <span className="flex min-w-0 items-center gap-3">
                    <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary text-label font-semibold text-secondary-foreground @max-[28rem]:hidden">
                      {payeeInitials(t)}
                    </span>
                    <span className="min-w-0">
                      <Link
                        to="/transactions/$id"
                        params={{ id: t.id }}
                        search={search}
                        replace
                        resetScroll={false}
                        tabIndex={-1}
                        data-payee
                        className={cn('block truncate font-semibold hover:underline @max-[28rem]:break-words @max-[28rem]:whitespace-normal', t.bank_text_redacted && 'font-medium text-muted-foreground')}
                      >
                        {name}
                      </Link>
                      <span className="flex min-w-0 items-center gap-2 @max-[28rem]:flex-col @max-[28rem]:items-start @max-[28rem]:gap-1">
                        {/* Below 40rem of list the matching chip leads the second line (its column is hidden). */}
                        <span className="flex max-w-full min-w-0 shrink-0 empty:hidden @min-[40rem]:hidden">
                          {/* Below 24rem of list (a 200 % text table beside the panel) the chip wraps inside the payee cell. */}
                          <MatchingChip t={t} compact className="max-w-full @max-[24rem]:whitespace-normal" />
                        </span>
                        <span className="min-w-0 truncate font-mono text-label text-muted-foreground @max-[28rem]:max-w-full @max-[28rem]:break-words @max-[28rem]:whitespace-normal">
                          {t.bank_text_redacted ? '' : t.counterparty && t.description ? t.description : ''}
                          <span className="@min-[56rem]:hidden">{account ? (t.counterparty && t.description && !t.bank_text_redacted ? ' · ' : '') + accountTitle(account) : ''}</span>
                        </span>
                      </span>
                    </span>
                  </span>
                </td>
                <td className="hidden truncate px-3 py-2 text-muted-foreground @min-[56rem]:table-cell">{account ? accountTitle(account) : 'Unknown account'}</td>
                {hasCategory && (
                  <td className="hidden px-3 py-2 @min-[56rem]:table-cell">
                    <CategoryCell t={t} />
                  </td>
                )}
                <td className="hidden px-3 py-2 @min-[40rem]:table-cell">
                  <span className="flex min-w-0">
                    <MatchingChip t={t} />
                  </span>
                </td>
                <td className="py-2 pr-4 pl-2 text-right @max-[28rem]:block @max-[28rem]:py-1 @max-[28rem]:pl-4 @max-[28rem]:text-left">
                  <Money amount={t.amount.amount} currency={t.amount.currency} signed direction wrapCode alignEnd className="block @min-[28rem]:whitespace-nowrap" />
                  {t.booking_status !== 'booked' && <span className="block text-label font-semibold text-status-stale">{bookingLabel(t)}</span>}
                  {!t.freshness.reported && <span className="block text-label text-muted-foreground">No longer reported</span>}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </Card>
  )
}

// The selected row's tint and 3 px bar: on the first cell in the table, on the whole row where it is stacked. With the
// keyboard focus the bar is 5 px, so that 3 px of it still show inside the 2 px ring.
const SELECTED_ROW = cn(
  'bg-secondary/60',
  '@min-[28rem]:[&>td:first-child]:shadow-[inset_3px_0_0_var(--color-primary)] @min-[28rem]:focus-visible:[&>td:first-child]:shadow-[inset_5px_0_0_var(--color-primary)]',
  '@max-[28rem]:shadow-[inset_3px_0_0_var(--color-primary)] @max-[28rem]:focus-visible:shadow-[inset_5px_0_0_var(--color-primary)]',
  // Forced colours drop the tint and the shadow, so the bar is a border there.
  '@min-[28rem]:forced-colors:[&>td:first-child]:border-l-4 @min-[28rem]:forced-colors:[&>td:first-child]:border-l-[Highlight]',
  '@max-[28rem]:forced-colors:border-l-4 @max-[28rem]:forced-colors:border-l-[Highlight]',
)

/** The characters of a signed amount's figure: the sign, the digits with their group separators, and the fraction. */
function signedLength(amount: string) {
  const [whole, fraction] = amount.trim().replace(/^[-+]/, '').split('.')
  return 1 + whole!.length + Math.floor((whole!.length - 1) / 3) + (fraction === undefined ? 0 : 1 + fraction.length)
}

/** The phone feed (spec v2 6.3): day headings, rows of avatar · payee · account (· Pending) · chips · signed amount; a tap opens the page. */
function TxFeed({ items, accounts, search, list, onOpen }: Pick<ListProps, 'items' | 'accounts' | 'search'> & { list: React.RefObject<HTMLDivElement | null>; onOpen: () => void }) {
  return (
    <Card className="overflow-hidden py-1" data-testid="tx-feed">
      <div ref={list}>
        {byDay(items).map((d) => (
          <section key={d.date} aria-label={dayHeading(d.date)}>
            <h2 className="px-4 pt-3 pb-1 text-label font-semibold tracking-wider text-muted-foreground">
              <time dateTime={d.date}>{dayHeading(d.date)}</time>
            </h2>
            <ul>
              {d.items.map((t) => {
                const account = accounts.get(t.account_id)
                return (
                  // A size container: when the row is narrower than 17rem (a phone at 200 % text), the row is one column
                  // without the initials, the amount moves under the payee, and the payee and account wrap instead of
                  // being cut (WCAG 1.4.4, 1.4.10).
                  <li key={t.id} data-transaction-id={t.id} className="@container">
                    <Link
                      to="/transactions/$id"
                      params={{ id: t.id }}
                      search={search}
                      onClick={onOpen}
                      className="grid min-h-14 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 px-4 py-2 hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:rounded-xl focus-visible:outline-ring @max-[17rem]:grid-cols-[minmax(0,1fr)]"
                    >
                      <span aria-hidden className="row-span-2 grid size-9 place-items-center self-center rounded-full bg-secondary text-label font-semibold text-secondary-foreground @max-[17rem]:hidden">
                        {payeeInitials(t)}
                      </span>
                      <span className="min-w-0">
                        <span data-payee className={cn('block truncate text-small font-semibold @max-[17rem]:whitespace-normal @max-[17rem]:break-words', t.bank_text_redacted && 'font-medium text-muted-foreground')}>{payee(t)}</span>
                        <span className="block truncate text-label text-muted-foreground @max-[17rem]:whitespace-normal @max-[17rem]:break-words">
                          {account ? accountTitle(account) : 'Unknown account'}
                          {t.booking_status !== 'booked' && (
                            <>
                              {' · '}
                              <span className="font-semibold text-status-stale">{bookingLabel(t)}</span>
                            </>
                          )}
                          {!t.freshness.reported && ' · No longer reported'}
                        </span>
                      </span>
                      <Money amount={t.amount.amount} currency={t.amount.currency} signed direction wrapCode className="row-span-2 self-center text-small @min-[17rem]:whitespace-nowrap @max-[17rem]:col-start-1 @max-[17rem]:row-span-1 @max-[17rem]:justify-self-start" />
                      <span className="col-start-2 flex min-w-0 pt-1 empty:hidden @max-[17rem]:col-start-1">
                        <MatchingChip t={t} compact />
                      </span>
                    </Link>
                  </li>
                )
              })}
            </ul>
          </section>
        ))}
      </div>
    </Card>
  )
}

/**
 * The list once loaded is shown as it is (the shell already says how fresh the bank data is); loading, a failed first
 * load and a failed refetch with data kept go through QueryState, which says so.
 */
function Listed<T>({ query, children }: { query: Parameters<typeof QueryState<T>>[0]['query']; children: (data: T) => ReactNode }) {
  if (query.data !== undefined && !query.isError) return <>{children(query.data)}</>
  return (
    <QueryState query={query} label="transactions">
      {children}
    </QueryState>
  )
}

/** /transactions/:id below lg: the panel's content as its own page, with the way back to the list and its filters. */
function PhoneDetail({ id, search, accounts, accountsUnknown }: { id: string; search: TxSearch; accounts: BankAccountEntry[]; accountsUnknown?: 'loading' | 'unreadable' }) {
  // A Toast at the bottom would cover "Your changes", the row it confirms: on this page it shows near the top, below the
  // back link, so the way back stays in reach while it is open.
  const back = useRef<HTMLAnchorElement>(null)
  useToastPlacement({ top: useCallback(() => below(back.current), []) })
  const me = useMe()
  return (
    <div className="space-y-4">
      <Link ref={back} to="/transactions" search={search} className="inline-flex min-h-11 items-center gap-1 rounded-sm text-small font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        <ArrowLeft aria-hidden className="size-4" />
        Transactions
      </Link>
      {/* The list, which says this on the desktop, is not drawn here. */}
      {me.isFetched && !me.data && <Unread query={me} label="your permissions" held="The category, merchant and transfer mark cannot be changed until they load." />}
      <Card className="p-4">
        <TransactionPanel id={id} accounts={accounts} accountsUnknown={accountsUnknown} level={1} />
      </Card>
    </div>
  )
}

/**
 * Where the toasts go (below lg) to stay under the element: its bottom edge in the page at the top of the scroll. Read
 * when a toast shows, after the shell above has loaded; the element only moves up as the page scrolls, so it stays clear.
 */
function below(el: HTMLElement | null): number {
  const r = el?.getBoundingClientRect()
  return r ? Math.max(0, Math.round(r.bottom + window.scrollY)) : 0
}

/**
 * Keeps the Toast off the DetailPanel on desktop: the toasts sit at the bottom right of the list column, just left of
 * the panel, so the change a Toast confirms (and its controls) stays in view beside it.
 */
function useToastBeside(aside: RefObject<HTMLElement | null>, on: boolean) {
  const [right, setRight] = useState<number | null>(null)
  useEffect(() => {
    const el = aside.current
    if (!on || !el) return
    const measure = () => setRight(Math.max(0, Math.round(window.innerWidth - el.getBoundingClientRect().left)))
    const frame = requestAnimationFrame(measure)
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    ro?.observe(el)
    window.addEventListener('resize', measure)
    return () => {
      cancelAnimationFrame(frame)
      ro?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [aside, on])
  useToastPlacement(on && right !== null ? { right } : null)
}

/**
 * /transactions and /transactions/:id (spec v2 6.3, ADR-0098): the imported bank transactions exactly as the banks
 * reported them. Desktop: pills, the filter bar, the table and the DetailPanel of the selected row (the address names it,
 * so /transactions/:id deep-links into the panel). Phone: pills, a Filters sheet and the day feed; /transactions/:id is
 * the panel's content as a page. Filters and order live in the address.
 */
export function TransactionsPage({ search: address, id }: { search: TxSearch; id?: string }) {
  // The page works from the address without the ids the server would refuse (account, category, merchant_id): nothing
  // below shows or sends them, and the address is corrected once (see the effect after setSearch).
  const search = useMemo(() => withoutRefusedIds(address), [address])
  const navigate = useNavigate()
  const desktop = useMediaQuery(DESKTOP)
  const me = useMe()
  const grants = me.data?.grants
  const canMatch = holds(grants, 'commitments:read')
  // The match filter needs commitments:read, the text search banking:read and the category filter organisation:read
  // (the server refuses them otherwise): one a session lacks is neither offered nor sent, even from the address.
  // The merchant filter needs merchants:read (which merchant a transaction is is merchant data).
  const features: TxGrants = { match: canMatch, search: holds(grants, 'banking:read'), category: holds(grants, 'organisation:read'), merchant: holds(grants, 'merchants:read') }
  const merchantId = merchantFilter(search, features)
  const mf = useMerchantFilter(merchantId)
  const accounts = useBankAccounts()
  const all = useMemo(() => accounts.data ?? [], [accounts.data])
  const accountsUnknown = accounts.data && !accounts.hasNextPage ? undefined : accounts.isError ? 'unreadable' : 'loading'
  const byId = useMemo(() => new Map(all.map((a) => [a.id, a])), [all])
  const list = useTransactions(search, features, !!me.data && (desktop || !id))
  const counts = useCounts(search, features, !!me.data && (desktop || !id))
  // Phone: opening a transaction saves the feed's scroll in the feed's own history entry, so the browser's Back (which
  // restores that entry) returns to the same place. The router resets the window to the top after this render, so the
  // position is applied on the next frame.
  const hasRows = list.data !== undefined
  useLayoutEffect(() => {
    if (desktop || id || !hasRows) return
    const state = window.history.state as { feedY?: unknown } | null
    const y = state?.feedY
    if (typeof y !== 'number') return
    // Forget the saved place once it is applied: this entry is revisited later (Back after leaving by the tab bar, a reload),
    // and the feed then starts where the browser puts it, not at a position it left long ago.
    const next = { ...state }
    delete next.feedY
    window.history.replaceState(next, '')
    requestAnimationFrame(() => window.scrollTo(0, y))
  }, [desktop, id, hasRows])
  const tbody = useRef<HTMLTableSectionElement>(null)
  const feed = useRef<HTMLDivElement>(null)
  const panelHeading = useRef<HTMLHeadingElement>(null)
  const aside = useRef<HTMLElement>(null)
  useToastBeside(aside, desktop)
  // Counts Clear presses, so a date field whose value is already empty still drops what was typed in it.
  const [clears, setClears] = useState(0)
  const setSearch = (n: TxSearch) => void navigate({ to: id ? '/transactions/$id' : '/transactions', params: id ? { id } : {}, search: n, replace: true })
  // The router keeps the raw value of a search param it merges (TanStack), so a refused id stays in the address: it is
  // taken out here, once, and the list, the counts and the chips never send or show it.
  useEffect(() => {
    if (search !== address) void navigate({ to: id ? '/transactions/$id' : '/transactions', params: id ? { id } : {}, search, replace: true })
  }, [address, search, id, navigate])
  const clearMerchant = () => {
    focusFilterStart()
    setSearch({ ...search, merchant_id: undefined })
  }
  // Selecting and closing change only the DetailPanel, so they keep the list's scroll position (resetScroll: false). The
  // router's default would scroll the page to the top on every selection.
  const select = (to: string) => void navigate({ to: '/transactions/$id', params: { id: to }, search, replace: true, resetScroll: false })
  const open = (to: string) => {
    select(to)
    // Focus moves into the panel without scrolling the list.
    requestAnimationFrame(() => panelHeading.current?.focus({ preventScroll: true }))
  }
  const close = () => {
    const was = id
    void navigate({ to: '/transactions', search, replace: true, resetScroll: false })
    requestAnimationFrame(() => tbody.current?.querySelector<HTMLElement>('tr[data-transaction-id="' + was + '"]')?.focus())
  }
  // Load more keeps focus: the button stays focusable (aria-disabled) while loading, and focus moves to the first new row.
  const focusFrom = useRef<number | null>(null)
  const loaded = list.data?.length ?? 0
  useEffect(() => {
    const from = focusFrom.current
    if (from === null || loaded <= from) return
    focusFrom.current = null
    const rows = desktop ? tbody.current?.querySelectorAll<HTMLElement>('tr') : feed.current?.querySelectorAll<HTMLElement>('li a')
    rows?.[from]?.focus()
  }, [loaded, desktop])
  // A deep link selects a row that may be further down: bring it into view once.
  const scrolled = useRef(false)
  useEffect(() => {
    if (scrolled.current || !id || !desktop || !list.data) return
    scrolled.current = true
    tbody.current?.querySelector('tr[data-transaction-id="' + id + '"]')?.scrollIntoView({ block: 'nearest' })
  }, [id, desktop, list.data])

  if (!desktop && id) return <PhoneDetail id={id} search={search} accounts={all} accountsUnknown={accountsUnknown} />

  // Count only what the list applies: a filter the session lacks the grant for is never sent (txParams), so it neither
  // counts in "Filters (n)" nor brings up Clear.
  const n = refinements(search, features)
  const pill = activePill(canMatch ? search : { ...search, match: undefined })
  const clear = n > 0 || pill !== 'all' || search.order ? () => {
    setClears((c) => c + 1)
    setSearch({})
  } : null
  const merchantGone = !!merchantId && mf.notFound
  const total = counts.data?.total
  const summary = list.data ? (total !== undefined ? list.data.length + ' of ' + total : list.data.length + ' loaded') + ' · ' + orderWords(search) : ''
  const selectedAccount = search.account ? byId.get(search.account) : undefined

  return (
    <>
      <PageHeader
        title="Transactions"
        description={selectedAccount ? 'Exactly as ' + accountTitle(selectedAccount) + ' reported them, in its own currency.' : 'Exactly as each bank reported them, in their own currency.'}
      />
      <Pills
        s={search}
        set={setSearch}
        canMatch={canMatch}
        counts={counts.data}
        lead={!desktop ? <PhoneFilters s={search} set={setSearch} accounts={all} features={features} clear={clear} clears={clears} merchant={merchantId ? mf : undefined} onClearMerchant={clearMerchant} /> : undefined}
        trail={
          desktop ? (
            <p className="ml-auto self-center text-small whitespace-nowrap text-muted-foreground" data-testid="tx-summary">
              {summary}
            </p>
          ) : undefined
        }
      />
      {merchantId && <MerchantChip mf={mf} onClear={clearMerchant} />}
      {desktop && <FilterBar s={search} set={setSearch} accounts={all} features={features} clear={clear} clears={clears} />}
      {accounts.isError && (
        <p role="alert" className="mb-3 text-small">
          Could not load {accounts.data ? 'every one of the' : 'the'} accounts, so {accounts.data ? 'some' : ''} account names and freshness may be missing below.
        </p>
      )}
      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start lg:gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="@container min-w-0 space-y-3">
          {/* Above the list it describes; the DetailPanel says its own account's freshness, so the panel starts level with the list. */}
          {accounts.data && <FreshnessSummary accounts={accounts.data} scope={search.account} complete={!accounts.hasNextPage} />}
          {/* Without /me no filter of the address can be applied (each needs a grant), so there is no list to show. */}
          {!me.data ? <Unread query={me} label="transactions" /> : <Listed query={list}>
            {(items) =>
              items.length === 0 ? (
                <Card className="p-2">
                  <EmptyState
                    id="no-transactions"
                    level={2}
                    title={merchantGone ? 'Merchant not found' : n || pill !== 'all' ? 'No transactions fit these filters' : 'No transactions imported yet'}
                    action={merchantGone ? <Button variant="outline" onClick={clearMerchant}>Show all transactions</Button> : undefined}
                  >
                    {merchantGone ? (
                      'This merchant no longer exists (it may have been merged or deleted). Remove the merchant filter to see every transaction.'
                    ) : n || pill !== 'all' ? (
                      'Clear a filter to see more. Nothing is hidden by Ledger beyond the filters above.'
                    ) : (
                      <>
                        Transactions appear after a bank is connected and an import has run.{' '}
                        <Link to="/connections" className="underline underline-offset-4">
                          Go to bank connections
                        </Link>
                        .
                      </>
                    )}
                  </EmptyState>
                </Card>
              ) : (
                <>
                  {desktop ? (
                    <TxTable items={items} accounts={byId} selected={id} search={search} select={select} open={open} setOrder={(o) => setSearch({ ...search, order: o })} tbody={tbody} />
                  ) : (
                    <TxFeed items={items} accounts={byId} search={search} list={feed} onOpen={() => window.history.replaceState({ ...window.history.state, feedY: window.scrollY }, '')} />
                  )}
                  <div className="flex flex-wrap items-center gap-3">
                    <p role="status" className="text-small text-muted-foreground">
                      {items.length} loaded{list.hasNextPage ? ', more available' : ', that is all of them'}
                    </p>
                    {list.hasNextPage && (
                      <Button
                        variant="outline"
                        className="h-auto min-h-9 whitespace-normal"
                        aria-disabled={list.isFetchingNextPage}
                        onClick={() => {
                          if (list.isFetchingNextPage) return
                          focusFrom.current = items.length
                          void list.fetchNextPage()
                        }}
                      >
                        {list.isFetchingNextPage ? 'Loading…' : 'Load more'}
                      </Button>
                    )}
                  </div>
                  {list.isFetchNextPageError && (
                    <p role="alert" className="text-small">
                      Could not load more transactions. The ones above are unchanged; try again.
                    </p>
                  )}
                </>
              )
            }
          </Listed>}
        </div>
        {desktop && (
          <aside
            ref={aside}
            aria-label="Transaction details"
            className="sticky top-4 max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-card"
            onKeyDown={(e) => {
              if (e.key === 'Escape' && id && !e.defaultPrevented) close()
            }}
          >
            <Card className="p-5">
              {id ? (
                <TransactionPanel key={id} id={id} placeholder={list.data?.find((t) => t.id === id)} accounts={all} accountsUnknown={accountsUnknown} onClose={close} headingRef={panelHeading} />
              ) : (
                <div className="space-y-2 py-6 text-center" data-testid="panel-empty">
                  <h2 className="text-heading font-semibold">No transaction selected</h2>
                  <p className="text-small text-muted-foreground">Select a row, or move with ↑ and ↓ and press Enter, to see what the bank reported and your changes beside the list.</p>
                </div>
              )}
            </Card>
          </aside>
        )}
      </div>
    </>
  )
}

import { useCallback, useEffect, Fragment, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Popover } from 'radix-ui'
import { ArrowLeft, CalendarDays, ChevronDown, Coins, Landmark, ListFilter, Search, Shapes, SlidersHorizontal, Store, Tag, X, type LucideIcon } from 'lucide-react'
import { PopoverContent, PopoverRoot } from '@/components/menu-roots'
import { formatCount, hintText, MONTH_NAMES } from '@/lib/format'
import { Button } from '@/components/ui/button'
import { DateInput } from '@/components/ui/date-input'
import { Input, Select } from '@/components/ui/input'
import { Card } from '@/components/card'
import { Field } from '@/components/field'
import { DateText, InstantText } from '@/components/formatted'
import { PageHeader } from '@/components/page-header'
import { Sheet, SheetContent } from '@/components/sheet'
import { EmptyState } from '@/components/state-panels'
import { QueryState, Unread } from '@/components/query-state'
import { StatusBadge } from '@/components/status-badge'
import { useToastPlacement } from '@/components/toast'
import { apiFetch, isGone } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { DESKTOP, useMediaQuery } from '@/lib/media'
import { cn } from '@/lib/utils'
import { useAllDefinitions, useLoadAll } from '@/features/organisation/api'
import type { Definition } from '@/features/organisation/types'
import { bankDataKey, txParams, useBankAccounts, useTransaction, useTransactions, type TxGrants } from './api'
import { accountTitle } from './accounts-page'
import { purposeOf } from './accounts-model'
import { useApplicationOff, type OffReason } from '@/features/banking/application-off'
import { shownFreshness } from '@/features/banking/diagnosis'
import { accountBankDate } from '@/components/shell/freshness-pill'
import { readFreshness } from '@/lib/freshness'
import { useReportingZone } from '@/lib/reporting-zone'
import type { FreshnessState } from '@/features/banking/types'
import { fetchOf, SEVERITY } from '@/features/home/home-model'
import { SortedNotice } from '@/features/assistant/list-notice'
import { useTransactionEdits, type TransactionEdits } from './edits'
import { FreshnessBadge } from './freshness'
import { PURPOSE_ORDER, purposeLabel } from './purposes'
import { TransactionPanel } from './transaction-panel'
import { useMerchant, useMerchants } from '@/features/merchants/api'
import { withoutPill, activePill, KIND_WORDS, orderWords, PILLS, refinements, visiblePills } from './transactions-model'
import { NO_CATEGORY, withoutRefusedIds } from './address-ids'
import { merchantFilter } from './merchant-filter'
import { TransactionEditor, type Editing } from './tx-editor'
import { TxFeed, TxTable } from './tx-table'
import type { BankAccountEntry, TransactionCounts, TxSearch } from './types'

export { TEXT_HIDDEN, MATCH_HIDDEN, bookingLabel, matchStateLabel } from './transaction-panel'

/** GET /transactions/counts (ADR-0099), with the account, dates, direction, category and text applied, never the state's own filter. */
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
function AccountOptions({ accounts, selected, any = 'All accounts' }: { accounts: BankAccountEntry[]; selected?: string; any?: string }) {
  return (
    <>
      <option value="">{any}</option>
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

/** A filter as a pill (mock 1a): its icon and word, or what it is set to; filled while it narrows the list. */
function PillSelect({ icon: Icon, label, on, className, ...rest }: { icon: LucideIcon; label: string; on: boolean } & ComponentProps<'select'>) {
  return (
    <span className={cn('relative inline-flex shrink-0', className)}>
      <Icon aria-hidden className={cn('pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2', on ? 'text-secondary-foreground' : 'text-muted-foreground')} />
      <Select aria-label={label} className={cn(PILL, 'max-w-52 pr-8 pl-9 [field-sizing:content]', on && PILL_ON)} {...rest} />
    </span>
  )
}
const PILL =
  'h-11 w-auto min-w-0 rounded-full border-border bg-surface text-small font-medium hover:bg-muted lg:h-9 max-lg:h-11 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
const PILL_ON = 'border-primary bg-secondary text-secondary-foreground hover:bg-secondary'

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

/** "December 2026" for one whole month, else the dates. */
function datesText(s: TxSearch): string {
  const m = s.from && s.to ? /^(\d{4})-(\d{2})-01$/.exec(s.from) : null
  if (m && s.to === m[1] + '-' + m[2] + '-' + new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate()) return MONTH_NAMES[Number(m[2]) - 1] + ' ' + m[1]
  if (s.from && s.to) return s.from + ' – ' + s.to
  if (s.from) return 'From ' + s.from
  if (s.to) return 'Through ' + s.to
  return 'Dates'
}

/** This month and the two before it, whole. */
function lastMonths(today: string): { name: string; from: string; to: string }[] {
  const [y, m] = today.split('-').map(Number) as [number, number]
  return [0, 1, 2].map((back) => {
    const first = new Date(Date.UTC(y, m - 1 - back, 1))
    const last = new Date(Date.UTC(y, m - back, 0))
    return { name: MONTH_NAMES[first.getUTCMonth()] + ' ' + first.getUTCFullYear(), from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) }
  })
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

/** The categories as options: a group's own ones under it, "Group: Category" being too long for a pill. */
function CategoryOptions({ items }: { items: Definition[] }) {
  const top = items.filter((c) => !c.parent_id || !items.some((p) => p.id === c.parent_id))
  return (
    <>
      <option value={NO_CATEGORY}>Without a category</option>
      {top.map((c) => {
        const under = items.filter((x) => x.parent_id === c.id)
        if (under.length === 0) return <option key={c.id} value={c.id}>{c.name}</option>
        return (
          <optgroup key={c.id} label={c.name}>
            <option value={c.id}>All of {c.name}</option>
            {under.map((x) => (
              <option key={x.id} value={x.id}>{x.name}</option>
            ))}
          </optgroup>
        )
      })}
    </>
  )
}

interface FilterProps {
  s: TxSearch
  set: (n: TxSearch) => void
  accounts: BankAccountEntry[]
  features: TxGrants
  counts?: TransactionCounts
  clear: (() => void) | null
  /** Counts the presses of Clear, which also drop what is typed in the date fields. */
  clears: number
  today?: string
}

/** The definitions and merchants the filters choose from, read once for the bar and the sheet. */
function useFilterChoices(features: TxGrants) {
  const categories = useAllDefinitions('category', undefined, features.category)
  const labels = useAllDefinitions('label', undefined, features.category)
  const merchants = useMerchants(false, features.merchant)
  useLoadAll(merchants)
  return { categories: categories.items, labels: labels.items, merchants: merchants.data ?? [] }
}
type Choices = ReturnType<typeof useFilterChoices>

/** The filters fewer people need, as fields: in the bar's "More" and in the phone's sheet. */
function MoreFilters({ s, set, features, counts }: Pick<FilterProps, 's' | 'set' | 'features' | 'counts'>) {
  const pills = visiblePills(features.match)
  const on = activePill(s)
  return (
    <>
      <Field label="Show" name="tx-show">
        {(p) => (
          <Select {...p} value={on ?? 'other'} onChange={(e) => set(pills.find((x) => x.key === e.target.value)!.apply(s))}>
            {on === null && <option value="other" disabled>As the address says</option>}
            {pills.map((x) => {
              const n = counts ? x.count(counts) : null
              return (
                <option key={x.key} value={x.key}>
                  {x.label}
                  {n !== null && ' (' + formatCount(n) + ')'}
                </option>
              )
            })}
          </Select>
        )}
      </Field>
      <Field label="Type" name="tx-kind">
        {(p) => (
          <Select {...p} value={s.type ?? ''} onChange={(e) => set({ ...s, type: (e.target.value || undefined) as TxSearch['type'] })}>
            <option value="">Any type</option>
            {Object.entries(KIND_WORDS).map(([k, words]) => (
              <option key={k} value={k}>{words}</option>
            ))}
          </Select>
        )}
      </Field>
      {features.category && (
        <Field label="Sorted by" name="tx-origin">
          {(p) => (
            <Select {...p} value={s.origin ?? ''} onChange={(e) => set({ ...s, origin: (e.target.value || undefined) as TxSearch['origin'] })}>
              <option value="">Anyone</option>
              <option value="user">You</option>
              <option value="rule">Your rules</option>
              <option value="model">The assistant</option>
            </Select>
          )}
        </Field>
      )}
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
    </>
  )
}

/** How many of MoreFilters narrow the list. */
const moreOn = (s: TxSearch, can: TxGrants) => [activePill(can.match ? s : { ...s, match: undefined }) !== 'all', s.type, can.category && s.origin, s.reported].filter(Boolean).length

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
      <Input aria-label="Title, shop or bank text" placeholder="Title, shop or bank text" value={text} onChange={(e) => setText(e.target.value)} className="rounded-full pl-9" />
    </form>
  )
}

/** The dates as a pill: this month and the two before it at a press, or any dates. */
function DatesPill({ s, set, clears, today }: Pick<FilterProps, 's' | 'set' | 'clears' | 'today'>) {
  // Any dates drops what is typed in the date fields, as Clear does: a field may already show an empty value, so only a new key shows it again.
  const [anyDates, setAnyDates] = useState(0)
  const on = !!(s.from || s.to)
  return (
    <PopoverRoot>
      <Popover.Trigger className={cn('inline-flex shrink-0 items-center gap-1.5 border px-3.5 whitespace-nowrap', PILL, on && PILL_ON)}>
        <CalendarDays aria-hidden className={cn('size-4', !on && 'text-muted-foreground')} />
        <span className="sr-only">Dates: </span>
        {datesText(s)}
        <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
      </Popover.Trigger>
      <Popover.Portal>
        <PopoverContent aria-label="Dates" align="start" className="w-[22rem] space-y-3">
          <p className="text-small font-semibold">Dates</p>
          {today && (
            <div className="flex flex-wrap gap-1.5">
              {lastMonths(today).map((m) => (
                <Button key={m.from} size="sm" variant={s.from === m.from && s.to === m.to ? 'secondary' : 'outline'} aria-pressed={s.from === m.from && s.to === m.to} onClick={() => set({ ...s, from: m.from, to: m.to })}>
                  {m.name}
                </Button>
              ))}
            </div>
          )}
          <p className="text-label text-muted-foreground">The date that places a transaction: booking date, else value date, else transaction date.</p>
          <DateFields s={s} set={set} inline resetKey={clears + '.' + anyDates} />
          {on && (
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
  )
}

function CategoryPill({ s, set, choices }: Pick<FilterProps, 's' | 'set'> & { choices: Choices }) {
  return (
    <PillSelect icon={Shapes} label="Category" on={!!s.category} value={s.category ?? ''} onChange={(e) => set({ ...s, category: e.target.value || undefined })}>
      <option value="">Category</option>
      <CategoryOptions items={choices.categories} />
    </PillSelect>
  )
}
function LabelPill({ s, set, choices }: Pick<FilterProps, 's' | 'set'> & { choices: Choices }) {
  return (
    <PillSelect icon={Tag} label="Label" on={!!s.label} value={s.label ?? ''} onChange={(e) => set({ ...s, label: e.target.value || undefined })}>
      <option value="">Label</option>
      {choices.labels.map((l) => (
        <option key={l.id} value={l.id}>{l.name}</option>
      ))}
    </PillSelect>
  )
}

/** The desktop filter bar (mock 1a): search, dates, category, label, merchant, account, direction, More, Clear, and the count. */
function FilterBar({ s, set, accounts, features, counts, clear, clears, today, choices, merchantId, summary }: FilterProps & { choices: Choices; merchantId?: string; summary: string }) {
  const more = moreOn(s, features)
  return (
    <div role="group" aria-label="Filter transactions" className="mb-3 flex flex-wrap items-center gap-1.5 2xl:gap-2">
      {features.search && <SearchBox s={s} set={set} className="max-w-60 min-w-0 flex-[1_1_9rem]" />}
      <DatesPill s={s} set={set} clears={clears} today={today} />
      {features.category && <CategoryPill s={s} set={set} choices={choices} />}
      {features.category && <LabelPill s={s} set={set} choices={choices} />}
      {/* A merchant that is chosen is named by its own chip, with the way to take it off. */}
      {features.merchant && !merchantId && (
        <PillSelect icon={Store} label="Merchant" on={false} value="" onChange={(e) => set({ ...s, merchant_id: e.target.value || undefined })}>
          <option value="">Merchant</option>
          {choices.merchants.map((m) => (
            <option key={m.id} value={m.id}>{m.display_name}</option>
          ))}
        </PillSelect>
      )}
      <PillSelect icon={Landmark} label="Account" on={!!s.account} data-filter-start="" value={s.account ?? ''} onChange={(e) => set({ ...s, account: e.target.value || undefined })}>
        <AccountOptions accounts={accounts} selected={s.account} any="Account" />
      </PillSelect>
      <PillSelect icon={Coins} label="Direction" on={!!s.direction} value={s.direction ?? ''} onChange={(e) => set({ ...s, direction: (e.target.value || undefined) as TxSearch['direction'] })}>
        <option value="">In and out</option>
        <option value="in">Money in</option>
        <option value="out">Money out</option>
      </PillSelect>
      <PopoverRoot>
        <Popover.Trigger className={cn('inline-flex shrink-0 items-center gap-1.5 border px-3.5 whitespace-nowrap', PILL, more > 0 && PILL_ON)}>
          <ListFilter aria-hidden className={cn('size-4', more === 0 && 'text-muted-foreground')} />
          More{more > 0 && ' · ' + more}
          <span className="sr-only"> filters</span>
          <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
        </Popover.Trigger>
        <Popover.Portal>
          <PopoverContent aria-label="More filters" align="start" className="w-72 space-y-3">
            <MoreFilters s={s} set={set} features={features} counts={counts} />
          </PopoverContent>
        </Popover.Portal>
      </PopoverRoot>
      {clear && (
        <Button variant="ghost" size="sm" className="font-semibold text-link" onClick={() => { focusFilterStart(); clear() }}>
          Clear
        </Button>
      )}
      <p className="ml-auto text-small whitespace-nowrap text-muted-foreground" data-testid="tx-summary">
        {summary}
      </p>
    </div>
  )
}

/** The phone's Filters button and bottom sheet with every filter as a field. */
function PhoneFilters({ s, set, accounts, features, counts, clear, clears, choices, merchant, onClearMerchant }: FilterProps & { choices: Choices; merchant?: MerchantFilter; onClearMerchant: () => void }) {
  const [open, setOpen] = useState(false)
  const n = refinements(s, features) + (activePill(features.match ? s : { ...s, match: undefined }) === 'all' ? 0 : 1)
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
            <>
              <Field label="Category" name="tx-category">
                {(p) => (
                  <Select {...p} value={s.category ?? ''} onChange={(e) => set({ ...s, category: e.target.value || undefined })}>
                    <option value="">Any category</option>
                    <CategoryOptions items={choices.categories} />
                  </Select>
                )}
              </Field>
              <Field label="Label" name="tx-label">
                {(p) => (
                  <Select {...p} value={s.label ?? ''} onChange={(e) => set({ ...s, label: e.target.value || undefined })}>
                    <option value="">Any label</option>
                    {choices.labels.map((l) => (
                      <option key={l.id} value={l.id}>{l.name}</option>
                    ))}
                  </Select>
                )}
              </Field>
            </>
          )}
          {features.merchant && !merchant && (
            <Field label="Merchant" name="tx-merchant">
              {(p) => (
                <Select {...p} value="" onChange={(e) => set({ ...s, merchant_id: e.target.value || undefined })}>
                  <option value="">Any merchant</option>
                  {choices.merchants.map((m) => (
                    <option key={m.id} value={m.id}>{m.display_name}</option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <Field label="Direction" name="tx-direction">
            {(p) => (
              <Select {...p} value={s.direction ?? ''} onChange={(e) => set({ ...s, direction: (e.target.value || undefined) as TxSearch['direction'] })}>
                <option value="">In and out</option>
                <option value="in">Money in</option>
                <option value="out">Money out</option>
              </Select>
            )}
          </Field>
          <MoreFilters s={s} set={set} features={features} counts={counts} />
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

/** The phone's row of filters: all of them behind the first button, the ones used most beside it. It scrolls sideways, never shrinking. */
function PhoneBar(p: FilterProps & { choices: Choices; merchant?: MerchantFilter; onClearMerchant: () => void }) {
  return (
    <div role="group" aria-label="Filter transactions" className="relative -mx-4 mb-3 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none]">
      <PhoneFilters {...p} />
      <DatesPill s={p.s} set={p.set} clears={p.clears} today={p.today} />
      {p.features.category && <CategoryPill s={p.s} set={p.set} choices={p.choices} />}
      {p.features.category && <LabelPill s={p.s} set={p.set} choices={p.choices} />}
    </div>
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
function PhoneDetail({ search, ...panel }: { search: TxSearch } & Omit<ComponentProps<typeof TransactionPanel>, 'level' | 'headingRef'>) {
  // A Toast at the bottom would cover what it confirms: on this page it shows near the top, below the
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
      <Card>
        <TransactionPanel key={panel.id} {...panel} level={1} />
      </Card>
    </div>
  )
}

/** The editor of one value, for the transaction as it is now. */
function EditorOf({ editing, edits, onEdit, onClose }: { editing: Editing; edits: TransactionEdits; onEdit: (e: Editing) => void; onClose: () => void }) {
  const q = useTransaction(editing.id)
  return q.data ? <TransactionEditor t={q.data} editing={editing} edits={edits} onEdit={onEdit} onClose={onClose} /> : null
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
 * /transactions and /transactions/:id (ADR-0098, ADR-0121): every payment by its title, category and labels, changed where
 * it stands; the bank's own words are in the panel. Desktop: the filter bar and the list, over the whole width until a row
 * is chosen, then with its panel beside it (the address names it, so /transactions/:id deep-links into the panel). Phone:
 * a row of filters, a Filters sheet and the days; /transactions/:id is the panel as a page. Filters and order live in the
 * address.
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
  // On the phone's own page of a transaction the list says where it stands and what comes before and after it.
  const list = useTransactions(search, features, !!me.data)
  const counts = useCounts(search, features, !!me.data)
  const choices = useFilterChoices(features)
  const edits = useTransactionEdits()
  const [editing, setEditing] = useState<Editing | null>(null)
  const online = useOnline()
  const edit = online && holds(grants, 'organisation:write') ? setEditing : undefined
  const today = me.data?.reporting?.today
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
  const table = useRef<HTMLTableElement>(null)
  const feed = useRef<HTMLDivElement>(null)
  const panelHeading = useRef<HTMLHeadingElement>(null)
  const aside = useRef<HTMLElement>(null)
  useToastBeside(aside, desktop && !!id)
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
  // The panel takes width from the list, so rows wrap and move: the chosen one stays where it was on the screen.
  const held = useRef<{ row: string; top: number } | null>(null)
  const rowOf = (of: string) => table.current?.querySelector<HTMLElement>('tr[data-transaction-id="' + of + '"]')
  const hold = (of: string) => {
    const at = rowOf(of)
    held.current = at ? { row: of, top: at.getBoundingClientRect().top } : null
  }
  useLayoutEffect(() => {
    const was = held.current
    held.current = null
    const at = was && table.current?.querySelector<HTMLElement>('tr[data-transaction-id="' + was.row + '"]')
    if (at) window.scrollBy(0, at.getBoundingClientRect().top - was.top)
  }, [id])
  const select = (to: string) => {
    if (!id) hold(to)
    void navigate({ to: '/transactions/$id', params: { id: to }, search, replace: true, resetScroll: false })
  }
  const open = (to: string) => {
    select(to)
    // Focus moves into the panel without scrolling the list.
    requestAnimationFrame(() => panelHeading.current?.focus({ preventScroll: true }))
  }
  const close = () => {
    const was = id
    if (was) hold(was)
    void navigate({ to: '/transactions', search, replace: true, resetScroll: false })
    requestAnimationFrame(() => was && rowOf(was)?.focus({ preventScroll: true }))
  }
  // Load more keeps focus: the button stays focusable (aria-disabled) while loading, and focus moves to the first new row.
  const focusFrom = useRef<number | null>(null)
  const loaded = list.data?.length ?? 0
  useEffect(() => {
    const from = focusFrom.current
    if (from === null || loaded <= from) return
    focusFrom.current = null
    const rows = desktop ? table.current?.querySelectorAll<HTMLElement>('tr[data-transaction-id]') : feed.current?.querySelectorAll<HTMLElement>('li a[data-payee]')
    rows?.[from]?.focus()
  }, [loaded, desktop])
  // A deep link selects a row that may be further down: bring it into view once.
  const scrolled = useRef(false)
  useEffect(() => {
    if (scrolled.current || !id || !desktop || !list.data) return
    scrolled.current = true
    table.current?.querySelector('tr[data-transaction-id="' + id + '"]')?.scrollIntoView({ block: 'nearest' })
  }, [id, desktop, list.data])

  const editor = editing && <EditorOf editing={editing} edits={edits} onEdit={setEditing} onClose={() => setEditing(null)} />
  const at = id && list.data ? list.data.findIndex((t) => t.id === id) : -1
  // How many the list has in all: the counts leave out the choice of Show, so each choice has a number of its own.
  const shownPill = PILLS.find((p) => p.key === activePill(canMatch ? search : { ...search, match: undefined }))
  const total = (counts.data && shownPill?.count(counts.data)) ?? undefined
  const panel: Omit<ComponentProps<typeof TransactionPanel>, 'headingRef' | 'onClose'> | '' | undefined = id && {
    id,
    placeholder: list.data?.[at],
    accounts: all,
    accountsUnknown,
    place: at >= 0 ? { at: at + 1, of: total } : undefined,
    onStep: at >= 0 ? (by: -1 | 1) => (list.data?.[at + by] ? () => select(list.data![at + by]!.id) : undefined) : undefined,
    edits,
    editing,
    onEdit: setEditing,
  }

  if (!desktop && panel)
    return (
      <>
        <PhoneDetail search={search} {...panel} onClose={close} />
        {editor}
      </>
    )

  // Count only what the list applies: a filter the session lacks the grant for is never sent (txParams), so it neither
  // counts in "Filters (n)" nor brings up Clear.
  const n = refinements(search, features)
  const pill = activePill(canMatch ? search : { ...search, match: undefined })
  const clear = n > 0 || pill !== 'all' || search.order ? () => {
    setClears((c) => c + 1)
    setSearch({})
  } : null
  const merchantGone = !!merchantId && mf.notFound
  const summary = list.data ? (total !== undefined ? formatCount(total) + (total === 1 ? ' transaction' : ' transactions') : list.data.length + ' loaded') + ', ' + orderWords(search) : ''
  const filters = { s: search, set: setSearch, accounts: all, features, counts: counts.data, clear, clears, today, choices }

  return (
    // The list uses a wide screen (the shell gives a page marked so more room).
    <div data-page="wide">
      <PageHeader title="Transactions" description="Each payment by what it was. What the bank wrote stays in each transaction." />
      {desktop ? <FilterBar {...filters} merchantId={merchantId} summary={summary} /> : <PhoneBar {...filters} merchant={merchantId ? mf : undefined} onClearMerchant={clearMerchant} />}
      {merchantId && <MerchantChip mf={mf} onClear={clearMerchant} />}
      {accounts.isError && (
        <p role="alert" className="mb-3 text-small">
          Could not load {accounts.data ? 'every one of the' : 'the'} accounts, so {accounts.data ? 'some' : ''} account names and freshness may be missing below.
        </p>
      )}
      <div className={cn(desktop && id && 'lg:grid lg:grid-cols-[minmax(0,1fr)_min(21rem,45%)] lg:items-start lg:gap-4 xl:grid-cols-[minmax(0,1fr)_min(23.5rem,45%)] 2xl:grid-cols-[minmax(0,1fr)_min(27rem,45%)]')}>
        <div className="@container min-w-0 space-y-3">
          {/* Above the list it describes; the DetailPanel says its own account's freshness, so the panel starts level with the list. */}
          {accounts.data && <FreshnessSummary accounts={accounts.data} scope={search.account} complete={!accounts.hasNextPage} />}
          <SortedNotice />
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
                    <TxTable items={items} accounts={byId} today={today} selected={id} search={search} select={select} open={open} setOrder={(o) => setSearch({ ...search, order: o })} table={table} editing={editing} edit={edit} />
                  ) : (
                    <TxFeed items={items} accounts={byId} today={today} search={search} list={feed} editing={editing} edit={edit} onOpen={() => window.history.replaceState({ ...window.history.state, feedY: window.scrollY }, '')} />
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
        {desktop && panel && (
          <aside
            ref={aside}
            aria-label="Transaction details"
            className="sticky top-4 max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-card"
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !e.defaultPrevented) close()
            }}
          >
            <Card>
              <TransactionPanel key={panel.id} {...panel} onClose={close} headingRef={panelHeading} />
            </Card>
          </aside>
        )}
      </div>
      {editor}
    </div>
  )
}

import { useDeferredValue, useEffect, useRef, useState } from 'react'
import { Count, CountWord } from '@/components/count'
import { Link, useLocation } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Plus, Store } from 'lucide-react'
import { ApiError, splitErrors } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { DESKTOP, useMediaQuery } from '@/lib/media'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { DialogContent } from '@/components/ui/dialog'
import { AboutThis } from '@/components/about-this'
import { Card } from '@/components/card'
import { Chip } from '@/components/chips'
import { Field } from '@/components/field'
import { MerchantMark } from '@/components/marks'
import { FormError } from '@/components/form-error'
import { PageHeader } from '@/components/page-header'
import { QueryState, UpdatedStamp } from '@/components/query-state'
import { EmptyState } from '@/components/state-panels'
import { useLoadAll } from '@/features/organisation/api'
import { GuardedDialog, SheetCancel, useSheetUnsaved } from '@/components/sheet-guard'
import { mayBeSaved, notConfirmedText, useSave } from '@/lib/saves'
import { createMerchant, merchantsKey, useMerchants } from './api'
import { MerchantSources } from './merchant-sources'
import { merchantProblem } from './problems'
import type { ListedMerchantRecord, MerchantRecord } from './types'

/** A record's state as a small neutral chip after its name: words, never colour alone. */
export const Badge = ({ children }: { children: string }) => <Chip className="ml-2 h-5 px-1.5 align-middle">{children}</Chip>

/** Folds text the way the server makes an alias key (ADR-0058, merchants.AliasKey): NFC, white space collapsed, lower case. */
export const foldName = (s: string) => s.normalize('NFC').split(/\s+/).filter(Boolean).join(' ').toLowerCase().normalize('NFC')

const TH = 'px-3 py-2.5 text-label font-semibold tracking-wider text-muted-foreground uppercase'
const stateOf = (m: MerchantRecord) => (m.merged_into ? 'Merged' : m.archived ? 'Archived' : undefined)
const otherAliases = (m: MerchantRecord) => m.aliases.filter((a) => a.name !== m.display_name)
/** The counted transactions in words (ADR-0105: booked, still reported, not superseded, so each payment once). */
export const transactionsText = (n: number) => (n === 0 ? 'No transactions' : <CountWord value={n} one="transaction" />)
const labelsText = (m: ListedMerchantRecord) => (m.labels.length ? m.labels.map((l) => l.name).join(', ') : 'No labels')

/**
 * /merchants (spec v2 6.9, v1 4.13, ADR-0104): the merchant records transactions are matched to, as one card with a
 * table from lg and a feed below it. Names derive from bank text, so the whole screen needs merchants:read.
 */
export function MerchantsPage() {
  const me = useMe()
  const qc = useQueryClient()
  const desktop = useMediaQuery(DESKTOP)
  const canWrite = holds(me.data?.grants, 'merchants:write')
  const [showArchived, setShowArchived] = useState(false)
  const [find, setFind] = useState('')
  const deferred = useDeferredValue(foldName(find))
  const [adding, setAdding] = useState(false)
  const [notice, setNotice] = useState<string>()
  // A deleted merchant's page is gone: it navigates here with this one-shot state so focus lands on the heading.
  const focusTitle = useLocation({ select: (l) => (l.state as { focusTitle?: boolean }).focusTitle === true })
  const titleRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (focusTitle) titleRef.current?.focus()
  }, [focusTitle])
  const list = useMerchants(showArchived)
  useLoadAll(list)
  const all = list.data ?? []
  // The server filters only by archived: names and aliases are searched here, over every loaded record.
  // The server leaves out category and labels without organisation:read (organisation_redacted); the columns go too.
  const redacted = all.some((m) => m.organisation_redacted) || (!!me.data && !holds(me.data.grants, 'organisation:read'))
  const items = deferred ? all.filter((m) => foldName(m.display_name).includes(deferred) || m.aliases.some((a) => a.key.includes(deferred))) : all

  if (!holds(me.data?.grants, 'merchants:read') && me.data) {
    return (
      <section aria-labelledby="merchants-title">
        <PageHeader titleId="merchants-title" title="Merchants" />
        <p role="status" className="text-small text-muted-foreground">
          Merchants are shown to administrators only: their names come from bank text. Your token or role does not hold merchants:read.
        </p>
      </section>
    )
  }
  return (
    <section aria-labelledby="merchants-title">
      <PageHeader
        titleId="merchants-title"
        titleRef={titleRef}
        title="Merchants"
        description="Nothing is merged automatically: two spellings stay two merchants until you merge them."
        actions={
          canWrite ? (
            <Button data-command="merchant" onClick={() => setAdding(true)}>
              <Plus aria-hidden className="size-4" />
              Add merchant
            </Button>
          ) : undefined
        }
      />
      <div className="space-y-3">
        <AboutThis>
          <p>
            A merchant record is a display name and the alias names that transactions are matched by. Your confirmations and corrections, and the categories and labels you assign, belong to the record, so renaming it changes
            nothing else. Nothing is merged automatically: two spellings stay two merchants until you merge them. Merchant identity is presentation only; it never changes an amount or a payment status.
          </p>
          <p>
            <strong>Transactions</strong> counts the bank transactions that resolve to the merchant (by your decision, else by a reliable identification), each payment once: booked ones the bank still reports. A pending
            transaction is not counted until it is booked.
          </p>
        </AboutThis>
        {!canWrite && me.data && <p className="text-small text-muted-foreground">You can read these but not change them: your token or role does not hold merchants:write.</p>}
        {notice && (
          <div role="status" className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface p-3 text-sm shadow-card">
            <span className="min-w-0 flex-[1_1_12rem]">{notice}</span>
            <Button variant="ghost" size="sm" onClick={() => setNotice(undefined)}>
              Dismiss
            </Button>
          </div>
        )}
        <Card>
          <section aria-labelledby="merchants-list-title">
            <div className="flex flex-wrap items-end gap-x-4 gap-y-2 px-4 pt-4 sm:px-5 sm:pt-5">
              <h2 id="merchants-list-title" className="mb-1 basis-full text-heading font-semibold">
                Merchant records
              </h2>
              <Field label="Find a merchant by name or alias" name="merchant-find" className="min-w-[min(12rem,100%)] grow sm:max-w-xs">
                {(p) => <Input {...p} type="search" value={find} onChange={(e) => setFind(e.target.value)} />}
              </Field>
              <label className="flex min-h-11 items-center gap-2 text-sm lg:min-h-9">
                <input type="checkbox" className="size-4" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
                Show archived and merged merchants
              </label>
              <UpdatedStamp query={list} label="merchants" className="ml-auto flex min-h-11 items-center max-md:hidden lg:min-h-9" />
            </div>
            {redacted && (
              <p className="px-4 pt-3 text-small text-muted-foreground sm:px-5" data-testid="merchants-organisation-redacted">
                Categories and labels are not shown: your token or role does not hold organisation:read.
              </p>
            )}
            <div className="px-4 pt-3 pb-1 has-[[role=alert]]:pb-4 sm:px-5">
              <QueryState bare query={list} label="merchants" stamp="none">
                {() =>
                  items.length === 0 ? (
                    <div className="pb-4">
                      <EmptyState id="merchants-empty" level={3} bare icon={Store} title={deferred ? 'No merchant matches that text' : showArchived ? 'No merchants yet' : 'No active merchants'}>
                        {deferred ? 'Names and aliases are searched in the merchants loaded so far.' : 'Merchants appear when you confirm or correct the merchant of a transaction, or add one here.'}
                      </EmptyState>
                    </div>
                  ) : (
                    <>
                      <div className="-mx-4 sm:-mx-5">{desktop ? <MerchantTable items={items} showArchived={showArchived} redacted={redacted} /> : <MerchantFeed items={items} redacted={redacted} />}</div>
                      {list.hasNextPage && (
                        <p role="status" className="py-3 text-small text-muted-foreground">
                          {list.isFetchNextPageError ? 'Could not load every merchant.' : 'Loading more merchants…'}
                        </p>
                      )}
                      {list.isFetchNextPageError && (
                        <div className="pb-3">
                          <Button variant="outline" onClick={() => void list.fetchNextPage()}>
                            Try again
                          </Button>
                        </div>
                      )}
                    </>
                  )
                }
              </QueryState>
              <UpdatedStamp query={list} label="merchants" className="block pt-2 pb-3 md:hidden" />
            </div>
          </section>
        </Card>
        <MerchantSources />
      </div>
      <GuardedDialog open={adding} onClose={() => setAdding(false)}>
        <DialogContent title="Add a merchant" description="The display name becomes the merchant's first alias. Add more aliases on its page.">
          {adding && (
            <CreateForm
              onTaken={() => void qc.invalidateQueries({ queryKey: merchantsKey })}
              onCancel={() => setAdding(false)}
              onDone={async (m) => {
                setAdding(false)
                await qc.invalidateQueries({ queryKey: merchantsKey })
                setNotice(`${m.display_name} was added.`)
              }}
            />
          )}
        </DialogContent>
      </GuardedDialog>
    </section>
  )
}

function NameLink({ m, className }: { m: MerchantRecord; className?: string }) {
  return (
    <Link
      to="/merchants/$id"
      params={{ id: m.id }}
      className={cn('rounded-sm font-semibold text-link underline decoration-link/40 underline-offset-4 [overflow-wrap:anywhere] hover:decoration-link focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring', className)}
    >
      {m.display_name}
    </Link>
  )
}

/**
 * Desktop: name (the link to the record) with its state, its category and labels (left out without organisation:read),
 * its counted transactions, the number of aliases and the other alias names.
 */
function MerchantTable({ items, showArchived, redacted }: { items: ListedMerchantRecord[]; showArchived: boolean; redacted: boolean }) {
  return (
    <table className="w-full table-fixed border-t border-border text-left text-small" data-testid="merchants-table">
      <caption className="sr-only">Merchants{showArchived ? ', archived and merged included' : ', active only'}</caption>
      <thead className="border-b border-border">
        <tr>
          <th scope="col" className={cn(TH, 'w-[24%] pl-5')}>
            Name
          </th>
          {!redacted && (
            <>
              <th scope="col" className={cn(TH, 'w-[14%]')}>
                Category
              </th>
              <th scope="col" className={cn(TH, 'w-[16%]')}>
                Labels
              </th>
            </>
          )}
          <th scope="col" className={cn(TH, 'w-32 text-right')}>
            Transactions
          </th>
          <th scope="col" className={cn(TH, 'w-24 text-right')}>
            Aliases
          </th>
          <th scope="col" className={cn(TH, 'pr-5')}>
            Also matched as
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-border">
        {items.map((m) => {
          const others = otherAliases(m)
          const state = stateOf(m)
          return (
            <tr key={m.id} data-merchant={m.id} className="h-13 align-middle hover:bg-muted/40">
              <td className="py-2 pr-3 pl-5">
                <span className="flex items-center gap-3">
                  <MerchantMark merchant={{ name: m.display_name, logo_url: m.logo_url }} />
                  <span className="min-w-0">
                    <NameLink m={m} />
                    {state && <Badge>{state}</Badge>}
                  </span>
                </span>
              </td>
              {!redacted && (
                <>
                  <td className={cn('px-3 py-2 [overflow-wrap:break-word]', !m.category && 'text-muted-foreground')} data-testid="merchant-category">
                    {m.category?.name ?? 'No category'}
                  </td>
                  <td className={cn('px-3 py-2', !m.labels.length && 'text-muted-foreground')} data-testid="merchant-labels">
                    <span className="line-clamp-2 [overflow-wrap:break-word]">{labelsText(m)}</span>
                  </td>
                </>
              )}
              <td className="px-3 py-2 text-right tabular-nums" data-testid="merchant-transactions">
                <Count value={m.usage.transactions} />
              </td>
              <td className="px-3 py-2 text-right tabular-nums">{m.aliases.length}</td>
              <td className="py-2 pr-5 pl-3 text-muted-foreground">
                <span className="line-clamp-2 [overflow-wrap:anywhere]">{others.length === 0 ? 'No other aliases.' : others.map((a) => a.name).join(', ')}</span>
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

/** Phone: one row per record, the name and its state, then its category, labels and transactions, then the other aliases. */
function MerchantFeed({ items, redacted }: { items: ListedMerchantRecord[]; redacted: boolean }) {
  return (
    <ul aria-label="merchants" className="divide-y divide-border border-t border-border" data-testid="merchants-feed">
      {items.map((m) => {
        const others = otherAliases(m)
        const state = stateOf(m)
        return (
          <li key={m.id} data-merchant={m.id} className="px-4 py-2.5">
            <p className="flex items-center gap-2 text-small">
              <MerchantMark merchant={{ name: m.display_name, logo_url: m.logo_url }} size="sm" />
              <NameLink m={m} />
              {state && <Badge>{state}</Badge>}
            </p>
            <p className="mt-0.5 flex flex-wrap gap-x-1.5 text-label text-muted-foreground [overflow-wrap:break-word]" data-testid="merchant-meta">
              {(redacted ? [transactionsText(m.usage.transactions)] : [m.category?.name ?? 'No category', labelsText(m), transactionsText(m.usage.transactions)]).map((part, i) => (
                // The dot leads its own item, so a wrapped line never ends with a dot.
                <span key={i} className="inline-flex min-w-0 max-w-full">
                  {i > 0 && <span aria-hidden className="mr-1.5">·</span>}
                  <span className="min-w-0">{part}</span>
                </span>
              ))}
            </p>
            <p className="mt-0.5 line-clamp-2 text-label text-muted-foreground [overflow-wrap:anywhere]">
              {others.length === 0 ? 'No other aliases.' : `Also matched as: ${others.map((a) => a.name).join(', ')}`}
            </p>
          </li>
        )
      })}
    </ul>
  )
}

/** The name is taken, after an add of it that got no answer. */
class TakenPerhapsByUs extends Error {}

function CreateForm({ onDone, onCancel, onTaken }: { onDone: (m: MerchantRecord) => void | Promise<void>; onCancel: () => void; onTaken: () => void }) {
  const [name, setName] = useState('')
  const [local, setLocal] = useState<string>()
  const nameBox = useRef<HTMLInputElement>(null)
  /** The names that an add sent and got no answer for. */
  const [tried] = useState(() => new Set<string>())
  const m = useSave<MerchantRecord, string>({
    what: 'The merchant',
    late: (r) => ({ title: `${r.display_name} was added` }),
    // The name is read at the press: a save that waits for the network adds that one.
    mutationFn: (named) => {
      return createMerchant({ display_name: named }).catch((e: unknown) => {
        if (mayBeSaved(e)) tried.add(foldName(named))
        if (!(e instanceof ApiError && e.code === 'merchant_alias_taken' && tried.has(foldName(named)))) throw e
        throw new TakenPerhapsByUs(`A merchant already has the name or alias ${named}, perhaps from your earlier try: check the list.`)
      })
    },
    onSuccess: onDone,
    onError: (e) => {
      // The one that has the name is in the list behind once that is read again.
      if (e instanceof TakenPerhapsByUs || (e instanceof ApiError && e.code === 'merchant_alias_taken')) onTaken()
    },
  })
  useSheetUnsaved(name.trim() !== '', m.tracked)
  const { fields } = splitErrors(m.error, ['display_name'])
  // There may be no merchant to reload yet: the list is where to look.
  const taken = m.error instanceof TakenPerhapsByUs ? m.error.message : undefined
  // Said at the field, and the button that was pressed was off meanwhile: the field takes the focus.
  useEffect(() => {
    if (taken) nameBox.current?.focus()
  }, [taken, m.error])
  const problem = m.error && !fields.display_name && !taken ? (mayBeSaved(m.error) ? notConfirmedText(m.error, 'It may be saved: check the list before you try again.') : merchantProblem(m.error)) : undefined
  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        const l = name.trim() ? undefined : 'Enter a display name for the merchant.'
        setLocal(l)
        if (!l && !m.tracked.busy()) m.mutate(name.trim())
      }}
    >
      <FormError message={problem} />
      <Field label="Display name" name="display_name" hint="At most 200 characters. Another merchant may not already have this name as an alias." error={local ?? taken ?? fields.display_name}>
        {(p) => <Input {...p} ref={nameBox} autoFocus maxLength={200} readOnly={m.isPending} value={name} onChange={(e) => setName(e.target.value)} />}
      </Field>
      <div className="flex flex-wrap justify-end gap-2">
        <SheetCancel variant="outline" onCancel={onCancel} busy={m.isPending}>Cancel</SheetCancel>
        <Button type="submit" disabled={m.isPending}>{m.isPending ? 'Saving…' : 'Add merchant'}</Button>
      </div>
    </form>
  )
}

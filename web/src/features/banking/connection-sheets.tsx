import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { CircleCheck, OctagonX, type LucideIcon } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { SEP, formatInstantUtc } from '@/lib/format'
import { lostAnswer, type Standing } from '@/lib/saves'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Facts } from '@/components/facts'
import { DateText } from '@/components/formatted'
import { Money } from '@/components/money'
import { Sub } from '@/components/records'
import { Sheet, SheetContent } from '@/components/sheet'
import { GuardedSheet } from '@/components/sheet-guard'
import { Button } from '@/components/ui/button'
import { AccountName } from '@/features/bank-data/accounts-page'
import { ORGANISE_LOSES, OrganisePanel } from '@/features/organisation/organise-panel'
import { BALANCE_LABEL, type Bank } from './diagnosis'
import { countryName } from './countries'
import { Code, MODE, providerCode, WHY, When } from './words'
import type { BankAccount, BankRefreshRun } from './types'
import { HowToEnd, WillNotEnd } from './access-not-ended'

type Fact = [string, ReactNode]
interface SheetProps {
  /** Gives focus back to the menu button that opened the sheet. */
  focusInstead: () => boolean
  onClose: () => void
}

const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <section>
    <h3 className="text-sm font-semibold">{title}</h3>
    {children}
  </section>
)

const OUTCOME: Record<BankRefreshRun['outcome'], string> = { running: 'Still running', succeeded: 'Finished', partial: 'Finished for some accounts', failed: 'Failed', interrupted: 'Interrupted' }

/** Connection details: the exact times, the result of the last refresh and its error code. */
export function BankDetails({ b, focusInstead, onClose }: { b: Bank } & SheetProps) {
  const { c } = b
  const r = c.last_refresh_run
  const access: Fact[] = [
    ['Approved', <When key="a" v={c.consent_granted_at} none="Never" />],
    [
      'Until',
      c.status === 'disconnected' && !b.onlyAppOff && c.consent_granted_at ? (
        <>
          Not used since it was disconnected.
          {c.consent_valid_until && (
            <>
              {' '}
              Approved until <When v={c.consent_valid_until} none="" />.
            </>
          )}
        </>
      ) : (
        <When key="u" v={c.consent_valid_until} none="No access yet" />
      ),
    ],
    [
      'Bank application',
      <>
        {c.application}
        <Sub>
          {MODE[c.mode]}
          {SEP}
          {c.environment}
        </Sub>
      </>,
    ],
    ['Accounts it can see', c.account_access === 'all' ? 'Every account you approved at the bank' : 'Only accounts linked to the application at the provider'],
    ['Country', `${countryName(c.institution.country)} (${c.institution.country})`],
  ]
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent title={c.institution.name} description="Connection details" focusInstead={focusInstead}>
        <div className="space-y-6">
          <Group title="Access">
            <Facts items={access} />
          </Group>
          <Group title="Last refresh">
            {r ? (
              <Facts
                items={[
                  [
                    'Result',
                    <>
                      {OUTCOME[r.outcome]}
                      {r.error && (
                        <Sub>
                          {WHY[r.error.kind]}
                          <Code e={r.error} />
                        </Sub>
                      )}
                    </>,
                  ],
                  ['Started', <When key="s" v={r.started_at} none="Not known" />],
                  ['Ended', <When key="f" v={r.finished_at} none="Not yet" />],
                  ['New transactions', String(r.transactions_inserted)],
                  ...(r.transactions_rejected ? [['Left out as invalid', String(r.transactions_rejected)] as Fact] : []),
                  ...(r.accounts_failed ? [['Accounts not fetched', String(r.accounts_failed)] as Fact] : []),
                  ['Next', <When key="n" v={c.schedule?.next_attempt_at} none="Not planned" />],
                ]}
              />
            ) : (
              <p className="mt-1 text-small text-muted-foreground">Nothing has been fetched yet.</p>
            )}
          </Group>
        </div>
      </SheetContent>
    </Sheet>
  )
}

/** Account details: every balance the bank reported with both of its dates, and how fetching went. */
export function AccountDetails({ a, bank, focusInstead, onClose }: { a: BankAccount; bank: string } & SheetProps) {
  const f = a.freshness
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={<AccountName a={a} />}
        description={[bank, a.product, currencyWords(a)].filter(Boolean).join(' · ')}
        focusInstead={focusInstead}
        footer={
          <Button asChild variant="outline">
            <Link to="/accounts/$id" params={{ id: a.id }}>
              Open in Accounts
            </Link>
          </Button>
        }
      >
        <div className="space-y-6">
          <Group title="Balances the bank reported">
            {a.balances.length === 0 ? (
              <p className="mt-1 text-small text-muted-foreground">The bank has not reported a balance for this account. Ledger does not guess one.</p>
            ) : (
              <Facts
                items={a.balances.map((x): Fact => [
                  BALANCE_LABEL[x.type] ?? x.type,
                  <>
                    <Money amount={x.amount.amount} currency={x.amount.currency} size="inline" className="font-semibold" />
                    <Sub>bank date {x.reference_date ? <DateText value={x.reference_date} /> : 'not given'}</Sub>
                    <Sub>fetched {formatInstantUtc(x.obtained_at)}</Sub>
                  </>,
                ])}
              />
            )}
          </Group>
          <Group title="Fetching">
            <Facts
              items={[
                ['Last success', <When key="s" v={f.last_success_at} none="Never" />],
                ['Last try', <When key="t" v={f.last_attempt_at} none="None yet" />],
                ...(f.last_error
                  ? [
                      [
                        'Last error',
                        <>
                          {WHY[f.last_error.kind]}
                          <Code e={f.last_error} />
                        </>,
                      ] as Fact,
                    ]
                  : []),
                ...(f.notice_code === 'transactions_rejected' ? [['Transactions', 'Some in the last refresh were invalid and are left out'] as Fact] : []),
                ['Transactions to', a.transactions_through ? <DateText key="d" value={a.transactions_through} /> : 'None yet'],
              ]}
            />
          </Group>
        </div>
      </SheetContent>
    </Sheet>
  )
}

export const currencyWords = (a: Pick<BankAccount, 'currency'>) => (a.currency === 'XXX' ? 'several currencies' : a.currency)

/** Category, labels and buckets of an account: the same panel as everywhere else, in the Sheet. */
export function OrganiseSheet({ a, focusInstead, onClose }: { a: BankAccount } & SheetProps) {
  const me = useMe()
  const name = a.name || 'this account'
  return (
    <GuardedSheet onClose={onClose} losing={ORGANISE_LOSES}>
      <SheetContent title={'Organise ' + name} description="Category, labels and buckets of this account" focusInstead={focusInstead}>
        <OrganisePanel objectType="account" objectId={a.id} subject={name} canWrite={holds(me.data?.grants, 'organisation:write')} />
      </SheetContent>
    </GuardedSheet>
  )
}

/** Two short lists beside each other. Spans, because a dialog's description is a paragraph. */
const Effects = ({ stops, stays }: { stops: string[]; stays: string[] }) => (
  <span className="grid gap-4 text-foreground sm:grid-cols-2">
    {(
      [
        ['What ends', stops, OctagonX],
        ['What stays', stays, CircleCheck],
      ] as [string, string[], LucideIcon][]
    ).map(([title, items, Icon]) => (
      <span key={title} className="block">
        <span className="block text-sm font-semibold">{title}</span>
        <span role="list" aria-label={title} className="block">
          {items.map((x) => (
            <span key={x} role="listitem" className="mt-1.5 flex items-start gap-2 text-small">
              <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0">{x}</span>
            </span>
          ))}
        </span>
      </span>
    ))}
  </span>
)

/** A refused disconnect in words; a lost answer goes on as it is, for the dialog to word. */
function disconnectProblem(e: unknown): unknown {
  if (e instanceof ApiError) {
    if (e.code === 'version_conflict') return e
    if (e.code === 'bank_unavailable' || e.code === 'bank_rate_limited')
      return new Error(`Not disconnected. The provider could not be reached${providerCode(e)}, so access at the bank may still be open. Nothing changed; try again later.`, { cause: e })
    if (!lostAnswer(e)) return new Error('Not disconnected, and nothing changed: ' + e.message, { cause: e })
  }
  return e
}

/** Asks before a bank is disconnected, or before an entry that never connected is removed from the list of banks. */
export function DisconnectDialog({ b, open, onOpenChange, onConfirm, onCloseAutoFocus, standing, version }: { b: Bank; open: boolean; onOpenChange: (open: boolean) => void; onConfirm: () => Promise<unknown>; onCloseAutoFocus: (e: Event) => void; standing: () => Promise<Standing>; version?: number }) {
  const name = b.c.institution.name
  const run = () =>
    onConfirm().catch((e: unknown) => {
      throw disconnectProblem(e)
    })
  if (b.need === 'unfinished')
    return (
      <ConfirmDialog
        open={open}
        onOpenChange={onOpenChange}
        onCloseAutoFocus={onCloseAutoFocus}
        title={`Remove ${name}?`}
        confirmLabel="Remove entry"
        check="It is not known whether this entry was removed: check this page before you try again."
        standing={standing}
        version={version}
        onConfirm={run}
        description="This entry never connected any accounts, so nothing stored is lost. It moves to Not connected at the end of this page."
      />
    )
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      onCloseAutoFocus={onCloseAutoFocus}
      destructive
      title={`Disconnect ${name}?`}
      confirmLabel="Disconnect bank"
      check="It is not known whether this bank was disconnected: check this page before you try again."
      standing={standing}
      version={version}
      onConfirm={run}
      description={
        <>
          {b.appOff && <WillNotEnd c={b.c} />}
          <Effects
            // Without its application nothing of the access is used and nothing is fetched now, so neither ends here.
            stops={[...(b.appOff ? [] : ['Ledger’s access at the bank', 'Fetching of new balances and transactions']), 'Counting its accounts in Balance, the outlook and the savings and owed totals, until you reconnect']}
            stays={['Accounts, balances and transactions stored so far', 'Payments matched to them', 'Their last balances, marked as not counted']}
          />
          {b.appOff && <HowToEnd c={b.c} />}
          <span className="mt-4 block">{b.appOff ? 'You can reconnect only when the bank application works again.' : 'You can reconnect later.'} That needs a new approval at your bank.</span>
        </>
      }
    />
  )
}

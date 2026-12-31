import { useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutationState, useQueryClient } from '@tanstack/react-query'
import { CalendarClock, CircleCheck, CircleHelp, History, Landmark, Link2Off, LoaderCircle, OctagonX, Plus, Unplug, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { apiFetch } from '@/lib/api'
import { changedSince, orGone } from '@/lib/saves'
import { holds, useMe } from '@/lib/auth'
import { isNetworkError, useOnline } from '@/lib/connection'
import { useReportingZone } from '@/lib/reporting-zone'
import { calendarDateIn } from '@/lib/zone'
import { AboutThis } from '@/components/about-this'
import { backTo } from '@/components/actions-menu'
import { useAnnounce } from '@/components/announcer'
import { NoReadBand, ReadOnlyBand } from '@/components/band'
import { Breadcrumb } from '@/components/breadcrumb'
import { Fact } from '@/components/facts'
import { DateText } from '@/components/formatted'
import { PageHeader } from '@/components/page-header'
import { UpdatedStamp, Unread } from '@/components/query-state'
import { RelativeTime, useNow } from '@/components/relative-time'
import { Skeleton } from '@/components/skeleton'
import { EmptyState, FailedState, StaleNotice } from '@/components/state-panels'
import { Button } from '@/components/ui/button'
import { bankDataKey } from '@/features/bank-data/api'
import { accessLeft, answer, type AnswerKind } from './answer'
import { NotEndedNotice, notEndedWords } from './access-not-ended'
import { connectionPath, connectionsKey, disconnect, refreshKey, useApplications, useConnections } from './api'
import { ConnectSheet } from './connect-sheet'
import { ConnectionCard, LEAD, NOT_CONNECTED, NotConnected } from './connection-card'
import { DisconnectDialog } from './connection-sheets'
import { DeleteBankSheet } from './delete-sheet'
import { byNeed, readBank, type Bank } from './diagnosis'
import type { BankConnection } from './types'

const WELL = {
  ok: 'bg-secondary text-secondary-foreground',
  off: 'bg-muted text-muted-foreground',
  stale: 'bg-status-stale-bg text-status-stale',
  error: 'bg-status-error-bg text-status-error',
}
const LOOK: Record<AnswerKind, { icon: LucideIcon; tone: keyof typeof WELL }> = {
  ok: { icon: CircleCheck, tone: 'ok' },
  off: { icon: Unplug, tone: 'off' },
  'needs-you': { icon: Link2Off, tone: 'error' },
  refused: { icon: OctagonX, tone: 'error' },
  behind: { icon: History, tone: 'stale' },
  'old-bank-date': { icon: History, tone: 'stale' },
  'bank-date-unknown': { icon: CircleHelp, tone: 'stale' },
  running: { icon: LoaderCircle, tone: 'off' },
  renew: { icon: CalendarClock, tone: 'stale' },
  'no-accounts': { icon: Landmark, tone: 'off' },
}

/** The first card: is my bank data current, and if not, what do I have to do? Beside it, the three dates behind it. */
function AnswerCard({ banks, more, canWrite }: { banks: Bank[]; more: boolean; canWrite: boolean }) {
  const now = useNow()
  const zone = useReportingZone()
  const a = answer(banks, { now, more, canWrite })
  const { icon: Icon, tone } = LOOK[a.kind]
  // "Oldest" is over the banks Ledger still fetches. With one bank its own card says the same, so the facts are left out.
  const on = banks.filter((b) => b.need !== 'off' && b.need !== 'unfinished')
  const first = (value: (b: Bank) => string | null | undefined) =>
    on
      .map((b) => ({ b, v: value(b) }))
      .filter((x): x is { b: Bank; v: string } => !!x.v)
      .sort((x, y) => x.v.localeCompare(y.v))[0]
  const fetched = first((b) => b.fetchedAt)
  const dated = first((b) => b.bankDate)
  const ends = first((b) => (b.c.status === 'active' ? b.c.consent_valid_until : undefined))
  return (
    <section aria-labelledby="bank-answer" data-answer={a.kind} className="@container rounded-card border border-border bg-surface px-[min(1rem,5vw)] py-4 shadow-card sm:p-5">
      <div className="grid gap-x-8 gap-y-4 @min-[52rem]:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] @min-[52rem]:items-center">
        <div className="flex flex-wrap items-start gap-x-3.5 gap-y-2">
          <span aria-hidden className={cn('grid size-11 shrink-0 place-items-center rounded-xl', WELL[tone])}>
            <Icon className={cn('size-5', a.kind === 'running' && 'motion-safe:animate-spin')} />
          </span>
          <div className="min-w-[min(11rem,100%)] flex-1">
            <h2 id="bank-answer" className="text-[length:min(1.25rem,10.5vw)] leading-7 font-semibold">
              {a.title}
            </h2>
            <ul className="mt-0.5 space-y-0.5 text-small text-muted-foreground [overflow-wrap:anywhere]">
              {a.lines.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </div>
        </div>
        {on.length > 1 && fetched && dated && (
          <dl className="grid gap-x-6 gap-y-3 border-t border-border pt-4 @min-[17rem]:grid-cols-2 @min-[30rem]:grid-cols-3 @min-[52rem]:border-t-0 @min-[52rem]:border-l @min-[52rem]:pt-0 @min-[52rem]:pl-8">
            <Fact label="Oldest fetch" sub={fetched.b.c.institution.name}>
              <RelativeTime value={fetched.v} />
            </Fact>
            <Fact label="Oldest bank date" sub={dated.b.c.institution.name}>
              <DateText value={dated.v} />
            </Fact>
            {ends && (
              <Fact label="Access ends first" sub={ends.b.c.institution.name} soon={ends.b.c.consent_expires_soon}>
                <DateText value={calendarDateIn(Date.parse(ends.v), zone)} /> <span className="font-normal whitespace-nowrap text-muted-foreground">{accessLeft(ends.b.c, now)}</span>
              </Fact>
            )}
          </dl>
        )}
      </div>
    </section>
  )
}

/**
 * Bank connections: whether the bank data is current and what the person has to do for it, then one card per bank with
 * its one action, the banks that need the person first (ADR-0113).
 */
export function ConnectionsPage() {
  const me = useMe()
  const qc = useQueryClient()
  const announce = useAnnounce()
  const online = useOnline()
  const zone = useReportingZone()
  const canRead = holds(me.data?.grants, 'connections:read')
  const canWrite = holds(me.data?.grants, 'connections:write')
  const list = useConnections(canRead)
  const apps = useApplications(canRead)
  const refreshing = useMutationState({ filters: { mutationKey: refreshKey, status: 'pending' }, select: (m) => m.state.variables as string })
  const [connecting, setConnecting] = useState(false)
  // The question is the page's, not the card's: once it is answered the bank leaves its card.
  const [ask, setAsk] = useState<{ b: Bank; trigger: HTMLElement | null; open: boolean; done?: boolean }>()
  const [deleting, setDeleting] = useState<{ b: Bank; trigger: HTMLElement | null }>()
  // What the server answered for disconnects that ended nothing at the bank. Each notice stays while its bank is listed.
  const [notEnded, setNotEnded] = useState<BankConnection[]>([])
  const notEndedRef = useRef<HTMLDivElement>(null)

  const appsOn = apps.data?.map((a) => a.name)
  const banks = list.data?.map((c) => readBank(c, { appsOn, zone, refreshing: refreshing.includes(c.id) })).sort(byNeed)
  const connect = (primary: boolean, id?: string) => (
    <Button id={id} data-command="connect" variant={primary ? 'default' : 'outline'} disabled={!online} onClick={() => setConnecting(true)}>
      <Plus aria-hidden className="size-4" />
      Connect a bank
    </Button>
  )

  const askToDisconnect = (b: Bank, trigger: HTMLElement | null) => setAsk({ b, trigger, open: true })
  // Balances and totals read before may no longer count. Marked stale they would still be shown as fresh until the new
  // answer is there, so they are dropped: Home, Accounts and Outlook show that they are loading.
  const dropBankData = () => {
    void qc.resetQueries({ queryKey: ['outlook'] })
    void qc.resetQueries({ queryKey: ['estimate'] })
    void qc.resetQueries({ queryKey: bankDataKey })
  }
  // An older list (its reload failed) keeps the notice; a bank that is deleted or connected again takes it away.
  const notices = notEnded.filter((n) => list.data?.some((c) => c.id === n.id && (c.version < n.version || c.status === 'disconnected')))

  let body
  // Without /me nothing is asked for, so the list would read as loading for good.
  if (!me.data) body = <Unread query={me} label="bank connections" />
  else if (!canRead) body = <NoReadBand grant="connections:read" what="bank connections" />
  else if (banks === undefined)
    body =
      !list.isPending ? (
        <FailedState title="Bank connections not loaded" error={list.error} onRetry={() => void list.refetch()}>
          Your banks may be fine: only this list could not be read.
        </FailedState>
      ) : (
        <Loading />
      )
  else
    body = (
      <div className="space-y-4">
        {list.isError && !list.isFetchNextPageError && <StaleNotice label="bank connections" updatedAt={list.dataUpdatedAt} offline={isNetworkError(list.error)} onRetry={() => void list.refetch()} />}
        {banks.length === 0 ? (
          <EmptyState id="no-connections" level={2} icon={Landmark} title="No bank connected yet" action={canWrite && connect(true)}>
            Connect a bank to see its balances and to let Ledger find payments for your commitments. Until then, commitments are tracked from your own records.
          </EmptyState>
        ) : (
          <>
            <AnswerCard banks={banks} more={list.hasNextPage} canWrite={canWrite} />
            {banks
              .filter((b) => b.need !== 'off')
              .map((b) => (
                <ConnectionCard key={b.c.id} b={b} canWrite={canWrite} onAsk={askToDisconnect} />
              ))}
            {list.hasNextPage && (
              <div className="space-y-2">
                {list.isFetchNextPageError && <FailedState title="More banks not loaded" error={list.error} />}
                <Button variant="outline" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                  {list.isFetchingNextPage ? 'Loading…' : 'Load more banks'}
                </Button>
              </div>
            )}
            <NotConnected
              banks={banks.filter((b) => b.need === 'off')}
              canWrite={canWrite}
              onDisconnect={askToDisconnect}
              onDelete={(b, trigger) => setDeleting({ b, trigger })}
              notices={
                notices.length > 0 && (
                  <div ref={notEndedRef} className={cn('scroll-mb-4 space-y-2 pb-4', LEAD)}>
                    {notices.map((c) => (
                      <NotEndedNotice key={c.id} c={c} />
                    ))}
                  </div>
                )
              }
            />
            <AboutThis>
              <p>
                Balances and transactions come from your bank as of the dates shown. Ledger cannot show anything newer, and a failed refresh never replaces data with zeros. You approve access at your bank: Ledger never asks for
                your bank login.
              </p>
              <p>Fetched is when Ledger last asked the bank. The bank date is the bank’s own date for the figure. They are often different.</p>
              <p>
                Balances by purpose are under{' '}
                <Link to="/accounts" className="text-link underline underline-offset-4">
                  Accounts
                </Link>
                . The Enable Banking applications and keys that Ledger connects through are under{' '}
                <Link to="/settings/bank-applications" className="text-link underline underline-offset-4">
                  Settings, Bank applications
                </Link>
                .
              </p>
            </AboutThis>
          </>
        )}
        <UpdatedStamp query={list} label="bank connections" className="block" />
      </div>
    )

  return (
    <div>
      <Breadcrumb>
        <Link to="/accounts">Accounts</Link>
      </Breadcrumb>
      <PageHeader
        title="Bank connections"
        description="Which banks Ledger may read, how current their data is, and what they need from you."
        // It leads only while no bank needs anything, so it never competes with a repair.
        actions={canWrite && banks && banks.length > 0 ? connect(banks.every((b) => b.need === 'off' || b.need === 'none'), 'connect-bank-button') : undefined}
      />
      {me.data && canRead && !canWrite && <ReadOnlyBand grant="connections:write" what="bank connections" />}
      {body}
      {connecting && <ConnectSheet onClose={() => setConnecting(false)} />}
      {deleting && (
        <DeleteBankSheet
          key={deleting.b.c.id}
          b={deleting.b}
          onClose={() => setDeleting(undefined)}
          focusInstead={() => {
            // The row and its ⋯ button go with the bank: the focus goes to the list it was in, or to the page when that is gone too.
            if (backTo(deleting.trigger)()) return true
            const target = document.getElementById(NOT_CONNECTED) ?? document.querySelector<HTMLElement>('main h1')
            if (target?.tagName === 'H1') target.tabIndex = -1
            target?.focus()
            return !!target
          }}
        />
      )}
      {ask && (
        <DisconnectDialog
          b={ask.b}
          open={ask.open}
          onOpenChange={(open) => setAsk((x) => x && { ...x, open })}
          version={(list.data?.find((c) => c.id === ask.b.c.id) ?? ask.b.c).version}
          standing={async () => {
            const now = await orGone(apiFetch<BankConnection>(connectionPath(ask.b.c.id)))
            const unfinished = ask.b.need === 'unfinished'
            if (now && now.status !== 'disconnected')
            {
              // The card behind the question shows what is said.
              void qc.invalidateQueries({ queryKey: connectionsKey })
              return { version: now.version, changed: unfinished ? changedSince('Not removed', 'this entry', 'It is still listed. Check it before you try again.') : changedSince('Not disconnected', 'this bank', 'It is still connected. Check it before you try again.') }
            }
            setAsk((x) => x && { ...x, done: true })
            dropBankData()
            void qc.invalidateQueries({ queryKey: connectionsKey })
            return { done: unfinished ? 'This entry is already removed.' : 'This bank is already disconnected.' }
          }}
          onConfirm={async () => {
            // The version on the page now. The dialog sends it only if it is the one it was asked about or has read and said.
            const latest = list.data?.find((c) => c.id === ask.b.c.id) ?? ask.b.c
            try {
              const answered = await disconnect(latest)
              setAsk((x) => x && { ...x, done: true })
              if (answered.session_not_ended) {
                setNotEnded((all) => [...all.filter((c) => c.id !== answered.id), answered])
                const until = answered.consent_valid_until ? calendarDateIn(Date.parse(answered.consent_valid_until), zone) : undefined
                announce(notEndedWords(answered.institution.name, until))
              } else {
                announce(`${ask.b.c.institution.name} ${ask.b.need === 'unfinished' ? 'removed' : 'disconnected'}. It is under Not connected.`)
              }
            } finally {
              dropBankData()
              await qc.invalidateQueries({ queryKey: connectionsKey })
            }
          }}
          onCloseAutoFocus={(e) => {
            // Its card and the button that asked are gone: the focus follows the bank to the Not connected heading.
            const target = ask.done && document.getElementById(NOT_CONNECTED)
            if (target) {
              e.preventDefault()
              target.focus()
              target.scrollIntoView?.({ block: 'nearest' })
              notEndedRef.current?.scrollIntoView?.({ block: 'nearest' })
            } else if (backTo(ask.trigger)()) e.preventDefault()
          }}
        />
      )}
    </div>
  )
}

const Loading = () => (
  <div data-state-panel role="status" className="clear-both space-y-4">
    <span className="sr-only">Loading bank connections…</span>
    <Skeleton className="h-24 w-full rounded-card" />
    <Skeleton className="h-48 w-full rounded-card" />
    <Skeleton className="h-48 w-full rounded-card" />
  </div>
)

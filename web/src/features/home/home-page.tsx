import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Info, RefreshCw } from 'lucide-react'
import { PageHeader } from '@/components/page-header'
import { AttentionStrip } from '@/components/attention-strip'
import { MoneyFitRow } from '@/components/money'
import { FailedState } from '@/components/state-panels'
import { DateText, TextWithAmounts } from '@/components/formatted'
import { formatAmount } from '@/lib/format'
import { SheetContent } from '@/components/sheet'
import { GuardedSheet } from '@/components/sheet-guard'
import { Button } from '@/components/ui/button'
import { NoReadBand } from '@/components/band'
import { useAnnounce } from '@/components/announcer'
import { useToast } from '@/components/toast'
import { useSaysMeUnread } from '@/components/me-unread'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { useOutlook } from '@/features/outlook/api'
import { useMonthSummary, manualPaymentsKey } from '@/features/month/api'
import { paymentUndo } from '@/features/month/undo'
import { PaymentPanel } from '@/features/month/payment-panel'
import { useWaitingSuggestions } from '@/features/matches/api'
import type { ManualPayment, MonthItem } from '@/features/month/types'
import { canReadAttention, useAttention } from '@/lib/attention'
import { DUE_RANGE_LIMIT, FETCHED_KEYS, PAYMENT_KEYS, refreshHome, useDueRange, useLatestTransactions } from './api'
import { attentionChips, earlierOverdue, endOfNextMonth, flowTileProps, isNotYetDue, longDate, nextDue, overdueRows, plural, staleBanks } from './home-model'
import { useApplicationOff } from '@/features/banking/application-off'
import { BalanceTile } from './balance-tile'
import { CommitmentsCard } from './commitments-card'
import { OutlookCard } from './outlook-card'
import { GoesOnCard, SalariesCard } from './estimate-cards'
import { useEstimate } from '@/features/estimate/api'
import { monthEnd } from '@/features/estimate/model'
import { cn } from '@/lib/utils'
import { LatestTransactions } from './latest-transactions'
import { SavingsTile } from './savings-tile'
import { MoneyFlowTile } from './money-flow-tile'
import { PurposesCard } from './purposes-card'
import { SpendingTile } from '@/features/spending/spending-tile'
import { useCashFlow } from '@/features/cash-flow/api'

/**
 * Home at "/" (spec v2 5, slice S1a): what needs attention, the bank balance as each bank reported it, this month's
 * commitments, the outlook and the latest bank transactions, and (S1b) savings and what is owed, money in and money out,
 * and the accounts by purpose. Each part loads and fails on its own (a failed outlook leaves the rest working), and each
 * is shown only with the grant it needs, so a read-only session never asks for what it may not read.
 */
export function HomePage() {
  const me = useMe()
  useSaysMeUnread(!me.data)
  // Home's parts depend on the grants and the reporting day, so they wait for /me; the page title does not.
  if (!me.data) {
    return (
      <div>
        <PageHeader title="Home" />
        {me.isPending ? (
          <p role="status" className="text-small text-muted-foreground">
            Loading Home…
          </p>
        ) : (
          <FailedState title="Home not loaded" error={me.error} onRetry={() => void me.refetch()} />
        )}
      </div>
    )
  }
  return <Home grants={me.data.grants} today={me.data.reporting.today} reporting={me.data.reporting.currency} />
}

function Home({ grants, today, reporting }: { grants: string[]; today: string; reporting: string | null }) {
  const qc = useQueryClient()
  const announce = useAnnounce()
  const toast = useToast()
  const online = useOnline()
  const canCommitments = holds(grants, 'commitments:read')
  const canWrite = holds(grants, 'commitments:write')
  const canBank = holds(grants, 'connections:read')
  const canAttention = canReadAttention(grants)
  const month = today.slice(0, 7)

  // The same query (key, staleTime, grant gate) as the shell's Review count, so both read one response.
  const attention = useAttention(grants)
  const bankConnections = useApplicationOff().all
  // The connections are polled while a refresh runs, the figures are not: they are read again when a bank's last run changes.
  const runs = bankConnections?.map((c) => [c.id, c.last_refresh_run?.id, c.last_refresh_run?.finished_at].join(' ')).join()
  const seenRuns = useRef(runs)
  useEffect(() => {
    if (runs === undefined) return
    if (seenRuns.current !== undefined && seenRuns.current !== runs) for (const queryKey of FETCHED_KEYS) void qc.invalidateQueries({ queryKey })
    seenRuns.current = runs
  }, [runs, qc])
  const outlook = useOutlook(undefined, undefined, undefined, canCommitments)
  // The same days as the Outlook opens with, so both read the same (ADR-0127).
  const canEstimate = canCommitments && holds(grants, 'income:read')
  const estimate = useEstimate(monthEnd(month), undefined, canEstimate)
  // Without a recorded income Home is what it was.
  const estimated = canEstimate && (estimate.data ? estimate.data.currencies.some((c) => c.incomes.length > 0) : true)
  const goesOn = estimated && canBank && (estimate.data?.balances_shown ?? true)
  const summary = useMonthSummary(month, {}, canCommitments)
  const range = useDueRange(today, endOfNextMonth(today), canCommitments)
  const latest = useLatestTransactions(canBank)
  // GET /cash-flow needs connections:read; the current month is the server's (its reporting day), like /me's.
  const cashFlow = useCashFlow(undefined, canBank)
  // GET /payment-matches needs commitments:read; without it the request would be a 403.
  const waiting = useWaitingSuggestions(canCommitments)

  const [refreshing, setRefreshing] = useState(false)
  const refresh = async () => {
    setRefreshing(true)
    try {
      await refreshHome(qc)
    } finally {
      setRefreshing(false)
      announce('Home refreshed')
    }
  }

  // The payment sheet: opened from a row's menu (that occurrence) or from the header (a choice of this month's unpaid ones).
  const [sheet, setSheet] = useState<{ item: MonthItem; chooser: boolean; trigger: HTMLElement | null } | null>(null)
  // Overdue first, then what falls due this month and next; each occurrence once.
  const unpaid = [...overdueRows(summary.data?.items, summary.data?.carried_in), ...(summary.data?.items ?? []).filter(isNotYetDue), ...nextDue(range.data, 50)].filter(
    (i, n, all) => all.findIndex((x) => x.id === i.id) === n,
  )
  // Said only when Home knows it. Months before this one count too: their overdue occurrences may have no row here.
  const known = !!summary.data && !!range.data && range.data.length < DUE_RANGE_LIMIT && !!outlook.data
  const nothing = known && unpaid.length === 0
  const earlier = nothing && earlierOverdue(outlook.data, month, []).length > 0
  const [asked, setAsked] = useState(false)
  if (asked && !nothing) setAsked(false)
  // Due before its commitment was created: unpaid and still recordable, but neither overdue nor listed here.
  const unrecorded =
    (outlook.data?.window.not_recorded_count ?? 0) > 0 ||
    (summary.data?.items ?? []).some((i) => i.payment.timing === 'not_recorded' && i.payment.status !== 'paid' && i.payment.status !== 'cancelled')
  const nothingText = unrecorded
    ? earlier
      ? 'A payment overdue from an earlier month, and one due before its commitment was created, are still unpaid. Record them in the Monthly view, on the month each was due in.'
      : 'A payment due before its commitment was created is still unpaid. Record it in the Monthly view, on the month it was due in.'
    : earlier
      ? 'Nothing is unpaid this month or next. A payment overdue from an earlier month is recorded on that month: follow its link under the commitments.'
      : 'There is no payment to record: nothing is overdue, and nothing is unpaid this month or next.'
  const saved = (payment: ManualPayment, item: MonthItem) => {
    // It can be answered after its Sheet was closed (ADR-0116): it then leaves the one that is open now alone.
    setSheet((now) => (now === sheet ? null : now))
    toast({
      title: `Payment recorded for ${item.commitment_name || 'the commitment'}`,
      description: (
        <>
          <span className="whitespace-nowrap">
            <TextWithAmounts text={`${formatAmount(payment.amount.amount)} ${payment.amount.currency}`} />
          </span>{' '}
          paid on <DateText value={payment.paid_on} />. Home shows it now.
        </>
      ),
      undo: paymentUndo(payment, () => Promise.all([...PAYMENT_KEYS, manualPaymentsKey(payment.occurrence_id)].map((queryKey) => qc.invalidateQueries({ queryKey }))), toast),
    })
  }

  const banks = new Set(outlook.data?.accounts.map((a) => a.connection_id)).size
  const description = [longDate(today), canBank && outlook.data ? (banks ? `bank data from ${plural(banks, 'bank')}` : 'no bank connected') : null].filter(Boolean).join(' · ')
  const chips = attentionChips(attention.data, canBank ? staleBanks(outlook.data, bankConnections) : [])

  return (
    <div>
      <PageHeader
        title="Home"
        description={description}
        actions={
          <>
            <Button variant="outline" onClick={() => void refresh()} disabled={refreshing || !online} title={!online ? 'Not available offline' : undefined}>
              <RefreshCw aria-hidden className={'size-4' + (refreshing ? ' motion-safe:animate-spin' : '')} />
              {refreshing ? 'Refreshing…' : 'Refresh'}
            </Button>
            {canWrite && (
              <Button
                data-command="record"
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                onClick={(e) => {
                  if (unpaid[0]) return setSheet({ item: unpaid[0], chooser: true, trigger: e.currentTarget })
                  setAsked(true)
                  announce(nothingText)
                }}
                // With nothing to pay it can still be pressed, by hand or by the palette, and says so.
                disabled={!online || (unpaid.length === 0 && !nothing)}
                aria-disabled={nothing || undefined}
                title={!online ? 'Not available offline' : !nothing ? undefined : unrecorded ? 'A payment due before its commitment was created is recorded in the Monthly view' : 'Nothing unpaid this month or next'}
              >
                Record a payment
              </Button>
            )}
          </>
        }
      />
      {asked && nothing && (
        <p data-testid="nothing-to-record" className="mb-4 flex items-start gap-2 rounded-xl border border-border bg-surface p-3 text-sm shadow-card">
          <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          {nothingText}
        </p>
      )}
      {!canBank && (
        <NoReadBand grant="connections:read" what="bank connections">
          Balances, accounts, money in and out and bank transactions are not shown.
        </NoReadBand>
      )}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 xl:grid-cols-24">
        {canAttention && (
          <AttentionStrip
            className="max-lg:order-3 lg:col-span-12 xl:col-span-24"
            chips={chips}
            loading={attention.isPending}
            failed={
              !attention.data && attention.isError ? (
                <FailedState title="Could not load what needs attention" error={attention.error} onRetry={() => void attention.refetch()} />
              ) : undefined
            }
          />
        )}
        {/* Desktop rows. Spec v2 5.2 draws Balance 5 · Savings 3 · Money in 2 · Money out 2 of 12; at xl the grid has 24
            columns and the row is Balance 6 · Savings 6 · Money in and out 12 together, so the two flow tiles are wide enough
            for their per-direction notes (C-UI-S1B-1) without pushing the commitments below the fold at 1440x900. Then
            commitments 14 · outlook 10, then accounts by purpose 10 · latest transactions 14 (the spec's 7 · 5 and 5 · 7).
            Between lg and xl the tiles take two rows of 12 (7 · 5, 6 · 6). Phones use the agreed order: Balance, Savings,
            attention, commitments, money in, money out, outlook, purposes, transactions. */}
        {canBank && canCommitments && (
          <BalanceTile className={cn('max-lg:order-1', goesOn ? 'lg:col-span-4 xl:col-span-8' : 'lg:col-span-7 xl:col-span-6')} query={outlook} reporting={reporting} canConnect={holds(grants, 'connections:write')} />
        )}
        {goesOn && <GoesOnCard className="max-lg:order-3 lg:col-span-8 xl:col-span-16" query={estimate} reporting={reporting} />}
        {canBank && canCommitments && <SavingsTile className={cn('max-lg:order-2', goesOn ? 'lg:col-span-4 xl:col-span-8' : 'lg:col-span-5 xl:col-span-6')} query={outlook} reporting={reporting} />}
        {canBank && (
          // One grid cell for both flow tiles: on phones they stay next to each other in the agreed order (5, 6).
          // The two figures share one size (MoneyFitRow), so Money in and Money out read as a pair at any text size.
          <div data-testid="flow-tiles" className={cn('grid grid-cols-1 gap-4 max-lg:order-5 lg:grid-cols-2', goesOn ? 'lg:col-span-8 xl:col-span-16' : 'lg:col-span-12 xl:col-span-12')}>
            <MoneyFitRow amounts={cashFlow.data ? (['in', 'out'] as const).map((k) => flowTileProps(cashFlow.data, k, reporting).lead?.amount.amount) : []}>
              <MoneyFlowTile kind="in" query={cashFlow} reporting={reporting} />
              <MoneyFlowTile kind="out" query={cashFlow} reporting={reporting} />
            </MoneyFitRow>
          </div>
        )}
        {canCommitments && (
          <CommitmentsCard
            className={cn('max-lg:order-4', estimated ? 'lg:col-span-6 xl:col-span-12' : 'lg:col-span-7 xl:col-span-14')}
            caveat={estimated}
            month={month}
            summary={summary}
            outlook={outlook}
            range={range}
            reporting={reporting}
            waiting={waiting}
            canWrite={canWrite}
            online={online}
            onRecord={(item, trigger) => setSheet({ item, chooser: false, trigger })}
          />
        )}
        {estimated && <SalariesCard className="max-lg:order-4 lg:col-span-6 xl:col-span-12" query={estimate} reporting={reporting} />}
        {canCommitments && !estimated && <OutlookCard className="max-lg:order-7 lg:col-span-5 xl:col-span-10" query={outlook} reporting={reporting} showBalances={canBank} />}
        {canBank && canCommitments && <PurposesCard className="max-lg:order-8 lg:col-span-5 xl:col-span-10" query={outlook} reporting={reporting} />}
        {canBank && <LatestTransactions className="max-lg:order-9 lg:col-span-7 xl:col-span-14" query={latest} outlook={outlook.data} />}
        {canBank && holds(grants, 'organisation:read') && <SpendingTile className="max-lg:order-6 lg:col-span-5 xl:col-span-10" month={month} />}
      </div>
      <GuardedSheet open={sheet !== null} onClose={() => setSheet(null)}>
        {sheet && (
          <SheetContent
            title="Record a payment"
            description="A payment you made. It counts only once the server confirms it, and you can undo it."
            focusInstead={() => {
              const t = sheet.trigger
              if (t && t.isConnected) {
                t.focus()
                return true
              }
              return false
            }}
          >
            <PaymentPanel
              variant="sheet"
              month={sheet.item.month}
              asOf={today}
              items={sheet.chooser ? unpaid : [sheet.item]}
              initialId={sheet.item.id}
              initialItem={sheet.item}
              chooser={sheet.chooser}
              invalidate={PAYMENT_KEYS}
              onClose={() => setSheet(null)}
              onSaved={saved}
            />
          </SheetContent>
        )}
      </GuardedSheet>
    </div>
  )
}

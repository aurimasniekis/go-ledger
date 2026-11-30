import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { PageHeader } from '@/components/page-header'
import { AttentionStrip } from '@/components/attention-strip'
import { FailedState } from '@/components/state-panels'
import { DateText } from '@/components/formatted'
import { Sheet, SheetContent } from '@/components/sheet'
import { Button } from '@/components/ui/button'
import { useAnnounce } from '@/components/announcer'
import { useToast } from '@/components/toast'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { formatAmount } from '@/lib/format'
import { useOutlook } from '@/features/outlook/api'
import { useMonthSummary, deletePayment, manualPaymentsKey } from '@/features/month/api'
import { PaymentPanel } from '@/features/month/payment-panel'
import { useWaitingSuggestions } from '@/features/matches/api'
import type { ManualPayment, MonthItem } from '@/features/month/types'
import { canReadAttention, useAttention } from '@/lib/attention'
import { PAYMENT_KEYS, refreshHome, useDueRange, useLatestTransactions } from './api'
import { attentionChips, endOfNextMonth, isNotYetDue, longDate, nextDue, overdueRows, plural, staleBanks } from './home-model'
import { BalanceTile } from './balance-tile'
import { CommitmentsCard } from './commitments-card'
import { OutlookCard } from './outlook-card'
import { LatestTransactions } from './latest-transactions'

/**
 * Home at "/" (spec v2 5, slice S1a): what needs attention, the bank balance as each bank reported it, this month's
 * commitments, the outlook and the latest bank transactions. Each part loads and fails on its own (a failed outlook
 * leaves the rest working), and each is shown only with the grant it needs, so a read-only session never asks for
 * what it may not read. Savings, Money in and Money out (S1b) take the slot the latest transactions hold for now.
 */
export function HomePage() {
  const me = useMe()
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
  const outlook = useOutlook(undefined, undefined, undefined, canCommitments)
  const summary = useMonthSummary(month, {}, canCommitments)
  const range = useDueRange(today, endOfNextMonth(today), canCommitments)
  const latest = useLatestTransactions(canBank)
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
  const undo = async (payment: ManualPayment) => {
    await deletePayment(payment)
    await Promise.all([...PAYMENT_KEYS, manualPaymentsKey(payment.occurrence_id)].map((queryKey) => qc.invalidateQueries({ queryKey })))
  }
  const saved = (payment: ManualPayment, item: MonthItem) => {
    setSheet(null)
    toast({
      title: `Payment recorded for ${item.commitment_name || 'the commitment'}`,
      description: (
        <>
          <span className="whitespace-nowrap">
            {formatAmount(payment.amount.amount)} {payment.amount.currency}
          </span>{' '}
          paid on <DateText value={payment.paid_on} />. Home shows it now.
        </>
      ),
      undo: () => undo(payment),
    })
  }

  const banks = new Set(outlook.data?.accounts.map((a) => a.connection_id)).size
  const description = [longDate(today), canBank && outlook.data ? (banks ? `bank data from ${plural(banks, 'bank')}` : 'no bank connected') : null].filter(Boolean).join(' · ')
  const chips = attentionChips(attention.data, canBank ? staleBanks(outlook.data) : [])

  return (
    <div>
      <PageHeader
        title="Home"
        description={description}
        actions={
          <>
            <Button variant="outline" onClick={() => void refresh()} disabled={refreshing}>
              <RefreshCw aria-hidden className={'size-4' + (refreshing ? ' motion-safe:animate-spin' : '')} />
              {refreshing ? 'Refreshing…' : 'Refresh'}
            </Button>
            {canWrite && (
              <Button
                onClick={(e) => unpaid[0] && setSheet({ item: unpaid[0], chooser: true, trigger: e.currentTarget })}
                disabled={!online || unpaid.length === 0}
                title={!online ? 'Not available offline' : unpaid.length === 0 ? 'Nothing unpaid this month or next' : undefined}
              >
                Record a payment
              </Button>
            )}
          </>
        }
      />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {canAttention && (
          <AttentionStrip
            className="max-lg:order-2 lg:col-span-12"
            chips={chips}
            loading={attention.isPending}
            failed={
              !attention.data && attention.isError ? (
                <FailedState title="Could not load what needs attention" error={attention.error} onRetry={() => void attention.refetch()} />
              ) : undefined
            }
          />
        )}
        {canBank && canCommitments && <BalanceTile className="max-lg:order-1 lg:col-span-5" query={outlook} reporting={reporting} canConnect={holds(grants, 'connections:write')} />}
        {/* S1b: Savings (3) · Money in (2) · Money out (2) take this slot; the latest transactions then move to the row under the outlook. */}
        {canBank && <LatestTransactions className="max-lg:order-5 lg:col-span-7" query={latest} outlook={outlook.data} />}
        {canCommitments && (
          <CommitmentsCard
            className="max-lg:order-3 lg:col-span-7"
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
        {canCommitments && <OutlookCard className="max-lg:order-4 lg:col-span-5" query={outlook} reporting={reporting} showBalances={canBank} />}
      </div>
      <Sheet open={sheet !== null} onOpenChange={(open) => !open && setSheet(null)}>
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
      </Sheet>
    </div>
  )
}

import { useEffect, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Landmark, Plus, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PageHeader } from '@/components/page-header'
import { SheetContent } from '@/components/sheet'
import { GuardedSheet } from '@/components/sheet-guard'
import { useToast } from '@/components/toast'
import { useAnnounce } from '@/components/announcer'
import { RelativeTime } from '@/components/relative-time'
import { DateText } from '@/components/formatted'
import { Money } from '@/components/money'
import { SEP } from '@/lib/format'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { isGone, mayBeSaved, maybeSavedText } from '@/lib/saves'
import { isVersionConflict } from '@/lib/optimistic-save'
import { PAYMENT_KEYS } from '@/features/home/api'
import { connectionsKey } from '@/features/banking/api'
import { useLeftOvers } from '@/features/commitments/due-dates'
import { PriceDialog, type PriceTarget } from '@/features/commitments/price-dialog'
import { useSuggestionsByOccurrence } from '@/features/matches/api'
import { ChooseSheet } from '@/features/matches/choose-sheet'
import { ORGANISE_LOSES, OrganisePanel } from '@/features/organisation/organise-panel'
import { useBucketFilter } from '@/features/organisation/bucket-filter'
import { useOrgFilters } from '@/features/organisation/org-filters'
import { PlanDetails, UndoneInstead, type PlanChange } from '@/features/deferrals/plan-details'
import { PlanForm } from '@/features/deferrals/plan-form'
import { PlanSummary } from '@/features/deferrals/plan-summary'
import { getPlan, undoPlan, useRefreshAfterPlanChange } from '@/features/deferrals/api'
import { effectText } from '@/features/deferrals/deferral'
import { manualPaymentsKey, undoStatusOverride, useMonthSummary } from './api'
import { markPaidUndo, overrideAgain, paymentUndo } from './undo'
import { monthLabel, monthOf, shiftMonth } from './month'
import { MonthBoard, OccurrenceFacts, OFFLINE_NOTE_ID, SuggestionPointer, type RowAction } from './month-board'
import { useBankLine } from './bank-line'
import { bankPaidCount, type Filter } from './month-model'
import { PaymentPanel } from './payment-panel'
import { ReplacedRecords } from './replaced-records'
import { OverrideForm } from './override-form'
import type { ManualPayment, MonthItem, MonthSummary } from './types'

/** Everything a payment or an override changes: every month (carried-in rows belong to two), the outlook and the attention counts. */
const CHANGED_KEYS = [['occurrences'], ...PAYMENT_KEYS]

type SheetState = { kind: Exclude<RowAction, 'undo-override' | 'choose' | 'price'> | 'record-any'; item: MonthItem; trigger: HTMLElement | null }

/**
 * The page description (spec v2 6.4): "Statuses as of 2026-11-18 · bank data current, fetched 18 h ago · 1 commitment
 * paid by a bank match". The bank part never calls a non-fresh state current.
 */
function Description({ data, now }: { data: MonthSummary; now: number }) {
  const bank = useBankLine(data.freshness.bank, now)!
  const matched = bankPaidCount(data.items)
  const parts = [
    <span key="as-of">
      Statuses as of <DateText value={data.as_of} />
    </span>,
    <span key="bank" data-testid="month-bank-line">
      {bank.text}
      {bank.fetchedAt ? (
        <>
          , fetched <RelativeTime value={bank.fetchedAt} now={now} />
        </>
      ) : null}
    </span>,
  ]
  if (bank.available) {
    parts.push(
      <span key="matched">
        {matched === 0 ? 'no bank matches this month' : matched + (matched === 1 ? ' commitment' : ' commitments') + ' paid by a bank match'}
      </span>,
    )
  }
  return <p>{parts.flatMap((x, n) => (n ? [<span key={'s' + n} aria-hidden>{SEP}</span>, x] : [x]))}</p>
}

/** The /month screen (spec v2 6.4, S3). Its one primary action is "Record a payment". */
export function MonthPage({ month }: { month: string }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const toast = useToast()
  const orgFilters = useOrgFilters('occurrences of commitments')
  const q = useMonthSummary(month, orgFilters.params)
  const online = useOnline()
  const me = useMe()
  const grants = me.data?.grants
  // Recording, planning and status overrides need commitments:write; without it they are not offered (the server refuses them).
  const canWrite = holds(grants, 'commitments:write')
  const canChoose = canWrite && holds(grants, 'connections:read')
  const waiting = useSuggestionsByOccurrence()
  const overdue = [...(q.data?.items ?? []), ...(q.data?.carried_in ?? [])].filter((i) => i.payment.timing === 'overdue' && i.payment.status !== 'paid')
  const leftOver = useLeftOvers(overdue)
  const bucketFilter = useBucketFilter()
  const refreshPlan = useRefreshAfterPlanChange()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  const [filter, setFilter] = useState<Filter>('all')
  const [sheet, setSheet] = useState<SheetState | null>(null)
  /** The occurrence whose payment is being chosen, in a Sheet of its own. */
  const [choosing, setChoosing] = useState<{ id: string; trigger: HTMLElement | null } | null>(null)
  /** The due date whose price the person says changed. */
  const [pricing, setPricing] = useState<PriceTarget | null>(null)
  /** What a failed undo of a plan left to say, since its Sheet was opened. `found`: the plan was read, and is undone. */
  const [failedUndo, setFailedUndo] = useState<{ item: string; plan: string; ours: boolean; found: boolean } | null>(null)
  /** Occurrences whose "Undo override" once got no answer: a later refusal does not say their status is as it was. */
  const unanswered = useRef(new Set<string>())
  const headerButton = useRef<HTMLButtonElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const current = me.data?.reporting?.today?.slice(0, 7) ?? monthOf(new Date())

  // Moving to another month is announced (focus stays on the Previous/Next button the user pressed).
  const announce = useAnnounce()
  const shown = useRef(month)
  useEffect(() => {
    if (shown.current === month) return
    shown.current = month
    announce('Showing ' + monthLabel(month) + '.')
  }, [month, announce])

  const go = (m: string) => {
    setSheet(null)
    void navigate({ to: '/month', search: { month: m } })
  }
  const all = [...(q.data?.items ?? []), ...(q.data?.carried_in ?? [])]
  const unpaid = all.filter((i) => i.payment.status !== 'paid' && i.payment.status !== 'cancelled').filter((i, n, a) => a.findIndex((x) => x.id === i.id) === n)
  // The row as the server last sent it, so a form never works on an old version.
  const latest = (i: MonthItem) => all.find((x) => x.id === i.id) ?? i
  const refetchChanged = () => Promise.all(CHANGED_KEYS.map((queryKey) => qc.invalidateQueries({ queryKey })))

  // A save can be answered after its Sheet was closed (ADR-0116): it then leaves the one that is open now alone.
  const closeThis = () => setSheet((now) => (now === sheet ? null : now))

  const paymentSaved = (payment: ManualPayment, item: MonthItem) => {
    closeThis()
    toast({
      title: 'Payment recorded for ' + (item.commitment_name || 'the commitment'),
      // Short, so the toast stays small on a phone: the month and the due date are on the screen behind it.
      description: (
        <>
          <span className="whitespace-nowrap">
            <Money amount={payment.amount.amount} currency={payment.amount.currency} size="inline" />
          </span>{' '}
          on <DateText value={payment.paid_on} />
        </>
      ),
      undo: paymentUndo(payment, () => Promise.all([refetchChanged(), qc.invalidateQueries({ queryKey: manualPaymentsKey(payment.occurrence_id) })]), toast),
    })
  }

  const planChanged = (c: PlanChange) => {
    closeThis()
    const name = c.item.commitment_name || c.item.commitment_id
    if (c.kind === 'undone') {
      toast({
        title: 'Plan undone',
        description: (
          <>
            {name} is planned in {monthLabel(c.item.month)} again, on its original due date <DateText value={c.item.due_date} />. Nothing was marked paid. The plan's history is kept.
          </>
        ),
      })
      return
    }
    toast({
      title: c.kind === 'created' ? 'Plan saved' : 'Plan changed',
      description: (
        <>
          {name}, originally due <DateText value={c.item.due_date} />, is planned for <DateText value={c.plan.planned_date} />. {effectText(c.item.month, c.plan.planned_date)} Nothing is marked paid.
        </>
      ),
      // The plan may have changed since (a fee, a revision elsewhere): undo reads the version the server holds now.
      undo: async () => {
        try {
          const now = await getPlan(c.plan.id)
          // An earlier try that went through, or somebody else: there is nothing left to send.
          if (now.state === 'undone') toast({ title: 'Plan undone', description: 'It is undone already, perhaps by an earlier try.' })
          else await undoPlan(now, null)
        } finally {
          await refreshPlan(c.plan.id)
        }
      },
    })
  }

  // The Sheet stays (its button says Saving…) until the month has been read again with the override in it.
  const overrideSaved = async (item: MonthItem, version: number) => {
    await refetchChanged()
    closeThis()
    const name = item.commitment_name || item.commitment_id
    toast({
      title: 'Marked ' + name + ' as paid',
      description: 'Set by you. The payments behind it stay as they are.',
      undo: markPaidUndo(item.id, version, refetchChanged, toast),
    })
  }

  // "Undo override" needs no form: the server restores the override it replaced (or the derived status). The toast's
  // Undo sets the same override again, with the reason the person gave.
  const undoOverride = async (item: MonthItem) => {
    const before = latest(item).payment.override
    const name = item.commitment_name || item.commitment_id
    try {
      const after = await undoStatusOverride(item.id, latest(item).version)
      await refetchChanged()
      toast({
        title: 'Override undone for ' + name,
        description: 'The status follows the payments and dates again.',
        undo: before ? overrideAgain(item.id, after.version, before, refetchChanged, toast) : undefined,
      })
    } catch (e) {
      await refetchChanged()
      const why = e instanceof Error ? e.message : 'The request failed.'
      if (mayBeSaved(e)) unanswered.current.add(item.id)
      toast(
        unanswered.current.has(item.id)
          ? { tone: 'error', title: 'Override undo not confirmed', description: maybeSavedText(why, 'The override may be undone: check the status before you try again.') }
          : // A refused version or a missing override says the row was old, not that the status is as it was.
            { tone: 'error', title: 'Override not undone', description: why + (isVersionConflict(e) || isGone(e) ? ' The status has been read again: check it on the row.' : ' The status is as it was.') },
      )
    }
  }

  const onAction = (action: RowAction, item: MonthItem, trigger: HTMLElement | null) => {
    if (action === 'undo-override') {
      void undoOverride(item)
      return
    }
    if (action === 'choose') {
      setSheet(null)
      setChoosing({ id: item.id, trigger })
      return
    }
    if (action === 'price') {
      setSheet(null)
      setPricing({ id: item.id, commitmentId: item.commitment_id, name: item.commitment_name || item.commitment_id, trigger })
      return
    }
    setFailedUndo(null)
    setSheet({ kind: action, item, trigger })
  }

  const item = sheet ? latest(sheet.item) : null
  const name = item ? item.commitment_name || item.commitment_id : ''
  const undo = item && failedUndo?.item === item.id ? failedUndo : null
  // A row carried into this month leaves it with its plan, and what stands for it is the row as it was.
  const planned = item?.deferral && !(undo?.found && undo.plan === item.deferral.id) ? item.deferral : null
  const carriedInto = item && item.month !== month ? month : undefined
  const sheetTitle: Record<SheetState['kind'], string> = {
    record: 'Record a payment',
    'record-any': 'Record a payment',
    plan: planned ? 'Manage the plan' : 'Plan a later date',
    'mark-paid': 'Mark ' + name + ' paid',
    organise: 'Organise ' + name,
    details: name,
  }
  const sheetDescription: Partial<Record<SheetState['kind'], string>> = {
    record: 'A payment you made. It counts only once the server confirms it, and you can undo it.',
    'record-any': 'A payment you made. It counts only once the server confirms it, and you can undo it.',
    plan: 'A plan changes when an amount is planned, not whether it is owed.',
    'mark-paid': 'A status you set over what the payments show, with your reason.',
    details: item ? 'Due ' + item.due_date + ', in ' + monthLabel(item.month) : undefined,
  }

  return (
    <section aria-labelledby="month-title">
      <PageHeader
        titleId="month-title"
        titleRef={headingRef}
        title={monthLabel(month)}
        description={q.data ? <Description data={q.data} now={now} /> : undefined}
        actions={
          <>
            <div role="group" aria-label="Month" className="flex min-w-0 flex-wrap gap-2">
              <Button variant="outline" size="icon" className="max-lg:size-11" onClick={() => go(shiftMonth(month, -1))} aria-label={'Previous month, ' + monthLabel(shiftMonth(month, -1))}>
                <ChevronLeft aria-hidden className="size-4" />
              </Button>
              <Button variant="outline" size="icon" className="max-lg:size-11" onClick={() => go(shiftMonth(month, 1))} aria-label={'Next month, ' + monthLabel(shiftMonth(month, 1))}>
                <ChevronRight aria-hidden className="size-4" />
              </Button>
              {month !== current && (
                <Button variant="outline" onClick={() => go(current)} aria-label={'Today, ' + monthLabel(current)}>
                  Today
                </Button>
              )}
            </div>
            {/* An icon button below sm (its name stays "Refresh"), so ‹ › ⟳ and the primary button share one row on a phone. */}
            <Button
              variant="outline"
              className="max-sm:size-11 max-sm:px-0"
              onClick={() => {
                void q.refetch()
                // The line under the title speaks of the bank connections, so they are read again too.
                void qc.invalidateQueries({ queryKey: connectionsKey })
              }}
              disabled={q.isFetching || !online}
              aria-describedby={online ? undefined : OFFLINE_NOTE_ID}
            >
              <RefreshCw aria-hidden className={'size-4' + (q.isFetching ? ' motion-safe:animate-spin' : '')} />
              <span className="max-sm:sr-only">{q.isFetching && q.data ? 'Refreshing…' : 'Refresh'}</span>
            </Button>
            {canWrite && (
              <Button
                ref={headerButton}
                onClick={(e) => unpaid[0] && setSheet({ kind: 'record-any', item: unpaid[0], trigger: e.currentTarget })}
                disabled={unpaid.length === 0 || !online}
                aria-describedby={online ? undefined : OFFLINE_NOTE_ID}
                title={q.data && unpaid.length === 0 ? (q.data.items.length > 0 ? 'Every occurrence this month is marked paid' : 'No occurrences fall due this month') : undefined}
              >
                <Plus aria-hidden className="size-4" />
                {/* "Record" on a phone when Today is shown too; the name stays "Record a payment". */}
                <span>
                  Record <span className={month !== current ? 'max-sm:sr-only' : undefined}>a payment</span>
                </span>
              </Button>
            )}
          </>
        }
      />
      <div className="space-y-4">
        {bucketFilter.control}
        {orgFilters.control}
        {orgFilters.active && (
          <p role="status" data-testid="month-filter-note" className="text-sm text-muted-foreground">
            {q.data?.filter ? q.data.filter.note : 'Filtering by ' + orgFilters.describe + '…'} The totals below cover only these commitments, not the whole month.
          </p>
        )}
        <MonthBoard
          month={month}
          status={q.status}
          data={q.data}
          error={q.error}
          isFetching={q.isFetching}
          dataUpdatedAt={q.dataUpdatedAt}
          now={now}
          onRetry={() => void q.refetch()}
          onAction={onAction}
          reporting={me.data?.reporting?.currency}
          canWriteCommitments={canWrite}
          canChoosePayment={canChoose}
          canOrganise={holds(grants, 'organisation:read')}
          offline={!online}
          waiting={waiting}
          leftOver={leftOver}
          visible={bucketFilter.visible}
          filterNote={bucketFilter.note}
          filter={filter}
          onFilter={setFilter}
        />
      </div>
      <GuardedSheet open={sheet !== null} onClose={() => setSheet(null)} losing={sheet?.kind === 'organise' ? ORGANISE_LOSES : undefined}>
        {sheet && item && (
          <SheetContent
            title={sheetTitle[sheet.kind]}
            description={sheetDescription[sheet.kind]}
            // Focus goes back to the row's button that opened it (the ⋯ trigger for a menu item), or to the page's
            // primary button, or to the month title when neither is left (every occurrence paid).
            focusInstead={() => {
              for (const el of [sheet.trigger, headerButton.current, headingRef.current]) {
                if (el && el.isConnected && !(el as HTMLButtonElement).disabled) {
                  el.focus()
                  return true
                }
              }
              return false
            }}
          >
            {(sheet.kind === 'record' || sheet.kind === 'record-any') && (
              <PaymentPanel
                variant="sheet"
                month={item.month}
                asOf={q.data?.as_of ?? item.due_date}
                items={sheet.kind === 'record-any' ? unpaid : unpaid.filter((u) => u.id === item.id)}
                initialId={item.id}
                initialItem={item}
                chooser={sheet.kind === 'record-any'}
                invalidate={CHANGED_KEYS}
                onClose={() => setSheet(null)}
                onSaved={paymentSaved}
              />
            )}
            {sheet.kind === 'plan' &&
              (planned ? (
                <div className="space-y-4">
                  <PlanSummary plan={planned} ownMonth={item.month} notRecorded={item.payment.timing === 'not_recorded'} />
                  <PlanDetails
                    key={item.id}
                    item={item}
                    plan={planned}
                    offline={!online}
                    onClose={() => setSheet(null)}
                    onChanged={planChanged}
                    onUndoUnanswered={() => setFailedUndo({ item: item.id, plan: planned.id, ours: true, found: false })}
                    onFoundUndone={() => setFailedUndo((was) => ({ item: item.id, plan: planned.id, ours: was?.plan === planned.id && was.ours, found: true }))}
                  />
                </div>
              ) : (
                <div className="space-y-4">
                  {undo && <UndoneInstead item={item} ours={undo.ours} />}
                  {item.payment.timing !== 'not_recorded' && <PlanForm key={item.id} item={item} offline={!online} onClose={() => setSheet(null)} onSaved={(plan, kind) => planChanged({ kind, plan, item })} />}
                </div>
              ))}
            {sheet.kind === 'mark-paid' && <OverrideForm item={item} offline={!online} onClose={() => setSheet(null)} onSaved={(v) => overrideSaved(item, v)} />}
            {sheet.kind === 'organise' && (
              <OrganisePanel objectType="commitment" objectId={item.commitment_id} subject={name} canWrite={holds(grants, 'organisation:write')} />
            )}
            {sheet.kind === 'details' && (
              <div className="space-y-4">
                <OccurrenceFacts item={item} carriedInto={carriedInto} />
                {item.deferral && <PlanSummary plan={item.deferral} ownMonth={item.month} notRecorded={item.payment.timing === 'not_recorded'} />}
                <ReplacedRecords occurrenceId={item.id} unmatchLink />
                {waiting?.get(item.id)?.length ? <SuggestionPointer item={item} suggestions={waiting.get(item.id)!} /> : null}
                {canChoose && unpaid.some((u) => u.id === item.id) && (
                  <div className="space-y-1.5 border-t border-border pt-4">
                    <Button variant="outline" disabled={!online} onClick={() => onAction('choose', item, sheet.trigger)}>
                      <Landmark aria-hidden className="size-4" />
                      Choose the payment…
                    </Button>
                    <p className="text-small text-muted-foreground">Pick the bank transaction that paid this, also one you rejected before.</p>
                  </div>
                )}
              </div>
            )}
          </SheetContent>
        )}
      </GuardedSheet>
      <PriceDialog target={pricing} onClose={() => setPricing(null)} focusAfter={() => headingRef.current} />
      {choosing && <ChooseSheet key={choosing.id} start={{ occurrenceId: choosing.id }} trigger={choosing.trigger} onClose={() => setChoosing(null)} />}
    </section>
  )
}

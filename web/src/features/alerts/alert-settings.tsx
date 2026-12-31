import { TextWithAmounts } from '@/components/formatted'
import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Bell, BellRing, CalendarClock, ChevronRight, CircleAlert, CircleX, Copy, FilePen, Gauge, RefreshCcwDot, Repeat, Sparkles, TrendingUp, Wallet, Banknote, type LucideIcon } from 'lucide-react'
import { AmountInput } from '@/components/amount-input'
import { Card, IconBox } from '@/components/card'
import { PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { Switch } from '@/components/switch'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { formatInstantUtc } from '@/lib/format'
import { usePagedList } from '@/lib/paged'
import { actionProblem, useSave } from '@/lib/saves'
import { attentionKey } from '@/lib/attention'
import { decisionsKey, dismissAlert } from '@/features/decisions/api'
import type { Alert } from '@/features/decisions/types'
import { SettingsGroupSection } from '@/features/settings/group-page'
import { alertKindsKey, saveAlertKind, useAlertKinds, type AlertKindState } from './api'

const ICON: Record<string, LucideIcon> = {
  budget_near: Gauge,
  budget_over: Gauge,
  unusual_payment: Banknote,
  low_balance: Wallet,
  charged_twice: Copy,
  unmatched_overdue: CircleAlert,
  commitment_due_soon: CalendarClock,
  commitment_amount_changed: TrendingUp,
  income_late: CalendarClock,
  income_different: Banknote,
  contract_ending: FilePen,
  recurring_found: Repeat,
  consent_expiring: CalendarClock,
  bank_refresh_failing: RefreshCcwDot,
  job_failing: CircleX,
  income_late: CalendarClock,
  income_different: Banknote,
  assistant_stopped: Sparkles,
}

const GROUPS: [AlertKindState['group'], string][] = [
  ['money', 'Money'],
  ['commitments', 'Commitments and contracts'],
  ['banks_and_ledger', 'Banks and Ledger'],
]

/** The choices offered for each kind's number; the value in force is always one of them. */
const CHOICES: Record<string, number[]> = {
  budget_near: [50, 60, 70, 75, 80, 90, 95],
  unusual_payment: [2, 3, 4, 5, 10],
  charged_twice: [1, 2, 3, 5, 7, 14],
  unmatched_overdue: [1, 2, 3, 5, 7, 14, 30],
  commitment_due_soon: [1, 2, 3, 5, 7, 14, 30],
  income_late: [1, 2, 3, 5, 7, 14, 30],
  income_different: [1, 5, 10, 15, 20, 25, 50],
  contract_ending: [14, 30, 60, 90, 180, 365],
  consent_expiring: [3, 7, 14, 30, 60],
  bank_refresh_failing: [12, 24, 48, 72, 168],
  job_failing: [1, 2, 3, 5, 10],
  income_late: [1, 2, 3, 5, 7, 14, 30],
  income_different: [1, 5, 10, 20, 25, 50, 100],
}

const unitWords = (unit: string, n: number) => (unit === 'percent' ? n + ' %' : n + ' ' + (n === 1 ? unit.replace(/s$/, '') : unit))

const SELECT =
  'mx-1 h-11 rounded-lg border border-border-control bg-surface px-2 text-small font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60 lg:h-8'

function Value({ k, disabled, save }: { k: AlertKindState; disabled: boolean; save: (patch: Record<string, unknown>) => void }) {
  const [typed, setTyped] = useState<{ amount?: string; currency?: string }>({})
  if (k.unit === 'amount') {
    const amount = typed.amount ?? k.amount ?? ''
    const currency = typed.currency ?? k.currency ?? ''
    // The two are one value: they are saved together, when both are left.
    const done = () => {
      const next = { amount: amount.trim(), currency: currency.trim().toUpperCase() }
      if (next.amount !== (k.amount ?? '') || next.currency !== (k.currency ?? '')) save(next)
      setTyped({})
    }
    return (
      <span className="inline-flex items-center gap-1 whitespace-nowrap" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && done()} onKeyDown={(e) => e.key === 'Enter' && done()}>
        <AmountInput
          as={Input}
          aria-label={`${k.title}: amount`}
          className="mx-1 inline-block h-11 w-28 text-right font-semibold lg:h-8"
          disabled={disabled}
          value={amount}
          onChange={(e) => setTyped({ ...typed, amount: e.target.value })}
        />
        <Input
          aria-label={`${k.title}: currency`}
          className="mr-1 inline-block h-11 w-16 px-2 text-center font-semibold uppercase lg:h-8"
          maxLength={3}
          autoComplete="off"
          disabled={disabled}
          value={currency}
          onChange={(e) => setTyped({ ...typed, currency: e.target.value })}
        />
      </span>
    )
  }
  if (!k.unit || k.value === null) return null
  const unit = k.unit
  const choices = [...new Set([...(CHOICES[k.kind] ?? []), k.value])].sort((a, b) => a - b)
  return (
    <select aria-label={`${k.title}: ${unit}`} className={SELECT} disabled={disabled} value={k.value} onChange={(e) => save({ [unit]: Number(e.target.value) })}>
      {choices.map((n) => (
        <option key={n} value={n}>
          {unitWords(unit, n)}
        </option>
      ))}
    </select>
  )
}

/** "Open now: 2", or when it was checked: never a claim that nothing is wrong. */
function Standing({ k }: { k: AlertKindState }) {
  if (!k.available) return <span>Not checked yet: what it watches is not here.</span>
  return (
    <>
      {k.open > 0 && (
        <span className="flex items-center gap-1.5 font-semibold text-status-upcoming">
          <BellRing aria-hidden className="size-4" />
          Open now: {k.open}
        </span>
      )}
      <span>
        {k.last_checked_at ? `Checked ${formatInstantUtc(k.last_checked_at)}` : 'Not checked since Ledger started'}
        {k.next_check_at && ` · next ${formatInstantUtc(k.next_check_at)}`}
      </span>
    </>
  )
}

function KindRow({ k, canWrite }: { k: AlertKindState; canWrite: boolean }) {
  const qc = useQueryClient()
  const online = useOnline()
  const save = useSave({
    what: `The alert “${k.title}”`,
    mutationFn: (patch: Record<string, unknown>) => saveAlertKind(k.kind, patch),
    onSettled: () => qc.invalidateQueries({ queryKey: alertKindsKey }),
  })
  const disabled = !canWrite || !online || save.isPending
  const [before, after = ''] = k.template.split('{value}')
  const id = 'alert-kind-' + k.kind
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 border-t border-border px-4 py-3 sm:px-5 xl:grid-cols-[auto_minmax(0,1fr)_15rem_8rem_auto] xl:items-center xl:gap-x-4">
      <IconBox icon={ICON[k.kind] ?? Bell} />
      <div className="min-w-0">
        <h3 id={id} className={k.enabled ? 'font-semibold' : 'font-semibold text-muted-foreground'}>
          {k.title}
        </h3>
        <p className="text-small leading-9 text-muted-foreground" title={k.cleared}>
          {before}
          {k.unit && <Value k={k} disabled={disabled} save={save.mutate} />}
          {after}
        </p>
        <p className="text-xs text-muted-foreground">{k.cleared}</p>
        {save.error && (
          <p role="alert" className="text-small text-status-error">
            {actionProblem(save.error, 'Check the value shown before you try again.')}
          </p>
        )}
      </div>
      <div className="col-start-2 row-start-2 flex flex-col gap-0.5 text-xs text-muted-foreground xl:col-start-3 xl:row-start-1">
        <Standing k={k} />
      </div>
      <select
        aria-label={`${k.title}: where it is told`}
        className={SELECT + ' col-start-2 row-start-3 mx-0 justify-self-start xl:col-start-4 xl:row-start-1'}
        disabled={disabled}
        value={k.pulse ? 'on' : 'off'}
        onChange={(e) => save.mutate({ pulse: e.target.value })}
      >
        <option value="off">App</option>
        <option value="on">App, Pulse</option>
      </select>
      <div className="col-start-3 row-start-1 xl:col-start-5">
        <Switch checked={k.enabled} disabled={disabled} labelledBy={id} onChange={(enabled) => save.mutate({ enabled })} />
      </div>
    </li>
  )
}

/** The newest open alerts, three at most; the rest are under Review. */
function OpenNow({ canWrite }: { canWrite: boolean }) {
  const qc = useQueryClient()
  const online = useOnline()
  const q = usePagedList<Alert>([...decisionsKey, 'alerts'], '/api/v1/alerts', { state: ['open'] })
  const dismiss = useSave({
    what: 'The dismissal',
    mutationFn: dismissAlert,
    onSettled: () => Promise.all([decisionsKey, attentionKey, alertKindsKey].map((queryKey) => qc.invalidateQueries({ queryKey }))),
  })
  const open = q.data ?? []
  if (open.length === 0) return null
  return (
    <section aria-labelledby="alerts-open-now" className="mb-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 id="alerts-open-now" className="font-semibold">
          Open now
        </h2>
        <Link to="/alerts" className="flex min-h-11 items-center text-small font-semibold text-link lg:min-h-8">
          All in Review <ChevronRight aria-hidden className="size-4" />
        </Link>
      </div>
      {dismiss.error && (
        <p role="alert" className="mb-2 text-small text-status-error">
          {actionProblem(dismiss.error, 'Check the list before you try again.')}
        </p>
      )}
      <ul className="grid gap-3 xl:grid-cols-3">
        {open.slice(0, 3).map((a) => (
          <li key={a.id}>
            <Card className="flex h-full gap-3 p-4">
              <IconBox icon={ICON[a.kind] ?? Bell} />
              <div className="min-w-0">
                <p className="text-small font-semibold">
                  <TextWithAmounts text={a.message} />
                </p>
                {canWrite && (
                  <Button variant="ghost" size="sm" className="-ml-3 min-h-11 lg:min-h-8" disabled={!online || dismiss.isPending} onClick={() => dismiss.mutate(a.id)}>
                    Dismiss
                  </Button>
                )}
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Settings › Alerts (ADR-0125): each kind as one sentence with its limit in it, and a switch. */
export function AlertSettingsPage() {
  const me = useMe()
  const grants = me.data?.grants
  const reads = holds(grants, 'decisions:read')
  const q = useAlertKinds(reads)
  return (
    <div>
      <PageHeader title="Alerts" titleId="settings-title" description="When Ledger tells you something, and where. It checks every alert interval and after each bank refresh that stored something." />
      {reads && (
        <>
          <OpenNow canWrite={holds(grants, 'decisions:write')} />
          <QueryState query={q} label="alerts" stamp="none">
            {(kinds) => (
              <div className="space-y-4">
                {GROUPS.map(([group, title]) => (
                  <Card key={group}>
                    <h2 className="px-4 py-3 font-semibold sm:px-5">{title}</h2>
                    <ul>
                      {kinds
                        .filter((k) => k.group === group)
                        .map((k) => (
                          <KindRow key={k.kind} k={k} canWrite={holds(grants, 'settings:write')} />
                        ))}
                    </ul>
                  </Card>
                ))}
              </div>
            )}
          </QueryState>
        </>
      )}
      <SettingsGroupSection name="alerts" />
    </div>
  )
}

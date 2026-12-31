import { useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Banknote, Plus } from 'lucide-react'
import { ActionsMenu, backTo } from '@/components/actions-menu'
import { NoReadBand } from '@/components/band'
import { Card, IconBox } from '@/components/card'
import { Chip } from '@/components/chips'
import { DateText } from '@/components/formatted'
import { Money } from '@/components/money'
import { PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { EmptyState } from '@/components/state-panels'
import { Button } from '@/components/ui/button'
import { holds, useMe } from '@/lib/auth'
import { cn } from '@/lib/utils'
import { About } from '@/features/estimate/chips'
import { monthEnd } from '@/features/estimate/model'
import { useIncomeDays, useIncomeEntries } from './api'
import { DayState } from './day-state'
import { DeleteIncomeDialog, EndIncomeDialog } from './end-income'
import { EditIncomeSheet } from './edit-sheet'
import { CommitmentsSwitch } from './income-switch'
import { dayOfMonth, entryComes, incomeIds, isSplit, monthName } from './model'
import { Offers } from './offers'
import type { IncomeEntry, IncomeDay } from './types'
import { WhichOneSheet } from './which-one'

type Open = { what: 'edit' | 'end' | 'delete'; income: IncomeEntry; trigger: HTMLElement | null } | { what: 'which'; day: IncomeDay; trigger: HTMLElement | null }

const COLS = 'lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1.3fr)_7rem_9.5rem_10.5rem_2rem]'

/** /commitments/income (ADR-0126): the money the person expects, what Ledger found, and what became of this month's. */
export function IncomePage() {
  const me = useMe()
  const grants = me.data?.grants
  const canRead = holds(grants, 'income:read')
  const canWrite = holds(grants, 'income:write')
  const today = me.data?.reporting?.today
  const month = today?.slice(0, 7)
  const q = useIncomeEntries(canRead)
  const days = useIncomeDays(month ? { from: month + '-01', to: monthEnd(month) } : {}, canRead && !!month)
  const [open, setOpen] = useState<Open | null>(null)
  const close = () => setOpen(null)
  return (
    <section aria-labelledby="income-title">
      <PageHeader
        titleId="income-title"
        title="Expected income"
        description="Money you expect to come in. Ledger links the real payment when it arrives, and never counts one twice."
        actions={
          <>
            <CommitmentsSwitch on="income" />
            {canWrite && (
              <Button asChild>
                <Link to="/commitments/income/new">
                  <Plus aria-hidden className="size-4" />
                  Add expected income
                </Link>
              </Button>
            )}
          </>
        }
      />
      {me.data && !canRead ? (
        <NoReadBand grant="income:read" what="expected income" />
      ) : (
        <div className="space-y-4">
          <Offers enabled={canRead && holds(grants, 'banking:read')} canWrite={canWrite} today={today} />
          <QueryState query={q} label="expected income">
            {(items) =>
              items.length === 0 ? (
                <EmptyState
                  id="income-empty"
                  level={2}
                  icon={Banknote}
                  title="No expected income yet"
                  action={
                    canWrite ? (
                      <Button asChild>
                        <Link to="/commitments/income/new">Add expected income</Link>
                      </Button>
                    ) : undefined
                  }
                >
                  Record a salary or another regular payment, and the outlook estimates your balance day by day. Ledger offers one here once it sees it come in at least three times.
                </EmptyState>
              ) : (
                <>
                  {days.isError && (
                    <p role="alert" className="text-small">
                      Could not load what became of this month’s income, so that column shows “—”.{' '}
                      <button type="button" className="font-medium text-link underline" onClick={() => void days.refetch()}>
                        Try again
                      </button>
                    </p>
                  )}
                  <List items={items} days={days.data?.items} pending={days.isPending} failed={days.isError} month={month} today={today} canWrite={canWrite} onOpen={setOpen} />
                </>
              )
            }
          </QueryState>
        </div>
      )}
      {open?.what === 'edit' && <EditIncomeSheet income={open.income} focusBack={backTo(open.trigger)} onClose={close} onEnd={today && !open.income.end_date ? () => setOpen({ ...open, what: 'end' }) : undefined} />}
      {open?.what === 'which' && <WhichOneSheet day={open.day} focusBack={backTo(open.trigger)} onClose={close} />}
      {open?.what === 'end' && today && <EndIncomeDialog income={open.income} today={today} open onClose={close} />}
      <DeleteIncomeDialog income={open?.what === 'delete' ? open.income : undefined} onClose={close} />
    </section>
  )
}

function List({ items, days, pending, failed, month, today, canWrite, onOpen }: { items: IncomeEntry[]; days?: IncomeDay[]; pending: boolean; failed: boolean; month?: string; today?: string; canWrite: boolean; onOpen: (o: Open) => void }) {
  const far = '9999'
  const sorted = [...items].sort((a, b) => ((a.next?.expected_date ?? far) < (b.next?.expected_date ?? far) ? -1 : 1))
  return (
    <Card className="overflow-hidden">
      <div aria-hidden className={cn('hidden border-b border-border px-5 py-2.5 text-label font-semibold tracking-wider text-muted-foreground uppercase lg:grid lg:gap-4', COLS)}>
        <span>Name</span>
        <span>Comes</span>
        <span>Next</span>
        <span>{month ? monthName(month) : 'This month'}</span>
        <span className="text-right">Usual amount</span>
        <span />
      </div>
      <ul aria-label="Expected income" data-testid="income-list" className="divide-y divide-border">
        {sorted.map((i) => {
          const day = days && month ? dayOfMonth(days, incomeIds(i), month) : undefined
          const ended = !!i.end_date && !!today && i.end_date < today
          const state: ReactNode = day ? (
            day.questions.length > 0 && canWrite ? (
              <button type="button" onClick={(e) => onOpen({ what: 'which', day, trigger: e.currentTarget })} aria-label={'Which payment is ' + i.name + '?'} className="inline-flex items-center rounded-chip focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-lg:min-h-11">
                <DayState day={day} />
              </button>
            ) : (
              <DayState day={day} />
            )
          ) : pending ? (
            <span className="text-muted-foreground">…</span>
          ) : failed ? (
            <span className="text-muted-foreground">
              <span aria-hidden>—</span>
              <span className="sr-only">Not loaded</span>
            </span>
          ) : (
            <Chip>{ended ? 'Ended' : 'None this month'}</Chip>
          )
          const next = i.next ? (
            <span className="whitespace-nowrap">
              <DateText value={i.next.expected_date} />
            </span>
          ) : (
            'Nothing more'
          )
          const when = entryComes(i)
          // A salary in parts opens under the first of them.
          const page = { id: isSplit(i) ? i.parts[0]!.income_id : i.id }
          return (
            <li key={i.id} data-income={i.id} className={cn('flex items-start gap-3 px-4 py-3 lg:grid lg:items-center lg:gap-4 lg:px-5', COLS)}>
              <div className="flex min-w-0 flex-1 items-start gap-3 lg:items-center">
                <IconBox icon={Banknote} size="md" className="bg-status-paid-bg text-status-paid max-[22rem]:hidden" />
                <div className="min-w-0">
                  <Link to="/commitments/income/$id" params={page} className="block rounded-sm text-sm leading-5 font-semibold [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                    {i.name}
                  </Link>
                  <p className="text-xs text-muted-foreground">{i.account ? i.account.name : i.account_id ? 'An account' : 'No account, not counted'}</p>
                  <p className="text-xs text-muted-foreground lg:hidden">
                    {when} · next {i.next ? next : 'none'}
                  </p>
                </div>
              </div>
              <span className="text-small text-muted-foreground max-lg:hidden">{when}</span>
              <span className="text-small tabular-nums max-lg:hidden">{next}</span>
              <span className="max-lg:hidden">{state}</span>
              <span className="flex max-w-[50%] flex-col items-end gap-1 text-right lg:max-w-none">
                <span className="text-sm">
                  {i.amount_kind === 'about' && <About />}
                  <Money amount={i.amount.amount} currency={i.amount.currency} />
                </span>
                <span className="lg:hidden">{state}</span>
              </span>
              <ActionsMenu
                id={'income-menu-' + i.id}
                name={i.name}
                className="-my-2 max-lg:-mr-2 lg:my-0"
                actions={[
                  { key: 'open', label: 'Open', link: <Link to="/commitments/income/$id" params={page}>Open</Link> },
                  ...(canWrite
                    ? [
                        { key: 'edit', label: 'Change', onSelect: (trigger: HTMLElement | null) => onOpen({ what: 'edit', income: i, trigger }) },
                        { key: 'delete', label: 'Delete…', destructive: true, apart: true, onSelect: (trigger: HTMLElement | null) => onOpen({ what: 'delete', income: i, trigger }) },
                      ]
                    : []),
                ]}
              />
            </li>
          )
        })}
      </ul>
    </Card>
  )
}

import { useState, type FormEvent } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ChartColumn, Pencil, Plus, X } from 'lucide-react'
import { AmountInput } from '@/components/amount-input'
import { Card, Section } from '@/components/card'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { Money } from '@/components/money'
import { PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { EmptyState } from '@/components/state-panels'
import { Meter } from '@/components/charts'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { splitErrors } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { formatAmount } from '@/lib/format'
import { useGhost } from '@/lib/ghost'
import { useSave } from '@/lib/saves'
import { monthLabel } from '@/features/month/month'
import { useAllDefinitions } from '@/features/organisation/api'
import { budgetsPrefix, changeBudget, createBudget, deleteBudget, useBudgets, useInvalidate, useSpending } from '@/features/spending/api'
import { monthName, size } from '@/features/spending/model'
import { MonthNav, SpendingTabs } from '@/features/spending/parts'
import { useMonth } from '@/features/spending/spending-page'
import type { Budget, BudgetPage } from '@/features/spending/types'
import { BudgetMeter, budgetName, StateChip, todayMarker } from './budget-row'
import { NotifySwitch } from './notify-switch'
import { CategoryMark } from '@/components/marks'

export interface BudgetsSearch {
  month?: string
  /** The budget whose panel is open. */
  edit?: string
  /** A category to add a budget for, or "new". */
  add?: string
}

export function BudgetsPage(search: BudgetsSearch) {
  const me = useMe()
  if (!me.data) return <QueryState query={me} label="Budgets">{() => null}</QueryState>
  return <Budgets {...search} today={me.data.reporting.today} grants={me.data.grants} reporting={me.data.reporting.currency} />
}

function Totals({ page }: { page: BudgetPage }) {
  const first = page.items.find((b) => b.standing)?.standing
  return (
    <>
      {page.totals.map((t) => {
        const left = first ? first.days - first.days_passed : 0
        return (
          <Card key={t.currency} className="p-4 sm:p-5">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="@container min-w-0 flex-1 max-sm:basis-full">
                <h2 className="text-xs font-medium text-muted-foreground">Spent of all budgets</h2>
                <Money amount={t.used.amount} currency={t.currency} size="hero" />
              </div>
              <dl className="flex flex-wrap gap-x-6 gap-y-2">
                <div>
                  <dt className="text-xs text-muted-foreground">Budgets together</dt>
                  <dd>
                    <Money amount={t.amount.amount} currency={t.currency} size="stat" />
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{left > 0 ? `Left, ${left} ${left === 1 ? 'day' : 'days'} to go` : 'Left'}</dt>
                  <dd>
                    <Money amount={t.left.amount} currency={t.currency} size="stat" />
                  </dd>
                </div>
              </dl>
            </div>
            <Meter className="mt-3" value={size(t.used)} max={size(t.amount)} color="var(--chart-1)" marker={first ? todayMarker(first) : undefined} />
            {first && todayMarker(first) !== undefined && (
              <p className="mt-2 text-xs text-muted-foreground">
                The line is today: {first.days_passed} of {first.days} days have passed.
              </p>
            )}
          </Card>
        )
      })}
    </>
  )
}

/** Fullest first. */
const share = (b: Budget) => (b.standing && b.amount ? size(b.standing.used) / (size(b.amount) || 1) : -1)

function Budgets({ month: asked, edit, add, today, grants, reporting }: BudgetsSearch & { today: string; grants: string[]; reporting: string | null }) {
  useGhost()
  const navigate = useNavigate()
  const { month, max } = useMonth(asked, today)
  const query = useBudgets(month)
  const canWrite = holds(grants, 'organisation:write')
  const go = (search: BudgetsSearch) => void navigate({ to: '/spending/budgets', search: { month, ...search }, replace: true })
  const close = () => go({})

  return (
    <div className="space-y-4">
      <PageHeader
        title="Budgets"
        description="What you want to spend in a month, per category or label. A budget is a limit you set, not money set aside or safe to spend."
        actions={
          <>
            <SpendingTabs current="budgets" month={month} />
            <MonthNav month={month} max={max} onChange={(m) => go({ month: m })} />
          </>
        }
      />
      <QueryState query={query} label="budgets" stamp="none">
        {(page) => {
          const editing = page.items.find((b) => b.id === edit)
          const rows = [...page.items].sort((a, b) => share(b) - share(a))
          const panel = canWrite && (editing || add)
          return (
            <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
              <div className={panel ? 'min-w-0 space-y-4 max-lg:order-2 lg:col-span-8' : 'min-w-0 space-y-4 lg:col-span-12'}>
                <Totals page={page} />
                {rows.length === 0 ? (
                  <EmptyState
                    id="no-budgets"
                    level={2}
                    icon={ChartColumn}
                    title="No budgets yet"
                    action={canWrite && <Button onClick={() => go({ add: 'new' })}>Add a budget</Button>}
                  >
                    A budget is what you want to spend in a month on a category or a label. Each shows here how much of it is used, with a line for today.
                  </EmptyState>
                ) : (
                  <Section
                    title="Your budgets"
                    flush
                    action={
                      canWrite && (
                        <Button variant="outline" size="sm" onClick={() => go({ add: 'new' })}>
                          <Plus aria-hidden className="size-4" />
                          Add a budget
                        </Button>
                      )
                    }
                  >
                    <ul data-testid="budgets" className="divide-y divide-border border-t border-border">
                      {rows.map((b) => (
                        <li key={b.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-3 sm:px-5 xl:grid-cols-[auto_minmax(8rem,1fr)_minmax(10rem,2fr)_minmax(10rem,auto)_10rem_auto]">
                          <CategoryMark category={b.category ?? b.label ?? { name: '?' }} />
                          <p className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">
                            {budgetName(b)}
                            {b.label && <span className="ml-1 text-xs font-normal text-muted-foreground">label</span>}
                          </p>
                          <BudgetMeter budget={b} className="col-span-3 max-xl:order-4 xl:col-span-1" />
                          <p className="col-span-2 text-sm text-muted-foreground tabular-nums max-sm:col-span-3 max-xl:order-5 xl:col-span-1 xl:justify-self-end">
                            {b.amount ? (
                              <>
                                {b.standing && <span className="font-semibold text-foreground">{formatAmount(b.standing.used.amount)} </span>}
                                {b.standing ? 'of ' : ''}
                                {formatAmount(b.amount.amount)} {b.currency}
                              </>
                            ) : (
                              'No amount this month'
                            )}
                          </p>
                          <div className="min-w-0 max-sm:col-span-3 max-xl:order-6 max-xl:justify-self-end">{b.standing && <StateChip standing={b.standing} />}</div>
                          {canWrite && (
                            <Button variant="ghost" size="icon" className="max-xl:order-3 max-xl:justify-self-end" aria-label={'Change the budget for ' + budgetName(b)} onClick={() => go({ edit: b.id })}>
                              <Pencil aria-hidden className="size-4" />
                            </Button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </Section>
                )}
              </div>
              {panel && (
                <div className="max-lg:order-1 lg:col-span-4">
                  <Panel key={editing?.id ?? add} budget={editing} preset={add} month={month} reporting={reporting} taken={page.items} onClose={close} />
                </div>
              )}
            </div>
          )
        }}
      </QueryState>
    </div>
  )
}

function Panel({ budget, preset, month, reporting, taken, onClose }: { budget?: Budget; preset?: string; month: string; reporting: string | null; taken: Budget[]; onClose: () => void }) {
  useGhost()
  const invalidate = useInvalidate()
  const categories = useAllDefinitions('category', 'false', !budget)
  const labels = useAllDefinitions('label', 'false', !budget)
  const [target, setTarget] = useState(preset && preset !== 'new' ? 'category:' + preset : '')
  const [amount, setAmount] = useState(budget?.amount?.amount ?? '')
  const [notify, setNotify] = useState(budget?.notify ?? true)
  // What the person typed; until then the budget's, the reporting currency, or the one they spend in.
  const [typed, setCurrency] = useState<string>()
  const spending = useSpending(month, month, 'category', !budget && !reporting)
  const currency = typed ?? budget?.currency ?? reporting ?? taken[0]?.currency ?? spending.data?.currencies[0]?.currency ?? ''
  const [removing, setRemoving] = useState(false)
  const done = async () => {
    await invalidate(budgetsPrefix)
    onClose()
  }
  const save = useSave({
    what: 'A budget',
    mutationFn: async () => {
      const money = { amount: amount.trim(), currency: currency.trim().toUpperCase() }
      if (budget) return changeBudget(budget.id, budget.version, { from_month: month, amount: money, notify })
      const [kind, id] = target.split(':')
      return createBudget({ ...(kind === 'label' ? { label_id: id } : { category_id: id }), from_month: month, amount: money, notify })
    },
    onSuccess: done,
  })
  const stop = useSave({ what: 'The end of a budget', mutationFn: () => changeBudget(budget!.id, budget!.version, { from_month: month, amount: null }), onSuccess: done })
  const errors = splitErrors(save.error ?? stop.error, ['amount', 'category_id', 'label_id'])
  const has = (kind: 'category' | 'label', id: string) => taken.some((b) => (kind === 'category' ? b.category : b.label)?.id === id)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    save.mutate()
  }
  const title = budget ? budgetName(budget) : 'New budget'
  return (
    <Section
      title={title}
      action={
        <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose}>
          <X aria-hidden className="size-4" />
        </Button>
      }
    >
      <form onSubmit={submit} className="space-y-3">
        {budget?.standing && (
          <div className="flex flex-wrap items-center gap-3">
            <CategoryMark category={budget.category ?? budget.label ?? { name: '?' }} size="lg" />
            <p className="min-w-0 text-small text-muted-foreground">
              <Money amount={budget.standing.used.amount} currency={budget.currency} size="stat" /> spent in {monthName(month)}
            </p>
          </div>
        )}
        {!budget && (
          <Field label="For" name="target" error={errors.fields.category_id ?? errors.fields.label_id}>
            {(p) => (
              <Select {...p} required value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">Choose a category or a label</option>
                <optgroup label="Categories">
                  {categories.items.filter((d) => !has('category', d.id)).map((d) => (
                    <option key={d.id} value={'category:' + d.id}>
                      {d.name}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Labels">
                  {labels.items.filter((d) => !has('label', d.id)).map((d) => (
                    <option key={d.id} value={'label:' + d.id}>
                      {d.name}
                    </option>
                  ))}
                </optgroup>
              </Select>
            )}
          </Field>
        )}
        <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-2">
          <Field label="Each month" name="amount" error={errors.fields.amount} hint={`From ${monthLabel(month)}; earlier months keep theirs.`}>
            {(p) => <AmountInput as={Input} {...p} required value={amount} onChange={(e) => setAmount(e.target.value)} />}
          </Field>
          <Field label="Currency" name="currency">
            {(p) => <Input {...p} required maxLength={3} disabled={!!budget} value={currency} onChange={(e) => setCurrency(e.target.value)} />}
          </Field>
        </div>
        {budget?.average_used && (
          <div className="rounded-xl bg-muted p-3 text-small">
            <p>
              In the six months before, this was <span className="font-semibold">{formatAmount(budget.average_used.amount)}</span> on average.
            </p>
            <Button type="button" variant="outline" size="sm" className="mt-2 bg-surface" onClick={() => setAmount(budget.average_used!.amount)}>
              Use {formatAmount(budget.average_used.amount)}
            </Button>
          </div>
        )}
        <NotifySwitch checked={notify} onChange={setNotify} />
        <FormError message={errors.form} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={save.isPending}>
            Save
          </Button>
          {budget?.amount && (
            <Button type="button" variant="ghost" disabled={stop.isPending} onClick={() => stop.mutate()}>
              Stop from {monthName(month)}
            </Button>
          )}
          {budget && (
            <Button type="button" variant="ghost" onClick={() => setRemoving(true)}>
              Remove budget
            </Button>
          )}
        </div>
      </form>
      {budget && (
        <ConfirmDialog
          open={removing}
          onOpenChange={setRemoving}
          title="Remove this budget?"
          description="Its amounts for all months, past ones included, are deleted. To keep the past months, stop it instead."
          confirmLabel="Remove budget"
          destructive
          check="It is not known whether the budget was removed: check the list before you try again."
          onConfirm={async () => {
            await deleteBudget(budget.id, budget.version)
            await done()
          }}
        />
      )}
    </Section>
  )
}

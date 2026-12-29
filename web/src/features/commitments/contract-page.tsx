import { useState, type FormEvent, useLayoutEffect, useRef } from 'react'
import { Link } from '@tanstack/react-router'
import { Check, Pencil } from 'lucide-react'
import { AmountInput } from '@/components/amount-input'
import { Breadcrumb } from '@/components/breadcrumb'
import { Card, Section } from '@/components/card'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { DateInput } from '@/components/ui/date-input'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { Money } from '@/components/money'
import { PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { Amount, DateText } from '@/components/formatted'
import { Meter } from '@/components/charts'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { splitErrors } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { formatAmount, MONTH_NAMES } from '@/lib/format'
import { useGhost } from '@/lib/ghost'
import { useSave } from '@/lib/saves'
import { cn } from '@/lib/utils'
import { CONTRACT_KINDS } from '@/features/spending/contract-note'
import { AlertSettingLink } from '@/features/spending/alert-link'
import { contractKey, deleteContract, recurringPrefix, setContract, useContract, useInvalidate } from '@/features/spending/api'
import type { Contract, ContractFigures, ContractKind, ContractPayment, ContractPaymentStatus, Money as MoneyValue } from '@/features/spending/types'
import { useCommitment } from './api'
import { ContractHeading, daysUntil, PaidOn } from './contract-extras'
import type { Commitment } from './types'


/** "2 years 10 months". */
export function timeLeft(months: number, days: number): string {
  if (months <= 0) return days <= 0 ? 'ended' : days === 1 ? '1 day' : `${days} days`
  const y = Math.floor(months / 12)
  const m = months % 12
  return [y ? `${y} ${y === 1 ? 'year' : 'years'}` : '', m ? `${m} ${m === 1 ? 'month' : 'months'}` : ''].filter(Boolean).join(' ')
}

export function ContractPage({ id }: { id: string }) {
  const me = useMe()
  const commitment = useCommitment(id)
  const contract = useContract(id)
  return (
    <div className="space-y-4">
      <Breadcrumb current="Contract">
        <Link to="/commitments/$id" params={{ id }}>
          {commitment.data?.name ?? 'Commitment'}
        </Link>
      </Breadcrumb>
      <PageHeader title={commitment.data?.name ?? 'Contract'} actions={commitment.data && contract.data && <ContractHeading id={id} figures={contract.data.figures} />} />
      <QueryState query={commitment} label="the commitment" stamp="none">
        {(c) => (
          <QueryState query={contract} label="the contract" stamp="none">
            {(k) => <Loaded commitment={c} contract={k} canWrite={holds(me.data?.grants, 'commitments:write')} />}
          </QueryState>
        )}
      </QueryState>
    </div>
  )
}

function Loaded({ commitment, contract, canWrite }: { commitment: Commitment; contract: Contract | null; canWrite: boolean }) {
  const [editing, setEditing] = useState(false)
  const today = useMe().data?.reporting?.today
  if (!commitment.end_date)
    return (
      <Card className="p-4 text-small sm:p-5">
        A contract needs an end: give this commitment an end date first.{' '}
        <Link to="/commitments/$id" params={{ id: commitment.id }} className="font-medium text-link underline">
          Change the commitment
        </Link>
      </Card>
    )
  if (!contract || editing) {
    if (!canWrite) return <Card className="p-4 text-small sm:p-5">This commitment has no contract recorded, and your role cannot add one.</Card>
    return <ContractForm commitment={commitment} contract={contract} onDone={() => setEditing(false)} />
  }
  const figures = contract.figures
  return (
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
      <div className="min-w-0 space-y-4 lg:col-span-8">
        {figures && <Standing figures={figures} contract={contract} start={commitment.start_date} end={commitment.end_date} />}
        {figures && <Calendar payments={figures.payments} next={figures.next} />}
        {figures && <Recorded figures={figures} />}
      </div>
      <div className="space-y-4 lg:col-span-4">
        {figures?.next && (
          <Section title="Next payment" action={today && <span className="rounded-chip bg-muted px-2.5 py-1 text-xs font-semibold">{daysUntil(figures.next.date, today)}</span>}>
            <Money amount={figures.next.amount.amount} currency={figures.next.amount.currency} size="stat" />
            <p className="text-small text-muted-foreground">
              <DateText value={figures.next.date} />
            </p>
          </Section>
        )}
        <Section title="When it ends">
          <p className="text-small">
            {figures?.payments.length ? (
              <>
                The last payment is on <DateText value={figures.payments.at(-1)!.date} />.
              </>
            ) : null}
            {contract.final && (
              <>
                {' '}
                A closing or buy-out payment of <Amount amount={contract.final.amount} currency={contract.final.currency} className="font-semibold" /> comes on top of what is still to pay.
              </>
            )}
          </p>
          <AlertSettingLink kind="contract_ending">Reminder before a contract ends</AlertSettingLink>
        </Section>
        <Facts commitment={commitment} contract={contract} onEdit={canWrite ? () => setEditing(true) : undefined} />
      </div>
    </div>
  )
}

/** The latest payments recorded as made, each leading to the bank payments behind it. */
function Recorded({ figures: f }: { figures: ContractFigures }) {
  const paid = f.payments.filter((p) => p.status === 'paid' && p.occurrence_id).reverse()
  if (!paid.length) return null
  return (
    <Section title="Payments behind it" flush>
      <ul data-testid="contract-payments" className="divide-y divide-border border-t border-border">
        {paid.slice(0, 3).map((p) => (
          <li key={p.number}>
            <Link to="/matches" search={{ occurrence: p.occurrence_id!, view: 'confirmed' }} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-muted sm:px-5">
              <span>
                <span className="block text-sm font-semibold">
                  Payment {p.number} of {f.count}
                </span>
                <span className="block text-xs text-muted-foreground">
                  <PaidOn occurrence={p.occurrence_id!} due={p.date} />
                </span>
              </span>
              <Amount amount={p.amount.amount} currency={p.amount.currency} className="text-sm font-semibold" />
            </Link>
          </li>
        ))}
      </ul>
    </Section>
  )
}

function Standing({ figures: f, contract, start, end }: { figures: ContractFigures; contract: Contract; start: string; end: string | null }) {
  useGhost()
  const percent = Math.round(f.progress_permille / 10)
  const currency = f.paid.currency
  return (
    <Card className="p-4 sm:p-5">
      <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
        <div className="@container min-w-0 flex-1 basis-48">
          <h2 className="text-xs font-medium text-muted-foreground">Still to pay</h2>
          <Money amount={f.left.amount} currency={currency} size="hero" />
        </div>
        <div>
          <p className="text-xs text-muted-foreground">Paid so far</p>
          <Money amount={f.paid.amount} currency={currency} size="stat" />
          <p className="text-xs text-muted-foreground">
            {f.paid_count} of {f.count} payments
            {contract.deposit && `, and ${formatAmount(contract.deposit.amount)} at the start`}
          </p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">Time left</p>
          <p className="text-heading font-semibold">{timeLeft(f.months_left, f.days_left)}</p>
          {f.payments.length > 0 && (
            <p className="text-xs text-muted-foreground">
              last payment <DateText value={f.payments.at(-1)!.date} />
            </p>
          )}
        </div>
      </div>
      <Meter className="mt-4" value={f.progress_permille} max={1000} color="var(--chart-1)" />
      <p className="mt-1.5 flex flex-wrap justify-between gap-x-3 text-xs">
        <span className="text-muted-foreground">
          <DateText value={start} />
        </span>
        <span className="font-semibold">{percent} % paid</span>
        <span className="text-muted-foreground">{end && <DateText value={end} />}</span>
      </p>
      <ul className="mt-2 space-y-1 text-xs text-muted-foreground empty:hidden">
        {f.difference && !/^-?0+(\.0+)?$/.test(f.difference.amount) && (
          <li data-testid="total-differs">
            The total in the contract and the figures here differ by {formatAmount(f.difference.amount.replace(/^-/, ''))} {currency}: the contract says{' '}
            {contract.total && formatAmount(contract.total.amount)}, these payments come to {f.calculated_total && formatAmount(f.calculated_total.amount)}.
          </li>
        )}
        {f.unrecorded > 0 && <li>{f.unrecorded} payments before today have no record of having been paid.</li>}
        {f.marked_without_amount > 0 && <li>{f.marked_without_amount} payments are marked as paid without an amount; they count in full.</li>}
        {f.other_currency > 0 && <li>{f.other_currency} payments were recorded in another currency and are not added.</li>}
      </ul>
    </Card>
  )
}

const WORD: Record<ContractPaymentStatus, string> = { paid: 'Paid', paid_before: 'Paid before Ledger', open: 'No record', to_come: 'To come' }

/** An open payment with something recorded against it is partly paid, not without a record. */
const wordOf = (p: ContractPayment) => (p.status === 'open' && Number(p.outstanding.amount) < Number(p.amount.amount) ? 'Partly paid' : WORD[p.status])

/** The year stays in sight when the grid is moved sideways, as on a phone. */
const YEAR_COLUMN = 'sticky left-0 z-10 bg-surface pr-1'

/** Every payment as a year by month grid; a month with two shows both. */
function Calendar({ payments, next }: { payments: ContractPayment[]; next: ContractPayment | null }) {
  const years = [...new Set(payments.map((p) => p.month.slice(0, 4)))]
  // Where the contract stands now: its latest payment that is not still to come, else the next one.
  const present = [...payments].reverse().find((p) => p.status !== 'to_come') ?? next
  const box = useRef<HTMLDivElement>(null)
  // A grid wider than a phone opens with that payment in sight, not at January.
  useLayoutEffect(() => {
    const el = box.current
    const cell = el?.querySelector('[data-present]')
    if (!el || !cell || el.scrollWidth <= el.clientWidth) return
    const at = cell.getBoundingClientRect()
    // Centred in what the year column leaves free.
    const years = el.querySelector('tbody th')?.getBoundingClientRect().width ?? 0
    el.scrollLeft += at.left - el.getBoundingClientRect().left - years - (el.clientWidth - years - at.width) / 2
  }, [present?.number])
  return (
    <Section title="Every payment">
      <p className="mb-2 text-xs text-muted-foreground">A tick is paid, the outlined number is the next one, a plain number is still to come; ! has passed and is not paid in full.</p>
      <div ref={box} className="relative overflow-x-auto">
        <table className="w-full min-w-[32rem] border-separate border-spacing-1 text-label">
          <caption className="sr-only">Every payment of the contract by year and month</caption>
          <thead>
            <tr>
              <th scope="col" className={YEAR_COLUMN}>
                <span className="sr-only">Year</span>
              </th>
              {MONTH_NAMES.map((m) => (
                <th key={m} scope="col" className="font-medium text-muted-foreground">
                  <abbr title={m} className="no-underline">
                    {m.slice(0, 3)}
                  </abbr>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {years.map((y) => (
              <tr key={y}>
                <th scope="row" className={cn(YEAR_COLUMN, 'text-left font-semibold')}>
                  {y}
                </th>
                {MONTH_NAMES.map((name, i) => {
                  const month = `${y}-${String(i + 1).padStart(2, '0')}`
                  return (
                    <td key={name} className="p-0 text-center">
                      {payments
                        .filter((p) => p.month === month)
                        .map((p) => {
                          const isNext = next?.number === p.number
                          const late = p.status === 'open'
                          const paid = p.status === 'paid' || p.status === 'paid_before'
                          const word = isNext ? 'Next' : wordOf(p)
                          return (
                            <span
                              key={p.number}
                              data-status={isNext ? 'next' : p.status}
                              data-present={present?.number === p.number || undefined}
                              title={`Payment ${p.number}, ${p.date}: ${word}`}
                              className={cn(
                                'grid h-8 place-items-center rounded-lg border',
                                paid ? 'border-primary bg-primary text-primary-foreground' : isNext ? 'border-2 border-primary font-semibold' : late ? 'border-status-overdue text-status-overdue' : 'border-border text-muted-foreground',
                              )}
                            >
                              <span aria-hidden>{paid ? <Check className="size-3.5" /> : late ? `${p.number} !` : p.number}</span>
                              <span className="sr-only">
                                Payment {p.number}: {word}
                              </span>
                            </span>
                          )
                        })}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  )
}

function Facts({ commitment, contract, onEdit }: { commitment: Commitment; contract: Contract; onEdit?: () => void }) {
  const money = (m: MoneyValue) => <Amount amount={m.amount} currency={m.currency} className="font-semibold" />
  const rows: [string, React.ReactNode][] = [
    ['Kind', CONTRACT_KINDS[contract.kind]],
    ['Each time', money(commitment.amount)],
    ...(contract.signed_on ? [['Signed', <DateText key="s" value={contract.signed_on} />] as [string, React.ReactNode]] : []),
    ...(contract.deposit ? [['Paid at the start', money(contract.deposit)] as [string, React.ReactNode]] : []),
    ...(contract.paid_before ? [['Paid before Ledger', money(contract.paid_before)] as [string, React.ReactNode]] : []),
    ...(contract.total ? [['Total in the contract', money(contract.total)] as [string, React.ReactNode]] : []),
    ...(contract.figures?.calculated_total ? [['Total of these figures', money(contract.figures.calculated_total)] as [string, React.ReactNode]] : []),
    ['Runs', <span key="r"><DateText value={commitment.start_date} /> to <DateText value={commitment.end_date!} /></span>],
  ]
  return (
    <Section
      title="The contract"
      action={
        onEdit && (
          <Button variant="ghost" size="sm" onClick={onEdit}>
            <Pencil aria-hidden className="size-4" />
            Edit
          </Button>
        )
      }
    >
      <dl className="divide-y divide-border text-small">
        {rows.map(([name, value]) => (
          <div key={name} className="flex flex-wrap justify-between gap-2 py-2">
            <dt className="text-muted-foreground">{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </Section>
  )
}

const AMOUNTS = [
  ['total', 'Total in the contract', 'What it says is paid over its whole life.'],
  ['deposit', 'Paid at the start', 'A deposit or first payment.'],
  ['final', 'Closing payment', 'A final or buy-out payment.'],
  ['paid_before', 'Paid before Ledger', 'Instalments paid before your transactions start.'],
] as const

function ContractForm({ commitment, contract, onDone }: { commitment: Commitment; contract: Contract | null; onDone: () => void }) {
  const invalidate = useInvalidate()
  const [kind, setKind] = useState<ContractKind>(contract?.kind ?? 'fixed_term')
  const [signed, setSigned] = useState(contract?.signed_on ?? '')
  const [count, setCount] = useState(contract?.paid_before_count ? String(contract.paid_before_count) : '')
  const [amounts, setAmounts] = useState<Record<string, string>>(() => Object.fromEntries(AMOUNTS.map(([k]) => [k, contract?.[k]?.amount ?? ''])))
  const [removing, setRemoving] = useState(false)
  const currency = commitment.amount.currency
  const done = async () => {
    await invalidate(contractKey(commitment.id), recurringPrefix)
    onDone()
  }
  const save = useSave({
    what: 'A contract',
    mutationFn: () =>
      setContract(commitment.id, contract?.version, {
        kind,
        signed_on: signed || undefined,
        paid_before_count: count ? Number(count) : undefined,
        ...Object.fromEntries(Object.entries(amounts).map(([k, v]) => [k, v.trim() ? { amount: v.trim(), currency } : undefined])),
      }),
    onSuccess: done,
  })
  const errors = splitErrors(save.error, ['kind', 'signed_on', 'paid_before_count', 'total', 'deposit', 'final', 'paid_before'])
  return (
    <Section title={contract ? 'Change the contract' : 'Add the contract'} className="max-w-2xl">
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault()
          save.mutate()
        }}
        className="space-y-3"
      >
        <p className="text-small text-muted-foreground">Amounts are in {currency}. Fill in what you know and leave the rest empty; nothing is estimated.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Kind" name="kind" error={errors.fields.kind}>
            {(p) => (
              <Select {...p} value={kind} onChange={(e) => setKind(e.target.value as ContractKind)}>
                {Object.entries(CONTRACT_KINDS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Signed on" name="signed_on" error={errors.fields.signed_on}>
            {(p) => <DateInput {...p} pickerLabel="Choose the day it was signed" value={signed} onChange={setSigned} />}
          </Field>
          {AMOUNTS.map(([k, label, hint]) => (
            <Field key={k} label={label} name={k} hint={hint} error={errors.fields[k]}>
              {(p) => <AmountInput as={Input} {...p} value={amounts[k]!} onChange={(e) => setAmounts((a) => ({ ...a, [k]: e.target.value }))} />}
            </Field>
          ))}
          <Field label="Payments made before Ledger" name="paid_before_count" hint="How many." error={errors.fields.paid_before_count}>
            {(p) => <Input {...p} inputMode="numeric" pattern="[0-9]*" value={count} onChange={(e) => setCount(e.target.value)} />}
          </Field>
        </div>
        <FormError message={errors.form} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={save.isPending}>
            Save contract
          </Button>
          {contract && (
            <>
              <Button type="button" variant="ghost" onClick={onDone}>
                Cancel
              </Button>
              <Button type="button" variant="ghost" onClick={() => setRemoving(true)}>
                Remove contract
              </Button>
            </>
          )}
        </div>
      </form>
      {contract && (
        <ConfirmDialog
          open={removing}
          onOpenChange={setRemoving}
          title="Remove the contract?"
          description="The commitment, its due dates and its payments stay. What the contract added is forgotten."
          confirmLabel="Remove contract"
          destructive
          check="It is not known whether the contract was removed: check this page before you try again."
          onConfirm={async () => {
            await deleteContract(commitment.id, contract.version)
            await done()
          }}
        />
      )}
    </Section>
  )
}

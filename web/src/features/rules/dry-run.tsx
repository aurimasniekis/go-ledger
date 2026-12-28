import { useState } from 'react'
import { ChevronRight, FlaskConical } from 'lucide-react'
import { IconBox } from '@/components/card'
import { AmountInput } from '@/components/amount-input'
import { useMutation } from '@tanstack/react-query'
import { ApiError } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { evaluateRule } from './api'
import { checkProblem } from './problems'
import type { RuleEvaluation, RuleSample } from './types'

type Sample = Omit<RuleSample, 'expression'>
const EMPTY: Sample = {
  transaction: { amount: '', currency: '', date: '', status: 'booked', description: '', counterparty: '' },
  occurrence: { commitment: '', amount: '', currency: '', due_date: '', planned_date: '' },
}

/** Tells the form about a compile problem the dry run met, so it shows beside the expression like a save would. */
export type CompileReport = (message: string | undefined) => void

/**
 * Dry run (ADR-0072): asks the server whether the expression in the editor, as it is now and unsaved, would match one
 * sample pair. Nothing is stored. A match only means "suggest": the safeguards of automatic matching still decide.
 */
export function DryRun({ expression, canRun, onCompile }: { expression: string; canRun: boolean; onCompile: CompileReport }) {
  const [s, setS] = useState<Sample>(EMPTY)
  const run = useMutation<RuleEvaluation, unknown, void>({
    meta: { readOnly: true },
    mutationFn: () => evaluateRule({ expression, ...s }),
    onMutate: () => onCompile(undefined),
    onError: (e) => {
      if (e instanceof ApiError && e.status === 400 && e.errors.some((x) => x.field === 'expression')) onCompile(e.errors.find((x) => x.field === 'expression')!.message)
    },
  })
  const tx = (k: keyof Sample['transaction']) => (e: { target: { value: string } }) => setS({ ...s, transaction: { ...s.transaction, [k]: e.target.value } })
  const occ = (k: keyof Sample['occurrence']) => (e: { target: { value: string } }) => setS({ ...s, occurrence: { ...s.occurrence, [k]: e.target.value } })
  const compileError = run.error instanceof ApiError && run.error.errors.some((x) => x.field === 'expression')
  return (
    <section aria-labelledby="dry-run-title" className="min-w-0 rounded-card border border-border bg-surface shadow-card">
      {/* A collapsible section (spec v1 4.14): closed until asked for, so the form leads. */}
      <details className="group" data-testid="dry-run">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 rounded-card px-4 py-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:px-5 [&::-webkit-details-marker]:hidden">
        <IconBox icon={FlaskConical} />
        <h2 id="dry-run-title" className="min-w-0 flex-1 text-heading font-semibold">Try it on a sample pair</h2>
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none" />
      </summary>
      <div className="space-y-3 px-4 pb-4 sm:px-5">
      <p className="text-small text-muted-foreground">
        Enter a bank transaction and an open occurrence and see whether this expression, as written now, would suggest them as a pair. Nothing is saved. Amounts are exact decimals such as 12.50 and dates are YYYY-MM-DD. This checks the expression only:
        a real run also asks only about outgoing transactions in the same currency fewer than 14 days from the due date, and a match is then only a suggestion until every safeguard passes.
      </p>
      {!canRun && <p className="text-sm text-muted-foreground">The dry run needs the rules:write grant, which your token or role does not hold.</p>}
      <form
        className="space-y-3"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          run.mutate()
        }}
      >
        <fieldset className="space-y-2" disabled={!canRun}>
          <legend className="text-sm font-medium">Bank transaction (tx)</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Amount" name="tx-amount" hint="Without sign">{(p) => <AmountInput as={Input} {...p} value={s.transaction.amount} onChange={tx('amount')} />}</Field>
            <Field label="Currency" name="tx-currency">{(p) => <Input {...p} maxLength={3} value={s.transaction.currency} onChange={tx('currency')} />}</Field>
            <Field label="Date" name="tx-date">{(p) => <Input {...p} placeholder="YYYY-MM-DD" value={s.transaction.date} onChange={tx('date')} />}</Field>
            <Field label="Status" name="tx-status">
              {(p) => (
                <Select {...p} value={s.transaction.status} onChange={tx('status')}>
                  <option value="booked">booked</option>
                  <option value="pending">pending</option>
                </Select>
              )}
            </Field>
            <Field label="Description" name="tx-description" className="sm:col-span-2">{(p) => <Input {...p} value={s.transaction.description} onChange={tx('description')} />}</Field>
            <Field label="Counterparty" name="tx-counterparty" className="sm:col-span-3">{(p) => <Input {...p} value={s.transaction.counterparty} onChange={tx('counterparty')} />}</Field>
          </div>
        </fieldset>
        <fieldset className="space-y-2" disabled={!canRun}>
          <legend className="text-sm font-medium">Open occurrence (occ)</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Commitment name" name="occ-commitment" className="sm:col-span-3">{(p) => <Input {...p} value={s.occurrence.commitment} onChange={occ('commitment')} />}</Field>
            <Field label="Amount due" name="occ-amount">{(p) => <AmountInput as={Input} {...p} value={s.occurrence.amount} onChange={occ('amount')} />}</Field>
            <Field label="Currency of the occurrence" name="occ-currency">{(p) => <Input {...p} maxLength={3} value={s.occurrence.currency} onChange={occ('currency')} />}</Field>
            <Field label="Due date" name="occ-due-date">{(p) => <Input {...p} placeholder="YYYY-MM-DD" value={s.occurrence.due_date} onChange={occ('due_date')} />}</Field>
            <Field label="Planned date" name="occ-planned-date" hint="Empty without an active deferral plan">{(p) => <Input {...p} placeholder="YYYY-MM-DD" value={s.occurrence.planned_date} onChange={occ('planned_date')} />}</Field>
          </div>
        </fieldset>
        <Button type="submit" disabled={!canRun || run.isPending || expression.trim() === ''}>{run.isPending ? 'Running…' : 'Run on this pair'}</Button>
      </form>
      {run.isError && !compileError && <FormError message={checkProblem(run.error)} />}
      {compileError && <p role="status" className="text-sm">The expression does not compile: see the error beside the expression.</p>}
      {run.data && (
        <div role="status" data-testid="dry-run-result" className="space-y-1 rounded-md border border-border bg-muted p-3 text-sm">
          {run.data.error ? (
            <p>
              <strong>Could not be judged for this pair:</strong> {run.data.error}. A rule that fails on a pair is treated as not matching, and that pair is only suggested, never confirmed, in a real run.
            </p>
          ) : run.data.matched ? (
            <p><strong>This rule would suggest this pair.</strong> It would still be only a suggestion until every safeguard passes.</p>
          ) : (
            <p><strong>This rule does not match this pair.</strong></p>
          )}
        </div>
      )}
      </div>
      </details>
    </section>
  )
}
